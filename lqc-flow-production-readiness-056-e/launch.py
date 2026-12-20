"""Verify and launch only the isolated 056-E integration test."""
import argparse
import hashlib
import json
from pathlib import Path
import runpy
import shutil
import subprocess
import sys
import tempfile


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def main():
    here = Path(__file__).resolve().parent
    root = here.parent
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("runtime", type=Path)
    parser.add_argument("--release-pin", required=True)
    args = parser.parse_args()
    runtime = args.runtime.resolve()
    candidate = here / "RELEASE.json"
    require(digest(candidate) == args.release_pin, "056-E release digest mismatch")
    release = json.loads(candidate.read_text())
    require(release["scope"] == "OFFLINE_FIXTURE_ONLY", "unexpected execution policy")

    base = root / "lqc-flow-production-readiness-055-e" / "RELEASE.json"
    require(digest(base) == release["runtimeReleaseSha256"], "055-E release pin mismatch")
    original = json.loads(base.read_text())
    checker = root / "lqc-flow-production-readiness-055-c" / "check.py"
    require(digest(checker) == original["base055C"]["checkerSha256"], "055-E checker pin mismatch")
    guard = runpy.run_path(str(checker))
    guard["verify_tree"](runtime, "RUNTIME.json", original["candidateRuntimeManifestSha256"])
    for name, data in original["native"].items():
        require(digest(runtime / "bin" / name) == data["candidate"], "native binary pin mismatch")

    with tempfile.TemporaryDirectory(prefix="lqc056e-") as temporary:
        stage = Path(temporary)
        for relative, expected in release["stagedInputs"].items():
            source = root / relative
            require(source.resolve().is_relative_to(root) and not source.is_symlink(), "invalid source path")
            require(digest(source) == expected, "input pin mismatch: " + relative)
            target = stage / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(source, target)
            require(digest(target) == expected, "staged bytes changed")
        (stage / "dex").symlink_to(runtime / "dex", target_is_directory=True)
        print("PASS 055-E runtime tree and staged 056-E input pins", flush=True)
        subprocess.run([str(runtime / "node/bin/node"), "--disable-warning=ExperimentalWarning",
                        str(stage / here.name / "verify.mjs")], cwd=stage, env=guard["clean_env"](runtime),
                       check=True, timeout=30)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, OSError, subprocess.SubprocessError) as error:
        sys.exit("RELEASE_HOLD: " + str(error))
