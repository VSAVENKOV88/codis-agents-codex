"""A failed durable binding update must leave the previous version selected."""

import errno
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile


def fail_binding_sync(helper, context, fault):
    sync = os.fsync
    replace = os.replace
    unlink = os.unlink
    bindings = Path(context["root"]) / "bindings"
    leases = bindings.parent / "leases"
    binding = bindings / context["task"]
    previous = binding.read_bytes() if binding.exists() else None
    publication_failed = False
    restore_failed = False

    def inject(fd):
        nonlocal publication_failed
        if fault == "lease" and os.path.samestat(os.fstat(fd), leases.stat()):
            raise OSError(errno.ENOSPC, "simulated lease directory sync failure")
        if os.path.samestat(os.fstat(fd), bindings.stat()):
            if binding.exists() and binding.read_bytes() != previous:
                publication_failed = True
                raise OSError(errno.ENOSPC, "simulated binding directory sync failure")
            if publication_failed and fault == "persistent":
                raise OSError(errno.ENOSPC, "simulated persistent binding directory sync failure")
        return sync(fd)

    def fail_restore(src, dst):
        nonlocal restore_failed
        if publication_failed and not restore_failed and Path(dst) == binding:
            restore_failed = True
            raise OSError(errno.EIO, "simulated binding restore failure")
        return replace(src, dst)

    def fail_remove(path, *args, **kwargs):
        if publication_failed and Path(path) == binding:
            raise OSError(errno.EIO, "simulated binding removal failure")
        return unlink(path, *args, **kwargs)

    os.fsync = inject
    if fault == "restore":
        os.replace = fail_restore
        os.unlink = fail_remove
    sys.argv = [helper, "lease", json.dumps(context)]
    runpy.run_path(helper, run_name="__main__")


def check(helper, *, update, fault):
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary).resolve()
        prior = root / "prior.json"
        replacement = root / "replacement.json"
        ca = root / "ca"
        nested = root / "fake" / "nested"
        nested.mkdir(parents=True)

        def originals(card, witness):
            card.write_text(json.dumps({
                "env": {"WITNESS": witness}, "ca": str(ca),
                "fakes": {"example": {"dir": str(nested.parent), "run": ["node", "fake.js"]}},
            }))
            ca.write_text(witness + "-ca")
            (nested / "fake.js").write_text(witness + "-fake")

        originals(prior, "prior")
        store = root / "store"
        context = dict(root=str(store), roots=[str(root)], task="0" * 64)

        def invoke(operation, source, call, *details, injected=False):
            arguments = [helper, operation, json.dumps(dict(context, call=call, input=str(source)))]
            arguments.extend(json.dumps(detail) for detail in details)
            if injected:
                arguments[0:2] = [__file__, "inject", helper, fault]
            return subprocess.Popen([sys.executable, "-I", *arguments], stdin=subprocess.PIPE,
                                    stdout=subprocess.PIPE, text=True)

        binding = store / "bindings" / context["task"]
        previous = None
        if update:
            with invoke("lease", prior, "initial") as initial:
                stdout, _ = initial.communicate(timeout=10)
                assert initial.returncode == 0, stdout
            previous = binding.read_bytes()
        originals(replacement, "uncommitted")
        with invoke("lease", replacement, "failed", injected=True) as failed:
            stdout, _ = failed.communicate(timeout=10)
            assert failed.returncode == 77 and json.loads(stdout) == {"reason": "stand-task-storage"}, stdout

        if update and fault in {"restore", "lease", "publish"}:
            originals(prior, "changed-original")
            with invoke("lease", prior, "recover") as recovery:
                stdout, _ = recovery.communicate(timeout=10)
                assert recovery.returncode == 0, stdout
            assert binding.read_bytes() == previous, "recovery lost the prior binding"
            recovered = store / "sets" / json.loads(previous)["version"]
            assert json.loads((recovered / "source.json").read_bytes())["env"]["WITNESS"] == "prior"
            assert (recovered / "ca").read_text() == "prior-ca"
            assert (recovered / "fake/example/nested/fake.js").read_text() == "prior-fake"
        elif update:
            assert binding.read_bytes() == previous, "failed update replaced the previous binding"
            version = json.loads(previous)["version"]
            assert (store / "sets" / version / "source.json").read_bytes() == prior.read_bytes()
        elif fault in {"publish", "persistent"}:
            assert not binding.exists(), "failed first publication created a binding"
        if fault == "persistent":
            assert len(list((store / "sets").iterdir())) == int(update) + 1, (
                "reclaimed version while binding sync was still failing"
            )
        elif fault == "publish":
            assert len(list((store / "sets").iterdir())) == int(update), "failed publication leaked a snapshot"

        originals(replacement, "retried")
        with invoke("lease", replacement, "retry") as retry:
            try:
                assert json.loads(retry.stdout.readline()) == {"result": None}
                with invoke("expose", replacement, "retry", dict(ticket="gen", owner={}, holder="marker")) as expose:
                    stdout, _ = expose.communicate(timeout=10)
                    assert expose.returncode == 0, stdout
                    snapshot = Path(json.loads(stdout)["result"])
                    witness = json.loads(snapshot.read_text())["env"]["WITNESS"]
                    assert witness == "retried", "failed update was visible to a new process: " + witness
                assert (snapshot.parent / "ca").read_text() == "retried-ca"
                assert (snapshot.parent / "fake/example/nested/fake.js").read_text() == "retried-fake"
            finally:
                retry.stdin.close()
                retry.wait(timeout=10)


if sys.argv[1] == "inject":
    fail_binding_sync(sys.argv[2], json.loads(sys.argv[4]), sys.argv[3])
else:
    for fault in ("publish", "persistent", "restore", "lease"):
        for update in (True, False):
            check(sys.argv[1], update=update, fault=fault)
