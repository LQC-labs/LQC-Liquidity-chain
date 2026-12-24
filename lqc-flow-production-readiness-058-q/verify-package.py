"""Verify pinned 058-Q transport archives and optionally restore their files."""
import argparse
from contextlib import contextmanager
import ctypes
import errno
import gzip
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import secrets
import shutil
import stat
import sys
import tarfile
import tempfile
import zlib

CHUNK_SIZE = 1024 * 1024
MAX_METADATA_BYTES = 32 * CHUNK_SIZE
MAX_TAR_PADDING = CHUNK_SIZE
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
NEW_FILE_FLAGS = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC
RENAME_NOREPLACE = 1
NAMESPACE_ROOT_UID = os.stat("/").st_uid


class PackageError(ValueError):
    """A rejected package or filesystem boundary."""


def require(condition, message):
    if not condition:
        raise PackageError(message)


def absolute(path):
    path = Path(path).absolute()
    require(path.anchor == "/" and ".." not in path.parts, "Unsafe filesystem path")
    return path


def relative_parts(name):
    require(isinstance(name, str) and name and "\\" not in name and "\0" not in name
            and not re.match(r"^[A-Za-z]:", name), "Unsafe package path")
    path = PurePosixPath(name)
    require(path.parts and not path.is_absolute() and ".." not in path.parts
            and path.as_posix() == name, "Unsafe package path")
    return path.parts


def identity(info):
    return info.st_dev, info.st_ino


def trusted_owner(info, *, exact_user=False):
    uid = os.geteuid()
    return info.st_uid == uid or (not exact_user and info.st_uid in (0, NAMESPACE_ROOT_UID))


def check_directory(fd, *, private=False, exact_user=False, shared_sticky=False):
    info = os.fstat(fd)
    mode = stat.S_IMODE(info.st_mode)
    require(stat.S_ISDIR(info.st_mode) and trusted_owner(info, exact_user=exact_user or private),
            "Untrusted directory owner or type")
    if private:
        require(mode == 0o700, "Working directory must have mode 0700")
    else:
        sticky = shared_sticky and info.st_uid in (0, NAMESPACE_ROOT_UID) and bool(mode & stat.S_ISVTX)
        require((mode & 0o022) == 0 or sticky, "Unsafe directory permissions")


@contextmanager
def open_directory(path):
    """Anchor every path component without following a symlink."""
    fd = os.open("/", DIR_FLAGS)
    try:
        check_directory(fd)
        for name in path.parts[1:]:
            child = os.open(name, DIR_FLAGS, dir_fd=fd)
            os.close(fd)
            fd = child
            check_directory(fd, shared_sticky=True)
        yield fd
    finally:
        os.close(fd)


@contextmanager
def descend(root, parts, *, create=False):
    fd = os.dup(root)
    try:
        for name in parts:
            if create:
                try:
                    os.mkdir(name, mode=0o700, dir_fd=fd)
                except FileExistsError:
                    pass
            child = os.open(name, DIR_FLAGS, dir_fd=fd)
            os.close(fd)
            fd = child
            check_directory(fd, private=create)
        yield fd
    finally:
        os.close(fd)


def check_regular(info):
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1,
            "Input must be a regular, singly linked file")
    require(trusted_owner(info) and stat.S_IMODE(info.st_mode) & 0o022 == 0,
            "Untrusted input file owner or permissions")


@contextmanager
def open_input(root, parts):
    with descend(root, parts[:-1]) as parent:
        # O_PATH lets us reject non-regular files before opening their contents.
        metadata = os.open(parts[-1], os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=parent)
        try:
            original = os.fstat(metadata)
            check_regular(original)
            fd = os.open(f"/proc/self/fd/{metadata}", os.O_RDONLY | os.O_CLOEXEC)  # kernel descriptor link
        finally:
            os.close(metadata)
        with os.fdopen(fd, "rb") as stream:
            opened = os.fstat(stream.fileno())
            check_regular(opened)
            require(identity(opened) == identity(original), "Input descriptor changed")
            yield stream, opened


@contextmanager
def private_work(parent):
    name = ".lqc-058q-" + secrets.token_hex(16)
    os.mkdir(name, mode=0o700, dir_fd=parent)
    created = identity(os.stat(name, dir_fd=parent, follow_symlinks=False))
    def check_visible():
        try:
            current = os.stat(name, dir_fd=parent, follow_symlinks=False)
        except FileNotFoundError:
            raise PackageError("Working directory was moved; manual cleanup required") from None
        require(stat.S_ISDIR(current.st_mode) and identity(current) == created,
                "Working directory changed; manual cleanup required")

    try:
        fd = os.open(name, DIR_FLAGS, dir_fd=parent)
        try:
            require(identity(os.fstat(fd)) == created, "Working directory changed during creation")
            check_directory(fd, private=True)
            try:
                yield fd, check_visible
            finally:
                # Delete only the staged tree through its pinned parent FD.
                # A missing tree is normal after the atomic publish.
                try:
                    shutil.rmtree("restore", dir_fd=fd)
                except FileNotFoundError:
                    pass
        finally:
            os.close(fd)
    finally:
        # Never recurse into the original workspace name. If someone moved the
        # workspace, leave the substitute and report the remaining directory.
        check_visible()
        os.rmdir(name, dir_fd=parent)


def expected_digest(value):
    require(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{64}", value),
            "Invalid SHA-256 pin")
    return value


def count(value):
    require(type(value) is int and value >= 0, "Invalid package count or size")
    return value


def sha_stream(stream, size, sink=None):
    digest = hashlib.sha256()
    remaining = size
    while remaining:
        chunk = stream.read(min(remaining, CHUNK_SIZE))
        require(chunk, "Truncated input")
        remaining -= len(chunk)
        digest.update(chunk)
        if sink is not None:
            sink.write(chunk)
    require(not stream.read(1), "Input exceeds declared size")
    return digest.hexdigest()


def unique_json(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, "Duplicate JSON key")
        result[key] = value
    return result


def load_pinned_json(root, name, expected):
    expected_digest(expected)
    with open_input(root, relative_parts(name)) as (stream, info):
        require(info.st_size <= MAX_METADATA_BYTES, "Metadata is too large")
        data = stream.read(info.st_size + 1)
    require(len(data) == info.st_size and hashlib.sha256(data).hexdigest() == expected,
            "Metadata size or hash mismatch")
    return json.loads(data, object_pairs_hook=unique_json)


def inventory(bundle, meta):
    rows = load_pinned_json(bundle, meta["inventory"], meta["inventorySha256"])
    require(isinstance(rows, list), "Invalid inventory")
    entries = {}
    for row in rows:
        name = row["path"]
        relative_parts(name)
        require(name not in entries, "Duplicate inventory path")
        expected_digest(row["sha256"])
        count(row["bytes"])
        mode = row["mode"]
        require(type(mode) is int and 0 <= mode <= 0o777 and mode & 0o022 == 0,
                "Invalid inventory mode")
        entries[name] = row
    require(len(entries) == count(meta["fileCount"])
            and sum(row["bytes"] for row in entries.values()) == count(meta["uncompressedBytes"]),
            "Inventory aggregate mismatch")
    return entries


def validate_combined(base, supplement, spec):
    require(base.keys().isdisjoint(supplement), "Archive scope overlap")
    entries = base | supplement
    require(len(entries) == count(spec["totalFiles"])
            and sum(row["bytes"] for row in entries.values()) == count(spec["totalUncompressedBytes"]),
            "Package aggregate mismatch")
    for name in entries:
        require(all(parent.as_posix() not in entries for parent in PurePosixPath(name).parents),
                "Inventory file and directory conflict")
    return entries


def consume_member(archive, member, row, dest, parts):
    source = archive.extractfile(member)
    require(source is not None, "Cannot read archive member")
    with source:
        if dest is None:
            require(sha_stream(source, row["bytes"]) == row["sha256"], "Archive payload hash mismatch")
            return
        with descend(dest, parts[:-1], create=True) as parent:
            fd = os.open(parts[-1], NEW_FILE_FLAGS, 0o600, dir_fd=parent)
            with os.fdopen(fd, "wb") as output:
                require(sha_stream(source, row["bytes"], output) == row["sha256"],
                        "Archive payload hash mismatch")
                output.flush()
                os.fchmod(output.fileno(), row["mode"])


def extract(bundle, meta, entries, scratch, dest):
    size = count(meta["archiveBytes"])
    expected = expected_digest(meta["archiveSha256"])
    # Hash a private snapshot and parse that very snapshot. Re-reading the
    # checked inode would still permit in-place changes between hash and parse.
    with tempfile.TemporaryFile(dir=f"/proc/self/fd/{scratch}") as snapshot:
        with open_input(bundle, relative_parts(meta["archive"])) as (source, info):
            require(info.st_size == size, "Archive size mismatch")
            require(sha_stream(source, size, snapshot) == expected, "Archive hash mismatch")
        snapshot.seek(0)
        seen = set()
        with gzip.GzipFile(fileobj=snapshot) as compressed, io.BufferedReader(compressed) as stream:
            with tarfile.open(fileobj=stream, mode="r:") as archive:
                for member in archive:
                    parts = relative_parts(member.name)
                    require(member.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and not member.issparse(),
                            "Non-regular archive member")
                    require(member.name in entries and member.name not in seen,
                            "Unexpected or duplicate archive member")
                    row = entries[member.name]
                    require(member.size == row["bytes"] and member.mode == row["mode"],
                            "Archive metadata mismatch")
                    consume_member(archive, member, row, dest, parts)
                    seen.add(member.name)
                require(seen == entries.keys(), "Archive member omission")
                # Include the first terminator block, then read through gzip EOF
                # to verify framing and exclude a subsequent non-padding payload.
                stream.seek(archive.offset)
                padding = stream.read(MAX_TAR_PADDING + 1)
                require(2 * tarfile.BLOCKSIZE <= len(padding) <= MAX_TAR_PADDING
                        and len(padding) % tarfile.BLOCKSIZE == 0 and not any(padding),
                        "Invalid archive trailer")
    return len(seen)


def verify_restored(dest, entries):
    for name, row in entries.items():
        with open_input(dest, relative_parts(name)) as (stream, info):
            require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == row["mode"]
                    and info.st_size == row["bytes"]
                    and sha_stream(stream, row["bytes"]) == row["sha256"],
                    "Restored file does not match inventory")


def publish(source_parent, dest_parent, dest_name):
    """Atomically publish a verified directory without replacing any entry."""
    rename = getattr(ctypes.CDLL(None, use_errno=True), "renameat2", None)
    require(rename is not None, "Atomic no-replace rename is unavailable")
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(source_parent, b"restore", dest_parent, os.fsencode(dest_name), RENAME_NOREPLACE):
        error = ctypes.get_errno()
        require(error != errno.EEXIST, "Destination already exists")
        raise OSError(error, os.strerror(error))


def verify_package(bundle_path, trusted_pin, dest_path=None):
    require(sys.platform == "linux" and hasattr(os, "O_PATH") and os.path.isdir("/proc/self/fd")
            and shutil.rmtree.avoids_symlink_attacks, "Linux descriptor-safe runtime required")
    bundle_path = absolute(bundle_path)
    dest_path = absolute(dest_path) if dest_path is not None else None
    require(bundle_path != Path("/"), "Dedicated bundle directory required")
    work_path = dest_path.parent if dest_path is not None else absolute(os.getenv("TMPDIR") or "/tmp")
    if dest_path is not None:
        require(dest_path.name and bundle_path not in dest_path.parents,
                "Destination must be a new directory outside the bundle")
    with open_directory(bundle_path) as bundle, open_directory(work_path) as parent:
        check_directory(bundle)
        if dest_path is not None:
            check_directory(parent, exact_user=True)
            try:
                os.stat(dest_path.name, dir_fd=parent, follow_symlinks=False)
            except FileNotFoundError:
                pass
            else:
                raise PackageError("Destination already exists")
        else:
            check_directory(parent, shared_sticky=True)
        spec = load_pinned_json(bundle, "PACKAGE-MANIFEST.json", trusted_pin)
        base = inventory(bundle, spec["base"])
        supplement = inventory(bundle, spec["supplement"])
        entries = validate_combined(base, supplement, spec)

        def verify(scratch, dest):
            return {"base": extract(bundle, spec["base"], base, scratch, dest),
                    "supplement": extract(bundle, spec["supplement"], supplement, scratch, dest)}

        with private_work(parent) as (scratch, check_work_visible):
            if dest_path is None:
                counts = verify(scratch, None)
            else:
                os.mkdir("restore", mode=0o700, dir_fd=scratch)
                with descend(scratch, ("restore",)) as dest:
                    check_directory(dest, private=True)
                    counts = verify(scratch, dest)
                    verify_restored(dest, entries)
                    # Recheck the requested parent before publishing. Both the
                    # commit and cleanup stay anchored to their original FDs.
                    with open_directory(work_path) as visible:
                        require(identity(os.fstat(parent)) == identity(os.fstat(visible)),
                                "Destination parent changed during verification")
                        here = os.stat("restore", dir_fd=scratch, follow_symlinks=False)
                        require(identity(here) == identity(os.fstat(dest))
                                and stat.S_ISDIR(here.st_mode), "Staged output changed")
                        check_work_visible()
                        publish(scratch, visible, dest_path.name)
    return {"status": "PASS_PACKAGE_BYTES", "scope": "file transport and pin verification only",
            "counts": counts, "totalFiles": len(entries),
            "uncompressedBytes": spec["totalUncompressedBytes"],
            "destination": str(dest_path) if dest_path is not None else None,
            "verifiedOutputFiles": dest_path is not None, "financialTransactions": 0,
            "externalRpcCalls": 0,
            "independentHostDetermination": "requires separate attested host evidence"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--trusted-package-sha256", required=True)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--destination", type=Path)
    action.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()
    try:
        result = verify_package(args.bundle, args.trusted_package_sha256.lower(), args.destination)
    except PackageError as error:
        sys.exit(f"RELEASE_HOLD: {error}")
    except OSError as error:
        sys.exit(f"RELEASE_HOLD: filesystem operation failed ({errno.errorcode.get(error.errno, 'UNKNOWN')})")
    except (ValueError, TypeError, KeyError, EOFError, tarfile.TarError, zlib.error, RecursionError):
        sys.exit("RELEASE_HOLD: malformed package metadata or archive")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
