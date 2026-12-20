"""Verify and run the isolated 055-C audit runtime. No deployment or RPC entry point."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import tarfile


def digest(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def require(condition, message):
    if not condition:
        raise ValueError(message)


def profile(root, excluded=()):
    rows = {}
    for path in sorted(root.rglob("*")):
        name = path.relative_to(root).as_posix()
        if name in excluded:
            continue
        mode = path.lstat().st_mode
        if stat.S_ISLNK(mode):
            target = os.readlink(path)
            actual = path.resolve(strict=True)
            require(not os.path.isabs(target) and actual.is_relative_to(root), f"out-of-tree link: {name}")
            rows[name] = ["symlink", target]
        elif stat.S_ISDIR(mode):
            rows[name] = ["directory"]
        elif stat.S_ISREG(mode):
            rows[name] = ["file", stat.S_IMODE(mode), digest(path)]
        else:
            raise ValueError(f"unsupported file type: {name}")
    return rows


def verify_tree(root, manifest, pin):
    file = root / manifest
    require(not file.is_symlink() and digest(file) == pin, f"manifest digest mismatch: {manifest}")
    expected = json.loads(file.read_text())
    observed = profile(root, (manifest,))
    for name in sorted(expected.keys() | observed.keys()):
        require(expected.get(name) == observed.get(name), f"unapproved or modified runtime input: {name}")


def write_manifest(root, name):
    text = json.dumps(profile(root, (name,)), indent=2, sort_keys=True) + "\n"
    file = root / name
    with file.open("x") as stream:
        stream.write(text)
    print(digest(file), name)


def clean_env(runtime):
    return {
        "PATH": str(runtime / "node/bin"),
        "HOME": str(runtime / "empty-home"),
        "LC_ALL": "C",
        "TZ": "UTC",
        "OPENSSL_CONF": "/dev/null",
        "OPENSSL_MODULES": str(runtime / "empty-home"),
        "NPM_CONFIG_USERCONFIG": str(runtime / "empty-home/npm-user"),
        "NPM_CONFIG_GLOBALCONFIG": str(runtime / "empty-home/npm-global"),
    }


def linked_libraries(paths):
    links = {}
    for name in paths:
        result = subprocess.run(["/usr/bin/ldd", str(name)], env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"},
                                capture_output=True, text=True, check=False)
        if result.returncode and "not a dynamic executable" in result.stderr:
            continue
        require(result.returncode == 0 and "not found" not in result.stdout, f"unresolved native ABI: {name.name}")
        for line in result.stdout.splitlines():
            match = re.match(r"\s*(?:\S+ => )?(/\S+)\s+\(", line)
            if match:
                path = Path(match.group(1))
                links[str(path)] = digest(path)
    return dict(sorted(links.items()))


def native_paths(runtime):
    return [runtime / name for name in ("node/bin/node", "bin/anvil", "bin/openssl", "bin/parlia", "bin/bsc-vm",
                                         "dex/node_modules/@foundry-rs/anvil-linux-amd64/bin/anvil")]


def host_check(bundle, runtime):
    expected = json.loads((bundle / "HOST-ABI.json").read_text())
    require(os.uname().machine == "x86_64" and sys.platform == "linux", "Linux x86-64 required")
    require(linked_libraries(native_paths(runtime)) == expected, "host library set or SHA-256 mismatch")


def restore(bundle, runtime, record_host):
    runtime.mkdir(mode=0o700)
    env = clean_env(runtime)
    (runtime / "empty-home").mkdir()
    (runtime / "node").mkdir()
    with tarfile.open(bundle / "upstream/node-v22.24.0-linux-x64.tar.xz") as archive:
        archive.extractall(runtime / "node", filter="data")
    inner = runtime / "node/node-v22.24.0-linux-x64"
    for path in inner.iterdir():
        path.rename(runtime / "node" / path.name)
    inner.rmdir()
    shutil.copytree(bundle / "bin", runtime / "bin")
    shutil.copytree(bundle / "dex", runtime / "dex")
    cache = runtime.parent / (runtime.name + "-cache")
    shutil.copytree(bundle / "npm-cache", cache)
    tool = json.loads((bundle / "evidence/055-b-toolchain.json").read_text())
    require(digest(runtime / "node/bin/node") == tool["artifacts"]["nodeBinary"]["sha256"], "node executable mismatch")
    command = [str(runtime / "node/bin/node"), str(runtime / "node/lib/node_modules/npm/bin/npm-cli.js"),
               "ci", "--prefix", str(runtime / "dex"), "--cache", str(cache), "--offline",
               "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"]
    if not record_host:
        # Authenticate the entire host library set before running the candidate Node.
        expected = json.loads((bundle / "HOST-ABI.json").read_text())
        require(all(digest(Path(path)) == sha for path, sha in expected.items()), "host library SHA-256 mismatch")
        require(all(expected.get(path) == sha for path, sha in linked_libraries(native_paths(runtime)[:-1]).items()),
                "unapproved native host dependency")
    subprocess.run(command, cwd=runtime, env=env, check=True)
    shutil.rmtree(cache)
    if record_host:
        with (bundle / "HOST-ABI.json").open("x") as stream:
            json.dump(linked_libraries(native_paths(runtime)), stream, indent=2, sort_keys=True)
            stream.write("\n")
    else:
        host_check(bundle, runtime)
    shale = runtime / "dex/node_modules/solc/soljson.js"
    require(digest(shale) == tool["artifacts"]["soljson"]["sha256"], "compiler byte mismatch")
    write_manifest(runtime, "RUNTIME.json")


def main():
    os.umask(0o022)
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("seal-inputs", "record-reference", "restore", "audit"))
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--input-pin")
    parser.add_argument("--runtime", type=Path)
    parser.add_argument("--runtime-pin")
    args = parser.parse_args()
    bundle = args.bundle.resolve()
    if args.action == "seal-inputs":
        write_manifest(bundle, "INPUTS.json")
    elif args.action == "record-reference":
        restore(bundle, args.runtime.resolve(), record_host=True)
    else:
        require(args.input_pin, "a trusted input manifest digest is required")
        verify_tree(bundle, "INPUTS.json", args.input_pin)
        runtime = args.runtime.resolve()
        if args.action == "restore":
            restore(bundle, runtime, record_host=False)
        else:
            require(args.runtime_pin, "a trusted runtime manifest digest is required")
            verify_tree(runtime, "RUNTIME.json", args.runtime_pin)
            host_check(bundle, runtime)
            for program, arguments, expected in (
                ("openssl", ("version",), "OpenSSL 3.5.10"),
                ("anvil", ("--version",), "1.9.0"),
                ("parlia", ("-test.list", "^TestLQC"), "TestLQC"),
            ):
                output = subprocess.check_output([str(runtime / "bin" / program), *arguments],
                                                 cwd=runtime, env=clean_env(runtime), text=True, timeout=20)
                require(expected in output, f"unexpected tool version or entry point: {program}")
                print(f"PASS verified {program} entry point", file=sys.stderr)
            subprocess.run([str(runtime / "node/bin/node"), str(bundle / "audit.mjs"), str(bundle), str(runtime)],
                           cwd=runtime, env=clean_env(runtime), check=True)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError) as exc:
        sys.exit(f"RELEASE_HOLD: {exc}")
