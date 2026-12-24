"""Restore and admit only the sealed 055-E offline proof fixture."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def load(path):
    return json.loads(path.read_text())


def proof_request(runtime, overlay, work, env):
    evidence = overlay / "lqc-flow-production-readiness-055-d"
    fixture = load(evidence / "fixture/evm.json")
    root = load(evidence / "FOCUSED-RESULT.json")["candidate"]["evm"]["checkpoint"]
    slot = "0x" + "00" * 32
    store = work / "state"
    shutil.copytree(overlay / "fixture/state", store)
    rows = [{"Action": "init", "Profile": "JENNER", "Data": root},
            {"Action": "validator-proof", "Data": json.dumps({"Root": root, "Address": fixture["contract"], "Slots": [slot]})}]
    # The gateway owns the command stream; no user-supplied calls are accepted.
    child = subprocess.run([str(runtime / "bin/bsc-vm")], cwd=work,
                           env={**env, "LQC054D_STORE": str(store)}, input="".join(json.dumps(row) + "\n" for row in rows),
                           text=True, capture_output=True, check=True, timeout=30)
    returned = [json.loads(line) for line in child.stdout.splitlines()]
    require(len(returned) == 2 and not any(row["Error"] for row in returned), "state proof request was rejected")
    require(returned[0]["Result"]["Restored"] == root and returned[0]["Result"]["ChainID"] == 31337,
            "checkpoint or fixture chain mismatch")
    proof = work / "proof.json"
    proof.write_text(json.dumps({"proof": returned[1]["Result"]}, indent=2) + "\n")
    return proof


def main():
    os.umask(0o022)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("restore", "audit"))
    for name in ("release", "overlay", "bundle", "runtime"):
        parser.add_argument(name, type=Path)
    parser.add_argument("--release-pin", required=True)
    parser.add_argument("--base-runtime", type=Path)
    args = parser.parse_args()
    directory, overlay, bundle, runtime = (getattr(args, name).resolve() for name in ("release", "overlay", "bundle", "runtime"))
    release_file = directory / "RELEASE.json"
    require(not release_file.is_symlink() and digest(release_file) == args.release_pin, "trusted release SHA-256 mismatch")
    release = load(release_file)
    require(release["release"] == "055-E" and release["productionReadiness"] == "HOLD"
            and release["operationalFinality"] == "FINALITY_HOLD", "unexpected release policy")
    checker = overlay / "lqc-flow-production-readiness-055-c/check.py"
    require(not checker.is_symlink() and digest(checker) == release["base055C"]["checkerSha256"], "base checker mismatch")
    check = runpy.run_path(str(checker))
    check["verify_tree"](overlay, "OVERLAY.json", release["overlayManifestSha256"])
    check["verify_tree"](bundle, "INPUTS.json", release["base055C"]["inputManifestSha256"])
    require(digest(bundle / "HOST-ABI.json") == release["base055C"]["hostAbiSha256"], "host ABI policy mismatch")
    require(digest(bundle / "dex/package-lock.json") == release["npmLockSha256"], "npm lock mismatch")
    require(not any(runtime.is_relative_to(p) for p in (bundle, overlay, directory)), "runtime must use a separate directory")
    candidate_manifest = overlay / "RUNTIME.json"
    require(digest(candidate_manifest) == release["candidateRuntimeManifestSha256"], "candidate runtime manifest mismatch")
    native = release["native"]
    require(set(native) == {"bsc-vm", "parlia"}, "unexpected approved native tool set")

    if args.action == "restore":
        require(not runtime.exists(), "restore requires a fresh runtime directory")
        with tempfile.TemporaryDirectory(dir=runtime.parent, prefix=".restore-055e-") as temp:
            base = args.base_runtime.resolve() if args.base_runtime else Path(temp) / "baseline"
            if args.base_runtime is None:
                check["restore"](bundle, base, record_host=False)
            check["verify_tree"](base, "RUNTIME.json", release["base055C"]["runtimeManifestSha256"])
            # Stage on the target filesystem. Publish only after full admission.
            staged = Path(temp) / "candidate"
            shutil.copytree(base, staged, symlinks=True)
            for name, pins in native.items():
                source = overlay / "lqc-flow-production-readiness-055-d/candidate/bin" / name
                target = staged / "bin" / name
                require(digest(target) == pins["baseline"] and digest(source) == pins["candidate"], f"native binding mismatch: {name}")
                shutil.copy2(source, target)
            shutil.copy2(candidate_manifest, staged / "RUNTIME.json")
            check["verify_tree"](staged, "RUNTIME.json", release["candidateRuntimeManifestSha256"])
            check["host_check"](bundle, staged)
            staged.rename(runtime)
        print("PASS sealed 055-E runtime restored; 055-C and 055-D remain separate")
        return

    # Verify all approved paths, modes, links, content and host ABI before starting any native tool.
    check["verify_tree"](runtime, "RUNTIME.json", release["candidateRuntimeManifestSha256"])
    for name, pins in native.items():
        require(digest(runtime / "bin" / name) == pins["candidate"], f"unapproved binary: {name}")
    check["host_check"](bundle, runtime)
    env = check["clean_env"](runtime)
    with tempfile.TemporaryDirectory(dir=runtime.parent, prefix=".proof-055e-") as temporary:
        work = Path(temporary)
        proof = proof_request(runtime, overlay, work, env)
        subprocess.run([str(runtime / "node/bin/node"), str(overlay / "proof.mjs"),
                        str(bundle), str(runtime), str(overlay), str(proof)],
                       cwd=work, env=env, check=True, timeout=45)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        sys.exit(f"RELEASE_HOLD: {error}")
