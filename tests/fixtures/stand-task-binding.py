"""A failed durable binding update must leave the previous version selected."""

import errno
import json
import os
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile


def fail_binding_sync(helper, context):
    sync = os.fsync
    bindings = Path(context["root"]) / "bindings"

    def inject(fd):
        if os.fstat(fd).st_ino == bindings.stat().st_ino:
            raise OSError(errno.ENOSPC, "simulated binding directory sync failure")
        return sync(fd)

    os.fsync = inject
    sys.argv = [helper, "lease", json.dumps(context)]
    runpy.run_path(helper, run_name="__main__")


def check(helper):
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary).resolve()
        prior = root / "prior.json"
        replacement = root / "replacement.json"
        prior.write_text('{"env":{"WITNESS":"prior"}}')
        replacement.write_text('{"env":{"WITNESS":"uncommitted"}}')
        store = root / "store"
        context = dict(root=str(store), roots=[str(root)], task="0" * 64)

        def invoke(operation, source, call, *details, fault=False):
            arguments = [helper, operation, json.dumps(dict(context, call=call, input=str(source)))]
            arguments.extend(json.dumps(detail) for detail in details)
            if fault:
                arguments[0:2] = [__file__, "inject", helper]
            return subprocess.Popen([sys.executable, "-I", *arguments], stdin=subprocess.PIPE,
                                    stdout=subprocess.PIPE, text=True)

        with invoke("lease", prior, "initial") as initial:
            stdout, _ = initial.communicate(timeout=10)
            assert initial.returncode == 0, stdout
        with invoke("lease", replacement, "failed", fault=True) as failed:
            stdout, _ = failed.communicate(timeout=10)
            assert failed.returncode == 77 and json.loads(stdout) == {"reason": "stand-task-storage"}, stdout

        replacement.write_text('{"env":{"WITNESS":"retried"}}')
        with invoke("lease", replacement, "retry") as retry:
            try:
                assert json.loads(retry.stdout.readline()) == {"result": None}
                with invoke("expose", replacement, "retry", dict(ticket="gen", owner={}, holder="marker")) as expose:
                    stdout, _ = expose.communicate(timeout=10)
                    assert expose.returncode == 0, stdout
                    snapshot = Path(json.loads(stdout)["result"])
                    witness = json.loads(snapshot.read_text())["env"]["WITNESS"]
                    assert witness == "retried", "failed update was visible to a new process: " + witness
            finally:
                retry.stdin.close()
                retry.wait(timeout=10)


if sys.argv[1] == "inject":
    fail_binding_sync(sys.argv[2], json.loads(sys.argv[3]))
else:
    check(sys.argv[1])
