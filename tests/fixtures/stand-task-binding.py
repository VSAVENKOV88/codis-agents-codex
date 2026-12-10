"""A failed durable binding update must leave the previous version selected."""

import errno
import json
import os
from pathlib import Path
import runpy
import signal
import subprocess
import sys
import tempfile


ORIGIN = dict(version=1, endpoint="/fixture/docker.sock", engine="fixture", project="fixture")


def inject_fault(helper, operation, context, fault):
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
            if fault == "interrupted" and binding.exists() and binding.read_bytes() != previous:
                os.kill(os.getpid(), signal.SIGKILL)
            if fault in {"publish", "persistent", "restore"} and binding.exists() and binding.read_bytes() != previous:
                publication_failed = True
                raise OSError(errno.ENOSPC, "simulated binding directory sync failure")
            if publication_failed and fault == "persistent":
                raise OSError(errno.ENOSPC, "simulated persistent binding directory sync failure")
        return sync(fd)

    def replace_binding(src, dst):
        nonlocal restore_failed
        if fault == "before-switch" and Path(dst) == binding:
            os.kill(os.getpid(), signal.SIGKILL)
        if fault == "restore" and publication_failed and not restore_failed and Path(dst) == binding:
            restore_failed = True
            raise OSError(errno.EIO, "simulated binding restore failure")
        replace(src, dst)
        if fault == "interrupt-restore" and Path(dst) == binding:
            os.kill(os.getpid(), signal.SIGKILL)

    def remove_binding(path, *args, **kwargs):
        if fault == "restore" and publication_failed and Path(path) == binding:
            raise OSError(errno.EIO, "simulated binding removal failure")
        unlink(path, *args, **kwargs)
        if ((fault == "interrupt-restore" and Path(path) == binding) or
                (fault == "after-commit" and Path(path) == binding.with_suffix(".pending"))):
            os.kill(os.getpid(), signal.SIGKILL)

    os.fsync = inject
    os.replace = replace_binding
    os.unlink = remove_binding
    sys.argv = [helper, operation, json.dumps(context)]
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
        context = dict(root=str(store), origin=ORIGIN, overlay=str(root / "overlay"), roots=[str(root)], task="0" * 64)

        def invoke(operation, source, call, *details, injected=None):
            arguments = [helper, operation, json.dumps(dict(context, call=call, input=str(source)))]
            arguments.extend(json.dumps(detail) for detail in details)
            if injected:
                arguments[0:2] = [__file__, "inject", helper, operation, injected]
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
        writer_fault = "restore" if fault in {"interrupt-restore", "unreadable", "missing-version"} else fault
        with invoke("lease", replacement, "failed", injected=writer_fault) as failed:
            stdout, _ = failed.communicate(timeout=10)
            if fault in {"before-switch", "interrupted", "after-commit"}:
                assert failed.returncode == -signal.SIGKILL, (fault, stdout)
            else:
                assert failed.returncode == 77 and json.loads(stdout) == {"reason": "stand-task-storage"}, stdout

        if fault in {"unreadable", "missing-version"}:
            pending = binding.with_suffix(".pending")
            if fault == "unreadable":
                pending.write_text("{")
            else:
                candidate = json.loads(pending.read_bytes())["candidate"]["version"]
                (store / "sets" / candidate / "source.json").unlink()
            evidence = pending.read_bytes()
            with invoke("lease", prior, "refused") as refusal:
                stdout, _ = refusal.communicate(timeout=10)
                assert refusal.returncode == 77 and json.loads(stdout) == {"reason": "stand-task-store-unconfirmed"}
            assert pending.read_bytes() == evidence
            return

        if fault == "interrupt-restore":
            with invoke("reset", prior, "reset", injected=fault) as reset:
                stdout, _ = reset.communicate(timeout=10)
                assert reset.returncode == -signal.SIGKILL, stdout
        if update and fault in {"restore", "lease", "publish", "before-switch", "interrupted", "interrupt-restore"}:
            originals(prior, "changed-original")
            with invoke("lease", prior, "recover") as recovery:
                stdout, _ = recovery.communicate(timeout=10)
                assert recovery.returncode == 0, stdout
            assert binding.read_bytes() == previous, (fault, "recovery lost the prior binding")
            recovered = store / "sets" / json.loads(previous)["version"]
            assert json.loads((recovered / "source.json").read_bytes())["env"]["WITNESS"] == "prior"
            assert (recovered / "ca").read_text() == "prior-ca"
            assert (recovered / "fake/example/nested/fake.js").read_text() == "prior-fake"
        elif update and fault == "persistent":
            assert binding.read_bytes() == previous, "failed update replaced the previous binding"
            version = json.loads(previous)["version"]
            assert (store / "sets" / version / "source.json").read_bytes() == prior.read_bytes()
        elif fault in {"publish", "persistent"}:
            assert not binding.exists(), "failed first publication created a binding"
        if fault == "persistent":
            versions = [entry for entry in (store / "sets").iterdir()
                        if json.loads((entry / "record").read_text())["kind"] == "version"]
            assert len(versions) == int(update) + 1, (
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
                expected = "uncommitted" if fault == "after-commit" else "retried"
                assert witness == expected, (fault, expected, witness)
                assert (snapshot.parent / "ca").read_text() == expected + "-ca"
                assert (snapshot.parent / "fake/example/nested/fake.js").read_text() == expected + "-fake"
            finally:
                retry.stdin.close()
                retry.wait(timeout=10)


def check_sweep(helper, operation):
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary).resolve()
        store = root / "store"
        context = dict(root=str(store), origin=ORIGIN, overlay=str(root / "overlay"), roots=[str(root)], task="0" * 64)
        prior = root / "prior.json"
        candidate = root / "candidate.json"
        prior.write_text('{"env":{"WITNESS":"prior"}}')
        candidate.write_text('{"env":{"WITNESS":"candidate"}}')

        def start(action, call, source, *extra, task=context["task"], fault=None):
            args = [helper, action]
            if fault:
                args = [__file__, "inject", *args, fault]
            args.append(json.dumps(dict(context, call=call, input=str(source), task=task)))
            args.extend(json.dumps(value) for value in extra)
            return subprocess.Popen([sys.executable, "-I", *args], stdin=subprocess.PIPE,
                                    stdout=subprocess.PIPE, text=True)

        neighbor_task = "1" * 64
        with start("lease", "neighbor", prior, task=neighbor_task) as neighbor:
            output, _ = neighbor.communicate(timeout=10)
            assert neighbor.returncode == 0, output
        neighbor_binding = store / "bindings" / neighbor_task
        neighbor_bytes = neighbor_binding.read_bytes()
        binding = store / "bindings" / context["task"]
        evidence = binding.with_suffix(".pending")
        with start("lease", "live", prior) as live:
            try:
                assert json.loads(live.stdout.readline()) == {"result": None}
                prior_bytes = binding.read_bytes()
                mounted = None
                if operation != "reserve":
                    with start("expose", "live", prior, dict(ticket="gen", owner={}, holder="marker")) as expose:
                        output, _ = expose.communicate(timeout=10)
                        assert expose.returncode == 0, output
                        mounted = Path(json.loads(output)["result"])
                with start("lease", "interrupted", candidate, fault="interrupted") as writer:
                    output, _ = writer.communicate(timeout=10)
                    assert writer.returncode == -signal.SIGKILL, output
                assert evidence.exists() and binding.read_bytes() != prior_bytes
                candidate_version = json.loads(binding.read_bytes())["version"]
                prior.write_text('{"env":{"WITNESS":"changed"}}')

                if operation == "close":
                    output, _ = live.communicate(timeout=10)
                    assert live.returncode == 0, output
                else:
                    proof = [dict(origin=ORIGIN, sources=[])] if operation == "reset" else []
                    with start(operation, "live", prior, *proof) as collector:
                        output, _ = collector.communicate(timeout=10)
                        assert collector.returncode == 0, (operation, output)

                assert binding.read_bytes() == prior_bytes, (operation, "did not restore the prior binding")
                assert not evidence.exists(), operation
                assert not (store / "sets" / candidate_version).exists(), operation
                assert neighbor_binding.read_bytes() == neighbor_bytes, operation
                neighbor_version = json.loads(neighbor_bytes)["version"]
                assert (store / "sets" / neighbor_version / "source.json").is_file(), operation
                if mounted:
                    assert mounted.exists() == (operation == "close"), operation
                else:
                    with start("expose", "live", prior, dict(ticket="gen", owner={}, holder="marker")) as expose:
                        output, _ = expose.communicate(timeout=10)
                        assert expose.returncode == 0, output
                    assert json.loads(Path(json.loads(output)["result"]).read_text())["env"]["WITNESS"] == "prior"
            finally:
                if live.poll() is None:
                    live.stdin.close()
                    live.wait(timeout=10)


if sys.argv[1] == "inject":
    inject_fault(sys.argv[2], sys.argv[3], json.loads(sys.argv[5]), sys.argv[4])
else:
    for fault in ("publish", "persistent", "restore", "lease", "before-switch", "interrupted",
                  "interrupt-restore", "after-commit", "unreadable", "missing-version"):
        for update in (True, False):
            check(sys.argv[1], update=update, fault=fault)
    for operation in ("close", "reserve", "reset"):
        check_sweep(sys.argv[1], operation)
