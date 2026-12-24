"""Review approved archived evidence with two offline, read-only workers."""
import argparse
from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys

RUNNER_SHA256 = "627b5e32c5fbf98620116c8b2953298020526b9e926dd52ba335a62c9f87802d"
NODE_SHA256 = "72e21d4997cdf1d1b4046a02d2d8556a5efae6d1d734d077674bc6b1e83a117e"
ETHERS_SHA256 = "b016b0c3898c78fd8156466eb1ff1f42c9df951c2f0d64c9bdf799fe745b0a6c"
WORKERS = {
    "W5-04": (
        "lqc-flow-production-readiness-058-d/check-financial-evidence.mjs",
        "3ba8fa392f4ddecc3ea0aaa9f5564540be3914ef8c021f682666684f543437fb",
        ("LIVE-DEPLOYMENT.json", "PRODUCT-TX-CHECKPOINT.json",
         "VERIFIED-RECEIPTS.json", "CREDIT-PROOFS.json"),
        ("PAYOUT-RECEIPT-EVIDENCE.json",),
    ),
    "W5-08": (
        "lqc-flow-production-readiness-058-l/verify-bindings.mjs",
        "5649f514ffe25b26ef515198cd6aa2a0d1dca2b1ee33dfe763b05f974a5ed7ab",
        ("058-e-deployment.json", "058-e-bindings.json", "058-e-transactions.json",
         "058-f-transactions.json", "058-j-checkpoint.json", "058-j-transactions.json",
         "058-k-checkpoint.json", "058-k-transactions.json", "058-k-space-checkpoint.json",
         "058-k-space-transactions.json", "058-l-checkpoint.json",
         "058-l-transactions.json", "058-l-quota-transactions.json"),
        ("BINDING-REGISTRY.json", "BINDING-CHECK.json"),
    ),
}


def require(condition, message):
    if not condition:
        raise ValueError(message)


def load_runner(path):
    """Authenticate the exact published RWA launcher before reusing its helpers."""
    path = path.absolute()
    require(".." not in path.parts and path.name, "Invalid RWA launcher path")
    flags = os.O_RDONLY | os.O_NOFOLLOW | os.O_CLOEXEC
    with ExitStack() as stack:
        directory = os.open("/", flags | os.O_DIRECTORY)
        stack.callback(os.close, directory)
        for part in path.parts[1:-1]:
            directory = os.open(part, flags | os.O_DIRECTORY, dir_fd=directory)
            stack.callback(os.close, directory)
        fd = os.open(path.name, flags | os.O_NONBLOCK, dir_fd=directory)
        with os.fdopen(fd, "rb") as stream:
            info = os.fstat(stream.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1
                    and info.st_uid in (0, os.geteuid()) and not info.st_mode & 0o022
                    and 0 < info.st_size <= 128 * 1024, "Untrusted RWA launcher file")
            source = stream.read(info.st_size + 1)
    require(hashlib.sha256(source).hexdigest() == RUNNER_SHA256, "RWA launcher SHA-256 mismatch")
    runner = {"__name__": "approved_rwa_custody", "__file__": str(path)}
    exec(compile(source, "run-rwa-verifier.py", "exec"), runner)
    return runner


def approved_inputs(runner, guard, root, options, roles):
    read = runner["read_pinned"]
    parse = runner["check_json"]
    manifest = parse(guard, read(guard, root, "INPUT-PINS.json", options.pins_sha256))
    require(isinstance(manifest, dict)
            and set(manifest) == {"schema", "verifier", "inputs"}
            and type(manifest["schema"]) is int and manifest["schema"] == 1
            and manifest["verifier"] == options.verifier, "Invalid approval manifest")
    pins = manifest["inputs"]
    require(isinstance(pins, dict) and set(pins) == set(roles), "Incorrect approved input roles")
    records = {}
    for role in roles:
        data = parse(guard, read(guard, root, role, pins[role]))
        require(isinstance(data, (dict, list)), "Evidence must be structured JSON")
        records[role] = data
    return records


def execute(runner, guard, output_root, options, worker, code, ethers, inputs, expected):
    with guard["private_work"](output_root) as (scratch_owner, check_scratch):
        with guard["descend"](scratch_owner, ("restore",), create=True) as work:
            runner["stage_node"](guard, work, options.node, NODE_SHA256)
            if options.check_inputs:
                return
            write = runner["write_new"]
            write(guard, work, worker, code, 0o400)
            ethers_name = str(Path(worker).with_name("ethers.mjs"))
            write(guard, work, ethers_name, ethers, 0o400)
            directory = f"/proc/self/fd/{work}"
            executable = directory + "/node"
            check_scratch()
            result = subprocess.run(
                [executable, worker], cwd=directory, pass_fds=(work,),
                env={"LC_ALL": "C", "TMPDIR": "."}, input=inputs,
                stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
                timeout=45, check=False,
            )
            require(result.returncode == 0 and 0 < len(result.stdout) <= runner["MAX_INPUT_BYTES"],
                    "Evidence worker failed or exceeded its result limit")
            reports = runner["check_json"](guard, result.stdout)
            require(isinstance(reports, dict) and set(reports) == set(expected)
                    and all(isinstance(report, dict) for report in reports.values()),
                    "Result schema does not match the declared reports")
        with guard["private_work"](output_root) as (result_parent, check_result):
            with guard["descend"](result_parent, ("restore",), create=True) as private:
                for name in expected:
                    body = (json.dumps(reports[name], indent=2, ensure_ascii=False) + "\n").encode()
                    write(guard, private, name, body)
            check_result()
            guard["publish"](result_parent, output_root, options.result_name)


def run(options):
    require(sys.platform == "linux" and os.path.isdir("/proc/self/fd"), "Linux procfs required")
    require(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,95}", options.result_name),
            "Result name must be one safe path component")
    runner = load_runner(options.rwa_runner)
    guard = runner["load_guard"](options.guard)
    inputs = guard["absolute"](options.inputs)
    output = guard["absolute"](options.output)
    require(not inputs.is_relative_to(output) and not output.is_relative_to(inputs),
            "Input and output roots must be disjoint")
    worker, pin, roles, expected = WORKERS[options.verifier]
    support = guard["absolute"](options.ethers)
    package = Path(__file__).absolute().parent.parent
    with guard["open_directory"](inputs) as in_root, guard["open_directory"](output) as out_root:
        guard["check_directory"](out_root, private=True)
        require(guard["identity"](os.fstat(in_root)) != guard["identity"](os.fstat(out_root)),
                "Input and output roots must be different directory objects")
        data = approved_inputs(runner, guard, in_root, options, roles)
        with guard["open_directory"](support.parent) as directory:
            ethers = runner["read_pinned"](guard, directory, support.name, ETHERS_SHA256)
        with guard["open_directory"](package) as directory:
            code = runner["read_pinned"](guard, directory, worker, pin)
        execute(runner, guard, out_root, options, worker, code, ethers,
                json.dumps(data, ensure_ascii=False, allow_nan=False).encode(), expected)
    print("PASS approved input admission" if options.check_inputs else "PASS private evidence reports written")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("verifier", choices=WORKERS)
    for option in ("rwa-runner", "guard", "node", "ethers", "inputs", "output"):
        parser.add_argument("--" + option, required=True, type=Path)
    parser.add_argument("--pins-sha256", required=True)
    parser.add_argument("--result-name", required=True)
    parser.add_argument("--check-inputs", action="store_true")
    try:
        run(parser.parse_args())
    except (ValueError, OSError, RecursionError, subprocess.SubprocessError):
        parser.exit(1, "Evidence review rejected. Check the approved inputs and private output directory.\n")


if __name__ == "__main__":
    main()
