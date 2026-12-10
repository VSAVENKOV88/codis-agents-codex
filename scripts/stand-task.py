"""Private task snapshots. All writers take the same kernel lock before changing the store."""

import contextlib
import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import unicodedata
import uuid

MIB = 1024 * 1024
JSON_LIMIT = 65536
DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
FILE = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK


class Refused(Exception):
    pass


def require(condition, reason="stand-task-invalid-input"):
    if not condition:
        raise Refused(reason)


def consistent(before, after):
    return (before.st_dev, before.st_ino, before.st_mode, before.st_size,
            before.st_mtime_ns, before.st_ctime_ns) == (
            after.st_dev, after.st_ino, after.st_mode, after.st_size,
            after.st_mtime_ns, after.st_ctime_ns)


@contextlib.contextmanager
def opened(name, flags, parent=None, *, anchor=False):
    before = os.stat(name, dir_fd=parent, follow_symlinks=False)
    directory = flags == DIR
    require(stat.S_ISDIR(before.st_mode) if directory else
            stat.S_ISREG(before.st_mode) and before.st_nlink == 1)
    def same(after):
        return ((before.st_dev, before.st_ino, before.st_mode) ==
                (after.st_dev, after.st_ino, after.st_mode)) if anchor else consistent(before, after)
    fd = os.open(name, flags, dir_fd=parent)
    try:
        require(same(os.fstat(fd)))
        yield fd
        require(same(os.fstat(fd)) and same(os.stat(name, dir_fd=parent, follow_symlinks=False)))
    finally:
        os.close(fd)


@contextlib.contextmanager
def source(name, flags, roots):
    require(isinstance(name, str) and name.startswith("/") and "\0" not in name)
    # Reject traversal before normalization can hide a symlink component.
    require(".." not in name.split("/"))
    target = os.path.normpath(name)
    require(any(os.path.commonpath((root, target)) == root for root in roots))
    parts = Path(target).parts
    with contextlib.ExitStack() as stack:
        fd = stack.enter_context(opened(parts[0], DIR, anchor=True))
        for part in parts[1:-1]:
            fd = stack.enter_context(opened(part, DIR, fd, anchor=True))
        yield fd if len(parts) == 1 and flags == DIR else stack.enter_context(opened(parts[-1], flags, fd))


def fsync_dir(directory):
    fd = os.open(directory, DIR)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write(file, data):
    with file.open("xb") as stream:
        stream.write(data)
        stream.flush()
        os.fsync(stream.fileno())


def publish(file, record):
    tmp = file.with_name(file.name + ".tmp")
    tmp.unlink(missing_ok=True)
    write(tmp, json.dumps(record).encode())
    tmp.replace(file)
    fsync_dir(file.parent)


def read_json(file):
    return json.loads(file.read_bytes())


def limited(fd, limit):
    data = bytearray()
    while len(data) <= limit:
        chunk = os.read(fd, min(65536, limit + 1 - len(data)))
        if not chunk:
            return bytes(data)
        data.extend(chunk)
    raise Refused("stand-task-input-limit")


def fullmatch(pattern, item):
    return isinstance(item, str) and re.fullmatch(pattern, item) is not None


def env_shape(env, *, server=False):
    if not isinstance(env, dict):
        return False
    for key, value in env.items():
        if server and not fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]*", key):
            return False
        if isinstance(value, str):
            continue
        if type(value) not in (int, float) or not abs(value) <= sys.float_info.max:
            return False
    return True


def declaration(raw):
    value = json.loads(raw.decode("utf-8"))
    require(isinstance(value, dict) and value.keys() <= {"ca", "env", "fakes"})
    env = value.get("env", {})
    require(env_shape(env, server=True))
    if "ca" in value:
        require(isinstance(value["ca"], str) and value["ca"].startswith("/") and "NODE_EXTRA_CA_CERTS" not in env)
    fakes = value.get("fakes", {})
    require(isinstance(fakes, dict))
    for name, fake in fakes.items():
        require(fullmatch(r"[a-z0-9][a-z0-9_-]*", name))
        require(isinstance(fake, dict) and fake.keys() <= {"dir", "run", "user", "aliases", "ports", "env"})
        require(isinstance(fake.get("dir"), str) and fake["dir"].startswith("/"))
        run = fake.get("run")
        require(isinstance(run, list) and run and all(isinstance(arg, str) for arg in run))
        require("user" not in fake or isinstance(fake["user"], str) and bool(fake["user"]))
        aliases = fake.get("aliases", [])
        require(isinstance(aliases, list) and all(fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]*", a) for a in aliases))
        ports = fake.get("ports", [])
        require(isinstance(ports, list) and all(fullmatch(r"[0-9]{1,5}:[0-9]{1,5}", p) and
                all(1 <= int(part) <= 65535 for part in p.split(":")) for p in ports))
        require(env_shape(fake.get("env", {})))
    return value


class Budget:
    def __init__(self, usage):
        self.bytes, self.entries, self.sets = usage
        self.fake_bytes = 0
        self.fake_entries = 0
        require(self.sets < 16, "stand-task-project-limit")

    def add(self, size, items=0, fake=False):
        self.bytes += size
        self.entries += items
        require(self.bytes <= 256 * MIB and self.entries <= 16384, "stand-task-project-limit")
        if fake:
            self.fake_bytes += size
            self.fake_entries += items
            require(self.fake_bytes <= 64 * MIB and self.fake_entries <= 4096, "stand-task-input-limit")


def copy_file(fd, output, budget, fake=False):
    if fake:
        budget.add(0, 1, True)
    count = 0
    with output.open("xb") as stream:
        while True:
            data = os.read(fd, 65536)
            if not data:
                break
            count += len(data)
            require(fake or count <= MIB, "stand-task-input-limit")
            budget.add(len(data), fake=fake)
            stream.write(data)
        if fake:
            os.fchmod(stream.fileno(), 0o644 | (os.fstat(fd).st_mode & 0o111))
        stream.flush()
        os.fsync(stream.fileno())
    require(count == os.fstat(fd).st_size)


def copy_tree(fd, output, budget):
    # The descriptor walk excludes links in every component and bounds even empty directories.
    budget.add(0, 1, True)
    output.mkdir()
    with os.scandir(fd) as entries:
        for entry in entries:
            child = output / entry.name
            require(entry.is_dir(follow_symlinks=False) or entry.is_file(follow_symlinks=False))
            if entry.is_dir(follow_symlinks=False):
                with opened(entry.name, DIR, fd) as nested:
                    copy_tree(nested, child, budget)
            else:
                with opened(entry.name, FILE, fd) as nested:
                    copy_file(nested, child, budget, fake=True)
    fsync_dir(output)


def measurement(directory):
    size = 0
    count = 0
    for name in ("source.json", "ca"):
        file = directory / name
        if file.exists():
            size += file.stat().st_size
    fake = directory / "fake"
    if fake.exists():
        def fail(error):
            raise error
        for parent, directories, files in os.walk(fake, onerror=fail):
            count += len(directories) + len(files)
            size += sum((Path(parent) / file).stat().st_size for file in files)
    return size, count, 1


def usage(entries):
    return tuple(map(sum, zip((0, 0, 0), *(measurement(entry) for entry in entries))))


def known_origin(origin):
    return (isinstance(origin, dict) and origin.get("version") == 1
            and isinstance(origin.get("endpoint"), str) and Path(origin["endpoint"]).is_absolute()
            and fullmatch(r"[A-Za-z0-9][A-Za-z0-9:_.-]{0,255}", origin.get("engine"))
            and fullmatch(r"[a-z0-9][a-z0-9_-]*", origin.get("project")))


def retained_source(state):
    kind = state["kind"]
    # A legacy release marker could have been published before mount or overlay verification.
    return kind in {"mounted", "resetting"} or (kind == "released" and not known_origin(state.get("origin")))


def overlaps(a, b):
    # A bind of either a parent or a descendant can still depend on this set.
    if sys.platform == "darwin":
        a, b = (unicodedata.normalize("NFC", name).casefold() for name in (a, b))
    return Path(a).is_relative_to(b) or Path(b).is_relative_to(a)


class Store:
    def __init__(self, context):
        self.context = context
        self.root = Path(context["root"])
        self.sets = self.root / "sets"
        self.bindings = self.root / "bindings"
        self.leases = self.root / "leases"
        self.call = context.get("call")

    @contextlib.contextmanager
    def locked(self, create=True):
        try:
            require(stat.S_ISDIR(self.root.lstat().st_mode) and self.root.resolve(strict=True) == self.root,
                    "stand-task-store-unconfirmed")
        except FileNotFoundError:
            if not create:
                yield False
                return
        self.root.parent.mkdir(mode=0o700, exist_ok=True)
        self.root.mkdir(mode=0o700, exist_ok=True)
        with (self.root / "lock").open("a+b") as lock:
            fcntl.lockf(lock, fcntl.LOCK_EX)
            for directory in (self.sets, self.bindings, self.leases):
                directory.mkdir(mode=0o700, exist_ok=True)
            fsync_dir(self.root)
            fsync_dir(self.root.parent)
            fsync_dir(self.root.parent.parent)
            yield True

    def entries(self):
        entries = list(self.sets.iterdir())
        require(all(fullmatch(r"[a-f0-9]{32}", entry.name) and not entry.is_symlink() and entry.is_dir()
                    for entry in entries), "stand-task-store-unconfirmed")
        return entries

    def live_versions(self, keep, version):
        live = {}
        if keep:
            live[keep] = version
        for file in self.leases.iterdir():
            if file.name == keep:
                continue
            with file.open("r+b") as stream:
                try:
                    fcntl.lockf(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    live[file.name] = stream.read().decode("ascii")
                    continue
                file.unlink()
        return live

    def remove(self, directory):
        # Keep the state marker as a recovery record until the accounted storage is gone.
        for child in directory.iterdir():
            if child.name != "record":
                if child.is_dir():
                    shutil.rmtree(child)
                else:
                    child.unlink()
        fsync_dir(directory)
        (directory / "record").unlink(missing_ok=True)
        directory.rmdir()
        fsync_dir(self.sets)

    def state(self, entry):
        file = entry / "record"
        state = read_json(file) if file.exists() else {"kind": "preparing"}
        require(isinstance(state, dict) and
                state.get("kind") in {"preparing", "version", "pending", "mounted", "resetting", "released"},
                "stand-task-store-unconfirmed")
        return state

    def binding_version(self, record):
        require(isinstance(record, dict) and isinstance(record.get("input"), str) and
                fullmatch(r"[a-f0-9]{32}", record.get("version")), "stand-task-store-unconfirmed")
        version = self.sets / record["version"]
        require(self.state(version)["kind"] == "version" and (version / "source.json").is_file(),
                "stand-task-store-unconfirmed")
        return version

    def recover_bindings(self):
        for pending in self.bindings.iterdir():
            if pending.suffix != ".pending":
                continue
            binding = pending.with_suffix("")
            try:
                record = read_json(pending)
                previous = record["previous"]
                self.binding_version(record["candidate"])
                if previous is not None:
                    self.binding_version(previous)
            except (ValueError, KeyError, TypeError, FileNotFoundError) as error:
                raise Refused("stand-task-store-unconfirmed") from error
            if previous is None:
                binding.unlink(missing_ok=True)
            elif not binding.exists() or read_json(binding) != previous:
                publish(binding, previous)
            # Keep the recovery record through any failure to restore the authoritative name.
            fsync_dir(self.bindings)
            pending.unlink()

    def sweep(self, keep=None, version=None):
        self.recover_bindings()
        # A recovered or committed choice must survive cleanup before its other version can be reclaimed.
        fsync_dir(self.bindings)
        live = self.live_versions(keep, version)
        reachable = set(live.values())
        for binding in self.bindings.iterdir():
            if binding.name.endswith(".tmp"):
                binding.unlink()
            else:
                reachable.add(self.binding_version(read_json(binding)).name)
        for entry in self.entries():
            state = self.state(entry)
            kind = state["kind"]
            if retained_source(state) or entry.name in reachable:
                continue
            if kind == "pending" and (state["call"] in live):
                continue
            require(kind in {"preparing", "version", "pending", "released"}, "stand-task-store-unconfirmed")
            self.remove(entry)

    def create(self, raw, settings, roots, src, record):
        budget = Budget(usage(self.entries()))
        budget.add(len(raw))
        entry = self.sets / uuid.uuid4().hex
        entry.mkdir(mode=0o700)
        fsync_dir(self.sets)
        try:
            write(entry / "source.json", raw)
            if "ca" in settings:
                with source(str(src / "ca") if src else settings["ca"], FILE, roots) as fd:
                    copy_file(fd, entry / "ca", budget)
                settings["ca"] = str(entry / "ca")
            fakes = settings.get("fakes", {})
            if fakes:
                (entry / "fake").mkdir()
            for name, fake in fakes.items():
                target = entry / "fake" / name
                original = Path(fake["dir"])
                require(not self.root.is_relative_to(original), "stand-task-invalid-input")
                with source(str(src / "fake" / name) if src else fake["dir"], DIR, roots) as fd:
                    copy_tree(fd, target, budget)
                fake["dir"] = str(target)
            if fakes:
                fsync_dir(entry / "fake")
            if record["kind"] == "pending":
                write(entry / "task.json", json.dumps(settings).encode())
            publish(entry / "record", record)
            return entry
        except Exception:
            self.remove(entry)
            raise

    def version(self):
        binding = self.bindings / self.context["task"]
        source_path = self.context["input"]
        old = read_json(binding) if binding.exists() else None
        if old and old["input"] == source_path:
            return self.binding_version(old)
        # A new version needs room for both placements before any external operation.
        require(len(self.entries()) <= 14, "stand-task-project-limit")
        with source(source_path, FILE, self.context["roots"]) as fd:
            raw = limited(fd, JSON_LIMIT)
        version = self.create(raw, declaration(raw), self.context["roots"], None, {"kind": "version"})
        self.copy(version)
        candidate = {"input": source_path, "version": version.name}
        publish(binding.with_suffix(".pending"), {"previous": old, "candidate": candidate})
        publish(binding, candidate)
        return version

    def commit_binding(self):
        pending = self.bindings / (self.context["task"] + ".pending")
        # The binding and lease are durable. Removing the recovery record commits the choice.
        try:
            pending.unlink()
        except FileNotFoundError:
            return
        # If metadata cleanup needs another sync, sweep retries it before reclaiming either version.
        with contextlib.suppress(OSError):
            fsync_dir(self.bindings)

    def copy(self, version):
        raw = (version / "source.json").read_bytes()
        return self.create(raw, declaration(raw), [str(version)], version, {"kind": "pending", "call": self.call})

    def for_call(self, kinds):
        for entry in self.entries():
            state = self.state(entry)
            if state["kind"] in kinds and state["call"] == self.call:
                yield entry, state

    def caller_version(self):
        try:
            with (self.leases / self.call).open("r+b") as lease:
                try:
                    fcntl.lockf(lease, fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    version = lease.read().decode("ascii")
                    require(fullmatch(r"[a-f0-9]{32}", version), "stand-task-store-unconfirmed")
                    return version
        except FileNotFoundError:
            pass
        raise Refused("stand-task-call-ended")

    def reserve(self, recover):
        pinned = self.caller_version()
        self.sweep(self.call, pinned)
        self.reserve_copy(self.sets / pinned, recover)

    def reserve_copy(self, version, recover):
        require(self.state(version)["kind"] == "version", "stand-task-store-unconfirmed")
        if any(self.for_call({"pending"})):
            return
        try:
            self.copy(version)
        except Refused as error:
            if not recover or str(error) != "stand-task-project-limit":
                raise
            origin = self.context.get("origin")
            # Only the planned reset on the identified engine can free a bound set.
            # Unattributed legacy sets remain charged through every reset.
            survivors = [entry for entry in self.entries()
                         if not self.recoverable(self.state(entry), origin)]
            budget = Budget(usage(survivors))
            size, count, _ = measurement(version)
            budget.add(size, count)

    @staticmethod
    def recoverable(state, origin):
        return (state["kind"] in {"mounted", "resetting"} and known_origin(origin)
                and state.get("origin") == origin)

    def deploy_ready(self, reserve):
        pinned = self.caller_version()
        self.sweep(self.call, pinned)
        require(not any(self.for_call({"resetting"})), "stand-task-store-unconfirmed")
        if reserve and not any(self.for_call({"mounted"})):
            self.reserve_copy(self.sets / pinned, recover=False)

    def expose(self, holder):
        self.deploy_ready(reserve=False)
        origin = self.context.get("origin")
        require(known_origin(origin), "stand-task-store-unconfirmed")
        mounted = list(self.for_call({"mounted"}))
        if mounted:
            entry, record = mounted[0]
            require(len(mounted) == 1 and record["ticket"] == holder["ticket"] and
                    record["owner"] == holder["owner"] and record.get("origin") == origin,
                    "stand-task-store-unconfirmed")
        else:
            pending = list(self.for_call({"pending"}))
            require(len(pending) == 1, "stand-task-store-unconfirmed")
            entry, record = pending[0]
        publish(entry / "record", {**record, "kind": "mounted", **holder, "origin": origin})
        return str(entry / "task.json")

    def overlay_absent(self):
        try:
            project_dir = Path(self.context["overlay"]).parent
            if project_dir.resolve(strict=True) != project_dir or not project_dir.is_dir():
                return False
            Path(self.context["overlay"]).lstat()
        except FileNotFoundError as error:
            return error.filename == self.context["overlay"]
        except (KeyError, OSError, RuntimeError):
            return False
        return False

    def overlay_model(self):
        overlay = self.context.get("overlay")
        if not overlay:
            return {}, None
        try:
            with source(overlay, FILE, [str(Path(overlay).parent)]) as fd:
                raw = limited(fd, MIB)
            model = json.loads(raw)
            task = model["x-stand-task"]["file"]
            if isinstance(task, str):
                return model, hashlib.sha256(raw).hexdigest()
        except (KeyError, TypeError, ValueError, OSError, Refused):
            pass
        return {}, None

    @staticmethod
    def overlay_owner(entry, model):
        return bool(model) and model["x-stand-task"]["file"] == str(entry / "task.json").replace("$", "$$")

    def active_overlay(self, entry, model, digest):
        # CoDis publishes JSON Compose with the declaration path and escaped bind sources.
        if not self.overlay_owner(entry, model):
            return None
        try:
            with source(str(entry / "task.json"), FILE, [str(entry)]) as fd:
                settings = declaration(limited(fd, MIB))
            for name, fake in settings.get("fakes", {}).items():
                directory = str(entry / "fake" / name)
                if fake["dir"] != directory or not any(
                        mount["type"] == "bind" and mount["source"] == directory.replace("$", "$$")
                        for mount in model["services"][name]["volumes"]):
                    return None
                with source(directory, DIR, [str(entry)]):
                    pass
            if "ca" in settings:
                with source(str(entry / "ca"), FILE, [str(entry)]):
                    pass
            return digest
        except (KeyError, TypeError, ValueError, OSError, Refused):
            return None

    def plain_deploy(self):
        self.sweep()
        origin = self.context.get("origin")
        absent = self.overlay_absent()
        model, digest = self.overlay_model()
        for entry in self.entries():
            state = self.state(entry)
            if not retained_source(state):
                continue
            matches = known_origin(origin) and state.get("origin") == origin
            if state["kind"] == "resetting" and known_origin(state.get("origin")):
                allowed = state.get("directOverlay")
                require(self.context.get("direct") and matches and allowed and
                        allowed == self.active_overlay(entry, model, digest), "stand-task-store-unconfirmed")
            elif not absent:
                require(matches or (not known_origin(state.get("origin")) and not self.overlay_owner(entry, model)),
                        "stand-task-store-unconfirmed")

    def begin_reset(self, proof):
        self.sweep()
        before = {}
        model, digest = self.overlay_model() if proof else ({}, None)
        for entry in self.entries():
            state = self.state(entry)
            if not self.recoverable(state, state.get("origin")):
                continue
            if proof and proof["origin"] == state["origin"]:
                overlay = self.active_overlay(entry, model, digest)
                had_permission = state["kind"] == "mounted" or state.get("directOverlay") == overlay
                before[entry.name] = {
                    "origin": state["origin"],
                    "mounted": state["kind"] == "mounted",
                    "reuse": overlay if had_permission else None,
                    "bound": any(overlaps(str(entry), path) for path in proof["sources"]),
                }
            # Retire the existing deploy permission before the project command can run.
            if state["kind"] == "mounted" or "directOverlay" in state:
                state.pop("directOverlay", None)
                publish(entry / "record", {**state, "kind": "resetting"})
        return before

    def finish_reset(self, proof, before):
        self.sweep()
        origin = proof["origin"] if proof else None
        absent = self.overlay_absent()
        pinned = known_origin(origin) and self.context.get("origin") == origin
        model, digest = self.overlay_model() if proof and not absent else ({}, None)
        remaining = uncertain = 0
        for entry in self.entries():
            state = self.state(entry)
            if not retained_source(state):
                continue
            if self.recoverable(state, origin):
                previous = before.get(entry.name, {})
                observed = previous.get("origin") == origin
                # A successful arbitrary template cannot clear a prior failure just because
                # the source was already detached. Require a pinned reset or observed removal.
                recovered = pinned or (observed and (previous["mounted"] or previous["bound"]))
                bound = any(overlaps(str(entry), path) for path in proof["sources"])
                if absent and recovered and not bound:
                    publish(entry / "record", {**state, "kind": "released"})
                    continue
                overlay = previous.get("reuse")
                if observed and overlay and overlay == self.active_overlay(entry, model, digest):
                    # Only this invocation can restore its incoming direct permission.
                    # The channel still sees resetting and cannot reuse this issue.
                    publish(entry / "record", {**state, "directOverlay": overlay})
            remaining += 1
            uncertain += self.recoverable(state, self.context.get("origin"))
        self.sweep()
        return {"remaining": remaining, "uncertain": uncertain}


def operation_details():
    # The helper receives mount inspection data on stdin so it is not limited by argv size.
    raw = sys.argv[3] if len(sys.argv) > 3 and sys.argv[3] != "-" else sys.stdin.read()
    return json.loads(raw) if raw else None


def main():
    operation = sys.argv[1]
    store = Store(json.loads(sys.argv[2]))
    if operation == "lease":
        with contextlib.ExitStack() as live:
            with store.locked():
                lease = live.enter_context((store.leases / store.call).open("xb"))
                fcntl.lockf(lease, fcntl.LOCK_EX)
                store.sweep(store.call)
                try:
                    version = store.version()
                    store.reserve_copy(version, recover=True)
                    lease.write(version.name.encode("ascii"))
                    lease.flush()
                    os.fsync(lease.fileno())
                    fsync_dir(store.leases)
                    store.commit_binding()
                except Exception:
                    live.close()
                    store.sweep()
                    raise
            print(json.dumps({"result": None}), flush=True)
            sys.stdin.buffer.read()
        with store.locked():
            store.sweep()
            (store.leases / store.call).unlink(missing_ok=True)
        return None
    with store.locked(create=operation not in {"resetting", "reset", "plain-deploy"}) as available:
        if not available:
            return None
        if operation == "resetting":
            return store.begin_reset(operation_details() if len(sys.argv) > 3 else None)
        elif operation == "reset":
            proof = operation_details()
            before = proof.pop("before", {}) if proof else {}
            return store.finish_reset(proof, before)
        elif operation == "plain-deploy":
            store.plain_deploy()
        elif operation == "deploy-ready":
            store.deploy_ready(reserve=True)
        elif operation == "expose":
            return store.expose(operation_details())
        else:
            store.reserve(recover=operation == "check")
    return None


if __name__ == "__main__":
    try:
        print(json.dumps({"result": main()}), flush=True)
    except Refused as error:
        print(json.dumps({"reason": str(error)}), flush=True)
        sys.exit(77)
    except (OSError, ValueError, RecursionError, KeyError) as error:
        reason = "stand-task-storage" if isinstance(error, OSError) and error.errno in (
            errno.ENOSPC, errno.EIO, errno.EDQUOT) else "stand-task-invalid-input"
        print(json.dumps({"reason": reason}), flush=True)
        sys.exit(77)
