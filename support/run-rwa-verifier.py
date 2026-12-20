"""Run an RWA verifier with an approved, SHA-256-pinned local input set."""

import argparse
from contextlib import ExitStack, contextmanager
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

GUARD_SHA256 = "09242e97b30e2d103d6e4638d603257497ca0a1ce1fe067fb1982bcd349a59cb"
JOURNAL_NODE_SHA256 = "72e21d4997cdf1d1b4046a02d2d8556a5efae6d1d734d077674bc6b1e83a117e"
JOURNAL_SOURCES = {
    "lqc-flow-stocks-rwa-006-l/product-journal.mjs":
        "54035ce559aa0e84881d6ccbedbf2b60cb17969b3a279d08191ab92250655ba5",
    "lqc-flow-production-readiness-058-a/product-journal.mjs":
        "73fdfb7e39087be19d76ae576d285fc406cdddf3819e1127e3869df58f0486ba",
    "lqc-flow-production-readiness-057-x/account-journal.mjs":
        "c37bf0a6dd95a134ddf941eb2af1265b8ad1a609a98802ffe1e7a7736fe2dc1f",
}
WORKERS = {
    "W6-01": (
        "lqc-flow-stocks-rwa-006-g/check-compatibility.mjs",
        "d8ebce4abceb3132b099787ede4c9a876a7d00812aa0be3c91fcdc7e292c9397",
        ("baseline-f.json", "baseline-e.json", "candidate-g.json"),
        "COMPATIBILITY.json",
    ),
    "W6-02": (
        "lqc-flow-stocks-rwa-006-l/check-journal.mjs",
        "b263933d14851d5412bededd1cf6680f98b40fcc35cb8c2c22a120d807cc968b",
        tuple(JOURNAL_SOURCES),
        "JOURNAL-CHECK.json",
    ),
    "W6-03": (
        "lqc-flow-stocks-rwa-006-n/compatibility.py",
        "31a33f4d7bdfc9e07921351578995ba95926fc83fb4618145733f6ffc4902edd",
        ("candidate-n.json", "baseline-l.json", "baseline-005.json"),
        "ABI-STORAGE-COMPATIBILITY.json",
    ),
}
MAX_INPUT_BYTES = 32 * 1024 * 1024


class ReviewError(ValueError):
    """A controlled rejection at the verifier boundary."""


def require(condition, message):
    if not condition:
        raise ReviewError(message)


def load_guard(path):
    """Bootstrap the exact reviewed 058-Q guard before executing any of it."""
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC
    absolute = path.absolute()
    require(".." not in absolute.parts, "Guard path contains a parent traversal")
    with ExitStack() as stack:
        root = os.open("/", flags | os.O_DIRECTORY)
        stack.callback(os.close, root)
        fd = root
        for component in absolute.parts[1:-1]:
            fd = os.open(component, flags | os.O_DIRECTORY, dir_fd=fd)
            stack.callback(os.close, fd)
        with os.fdopen(os.open(absolute.name, flags | os.O_NONBLOCK, dir_fd=fd), "rb") as stream:
            info = os.fstat(stream.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                    and info.st_uid in (0, os.geteuid()) and not info.st_mode & 0o022
                    and info.st_size <= 128 * 1024, "Guard file failed custody checks")
            source = stream.read(info.st_size + 1)
    require(hashlib.sha256(source).hexdigest() == GUARD_SHA256, "058-Q guard SHA-256 mismatch")
    namespace = {"__name__": "rwa_058q_guard"}
    exec(compile(source, "verify-package.py", "exec"), namespace)
    return namespace


def read_pinned(guard, directory, name, pin):
    guard["expected_digest"](pin)
    with guard["open_input"](directory, guard["relative_parts"](name)) as (stream, info):
        require(0 < info.st_size <= MAX_INPUT_BYTES, "Input size is outside the admitted range")
        data = stream.read(info.st_size + 1)
    require(len(data) == info.st_size and hashlib.sha256(data).hexdigest() == pin,
            "Input length or SHA-256 mismatch")
    return data


def load_manifest(guard, directory, approval, verifier, roles):
    guard["expected_digest"](approval)
    data = read_pinned(guard, directory, "INPUT-PINS.json", approval)
    manifest = json.loads(data, object_pairs_hook=guard["unique_json"])
    expected = {"schema", "verifier", "inputs"}
    if verifier != "W6-03":
        expected.add("nodeSha256")
    require(isinstance(manifest, dict) and set(manifest) == expected
            and type(manifest["schema"]) is int and manifest["schema"] == 1
            and manifest["verifier"] == verifier, "Input manifest schema or verifier is invalid")
    require(isinstance(manifest["inputs"], dict) and set(manifest["inputs"]) == set(roles),
            "Input manifest must contain exactly the declared files")
    if verifier != "W6-03":
        guard["expected_digest"](manifest["nodeSha256"])
    if verifier == "W6-02":
        require(manifest["inputs"] == JOURNAL_SOURCES and manifest["nodeSha256"] == JOURNAL_NODE_SHA256,
                "Journal module graph or Node runtime differs from the sealed baseline")
    return manifest


@contextmanager
def open_node(guard, path, pin):
    require(path is not None, "An approved local Node binary is required")
    path = guard["absolute"](path)
    with guard["open_directory"](path.parent) as parent:
        with guard["open_input"](parent, (path.name,)) as (stream, info):
            require(0 < info.st_size <= 256 * 1024 * 1024 and bool(info.st_mode & 0o100),
                    "Node must be an executable regular file")
            # Stage the validated executable privately before starting it. A caller replacing
            # or modifying the original pathname after admission cannot change the executable.
            yield stream, info.st_size, pin


def write_new(guard, root, name, data, mode=0o600):
    parts = guard["relative_parts"](name)
    with guard["descend"](root, parts[:-1], create=True) as parent:
        fd = os.open(parts[-1], guard["NEW_FILE_FLAGS"], mode, dir_fd=parent)
        with os.fdopen(fd, "wb") as stream:
            stream.write(data)


def reject_json_constant(_value):
    raise ReviewError("Non-finite JSON numbers are not admitted")


def check_json(guard, data):
    return json.loads(data, object_pairs_hook=guard["unique_json"], parse_constant=reject_json_constant)


def stage_node(guard, scratch, path, pin):
    with open_node(guard, path, pin) as (source, size, expected):
        fd = os.open("node", guard["NEW_FILE_FLAGS"], 0o500, dir_fd=scratch)
        with os.fdopen(fd, "wb") as output:
            require(guard["sha_stream"](source, size, output) == expected, "Node SHA-256 mismatch")


def inputs_and_worker(guard, inputs, options):
    worker_path, worker_pin, roles, output = WORKERS[options.verifier]
    manifest = load_manifest(guard, inputs, options.pins_sha256, options.verifier, roles)
    data = {name: read_pinned(guard, inputs, name, manifest["inputs"][name]) for name in roles}
    if options.verifier != "W6-02":
        for content in data.values():
            require(isinstance(check_json(guard, content), dict), "Compiler input must be a JSON object")
    bundle = Path(__file__).absolute().parent.parent
    with guard["open_directory"](bundle) as directory:
        worker = read_pinned(guard, directory, worker_path, worker_pin)
    return worker_path, worker, data, output, manifest.get("nodeSha256")


def run_private(guard, output_root, options, plan):
    worker_path, worker, data, output, runtime = plan
    with guard["private_work"](output_root) as (scratch_parent, check_scratch):
        with guard["descend"](scratch_parent, ("restore",), create=True) as scratch:
            if runtime:
                stage_node(guard, scratch, options.node, runtime)
            if options.check_inputs:
                return
            write_new(guard, scratch, worker_path, worker, 0o400)
            if options.verifier == "W6-02":
                for name, content in data.items():
                    write_new(guard, scratch, name, content, 0o400)
                stdin = b""
            else:
                stdin = b"[" + b",".join(data.values()) + b"]"
            directory = f"/proc/self/fd/{scratch}"
            executable = directory + "/node" if runtime else sys.executable
            check_scratch()
            result = subprocess.run(
                [executable, worker_path], cwd=directory, pass_fds=(scratch,),
                env={"LC_ALL": "C", "TMPDIR": ".", "PYTHONDONTWRITEBYTECODE": "1"},
                input=stdin, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                timeout=45, check=False,
            )
            require(result.returncode == 0 and 0 < len(result.stdout) <= MAX_INPUT_BYTES,
                    "Verification worker failed or returned an invalid result size")
            require(isinstance(check_json(guard, result.stdout), dict), "Result is not a JSON object")
        with guard["private_work"](output_root) as (result_parent, check_result):
            with guard["descend"](result_parent, ("restore",), create=True) as staged:
                write_new(guard, staged, output, result.stdout)
            check_result()
            guard["publish"](result_parent, output_root, options.result_name)


def run(options):
    require(sys.platform == "linux" and os.path.isdir("/proc/self/fd"), "Linux procfs is required")
    require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}", options.result_name) is not None,
            "Result must be a single safe directory name")
    guard = load_guard(options.guard)
    input_path = guard["absolute"](options.inputs)
    output_path = guard["absolute"](options.output)
    require(not input_path.is_relative_to(output_path) and not output_path.is_relative_to(input_path),
            "Input and output roots must be disjoint")
    with guard["open_directory"](input_path) as inputs, guard["open_directory"](output_path) as output:
        guard["check_directory"](output, private=True)
        run_private(guard, output, options, inputs_and_worker(guard, inputs, options))
    print("PASS approved input admission" if options.check_inputs else "PASS private verifier result written")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("verifier", choices=WORKERS)
    parser.add_argument("--guard", type=Path, required=True, help="Published 058-Q guard with the pinned hash")
    parser.add_argument("--inputs", type=Path, required=True, help="Approved input root with INPUT-PINS.json")
    parser.add_argument("--pins-sha256", required=True, help="Manifest digest supplied by the approver")
    parser.add_argument("--output", type=Path, required=True, help="Separate owner-only output directory")
    parser.add_argument("--result-name", required=True, help="New directory name for the result")
    parser.add_argument("--node", type=Path, help="Approved external Node binary for W6-01 or W6-02")
    parser.add_argument("--check-inputs", action="store_true", help="Validate inputs without running a verifier")
    try:
        run(parser.parse_args())
    except (ValueError, OSError, RecursionError, subprocess.SubprocessError):
        # Keep private paths, compiler values and financial evidence out of CLI diagnostics.
        parser.exit(1, "RWA verification rejected. Check the approved inputs and private output boundary.\n")


if __name__ == "__main__":
    main()
