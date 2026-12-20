import { createHash } from "node:crypto";
import {
  chmodSync, closeSync, constants, copyFileSync, fstatSync, lstatSync,
  mkdtempSync, openSync, readSync, rmSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from "node:path";

// The sealed Parlia tools are Linux/x86-64. Linux O_PATH opens metadata only,
// so a FIFO or device is rejected by fstat before opening its contents.
const O_PATH = 0o10000000;
const directoryFlags = O_PATH | constants.O_DIRECTORY | constants.O_NOFOLLOW;
const fdPath = (fd) => `/proc/self/fd/${fd}`;
const mode = (stat) => stat.mode & 0o7777;
const stages = {
  i: /^lqc-054i\.[A-Za-z0-9]{6}$/,
  r: /^lqc-054i\.054r\.[A-Za-z0-9]{6}$/,
};

function requirePath(condition, message) {
  if (!condition) throw new Error(message);
}

function absolute(path) {
  requirePath(typeof path === "string" && isAbsolute(path) && normalize(path) === path &&
    !path.includes("\0") && !path.split(sep).includes(".."), "CANONICAL_ABSOLUTE_PATH_REQUIRED");
  return path;
}

function checkOwner(stat, privateDirectory) {
  requirePath(stat.uid === process.geteuid(), "PATH_OWNER_MISMATCH");
  requirePath(privateDirectory ? mode(stat) === 0o700 : (mode(stat) & 0o022) === 0,
    "PATH_PERMISSIONS_UNSAFE");
}

// Walk through pinned parent descriptors and never follow a pathname symlink.
function openDirectory(path) {
  requirePath(process.platform === "linux" && process.arch === "x64", "LINUX_X64_REQUIRED");
  let fd = openSync("/", directoryFlags);
  try {
    for (const part of absolute(path).split(sep).filter(Boolean)) {
      const next = openSync(join(fdPath(fd), part), directoryFlags);
      closeSync(fd);
      fd = next;
    }
    return fd;
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

export function openCustodyRoot(root) {
  absolute(root);
  requirePath(root !== "/" && root !== "/tmp", "DEDICATED_INPUT_ROOT_REQUIRED");
  const fd = openDirectory(root);
  try {
    checkOwner(fstatSync(fd), false);
    return { root, fd, close: () => closeSync(fd) };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

// Ownership and type are checked on the object opened by the descriptor walk.
// The data open follows only the kernel's descriptor link, not the input path.
export function openCustodyFile(custody, path) {
  absolute(path);
  const inside = relative(custody.root, path);
  requirePath(inside && !isAbsolute(inside) && inside !== ".." && !inside.startsWith(`..${sep}`),
    "INPUT_OUTSIDE_APPROVED_ROOT");
  const parts = inside.split(sep);
  const leaf = parts.pop();
  const levels = [];
  let parent = custody.fd;
  try {
    for (const part of parts) {
      const directory = openSync(join(fdPath(parent), part), directoryFlags);
      levels.push(directory);
      checkOwner(fstatSync(directory), false);
      parent = directory;
    }
    const metadata = openSync(join(fdPath(parent), leaf), O_PATH | constants.O_NOFOLLOW);
    try {
      const original = fstatSync(metadata);
      requirePath(original.isFile(), "REGULAR_INPUT_FILE_REQUIRED");
      checkOwner(original, false);
      const input = openSync(fdPath(metadata), constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        const opened = fstatSync(input);
        requirePath(opened.dev === original.dev && opened.ino === original.ino, "INPUT_DESCRIPTOR_MISMATCH");
        return input;
      } catch (error) {
        closeSync(input);
        throw error;
      }
    } finally {
      closeSync(metadata);
    }
  } finally {
    for (const fd of levels.reverse()) closeSync(fd);
  }
}

export function descriptorSha256(fd) {
  const hash = createHash("sha256");
  const chunk = Buffer.allocUnsafe(256 * 1024);
  for (let offset = 0; ; ) {
    const count = readSync(fd, chunk, 0, chunk.length, offset);
    if (count === 0) return hash.digest("hex");
    hash.update(chunk.subarray(0, count));
    offset += count;
  }
}

export function custodySha256(custody, path) {
  const fd = openCustodyFile(custody, path);
  try {
    return descriptorSha256(fd);
  } finally {
    closeSync(fd);
  }
}

function evidenceEntry(directory, name) {
  requirePath(/^[A-Z][A-Z0-9-]*\.json$/.test(name), "EVIDENCE_NAME_INVALID");
  return join(directory, name);
}

export function openEvidenceDirectory(path, names) {
  const directory = openCustodyRoot(path);
  try {
    for (const name of names) {
      try {
        lstatSync(evidenceEntry(fdPath(directory.fd), name));
        throw new Error("EVIDENCE_ALREADY_EXISTS");
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    return {
      pathFor(name) {
        requirePath(names.includes(name), "EVIDENCE_NAME_NOT_APPROVED");
        return evidenceEntry(fdPath(directory.fd), name);
      },
      close: directory.close,
    };
  } catch (error) {
    directory.close();
    throw error;
  }
}

// The existing launchers supply a private native-tool directory under /tmp.
// Stage a new run below it so all keys, sockets, databases and scratch files
// start in an empty, UID-owned directory. The launcher may remove its parent.
export function writeFixtureEvidence(path, bytes) {
  writeFileSync(path, bytes, { flag: "wx", mode: 0o600 });
}

export function createFixtureWorkspace(stage, prepared, nativeRoot = prepared, pins) {
  absolute(prepared);
  requirePath(Object.hasOwn(stages, stage) && dirname(prepared) === "/tmp" &&
    stages[stage].test(basename(prepared)), "FIXTURE_WORKSPACE_NOT_APPROVED");
  const parent = openCustodyRoot(prepared);
  let entry;
  try {
    checkOwner(fstatSync(parent.fd), true);
    entry = mkdtempSync(join(fdPath(parent.fd), "run-"));
    const path = join(prepared, basename(entry));
    const workFd = openSync(entry, directoryFlags);
    try {
      checkOwner(fstatSync(workFd), true);
      const tools = openCustodyRoot(nativeRoot);
      try {
        for (const name of ["bsc-vm", "parlia"]) {
          const input = openCustodyFile(tools, join(nativeRoot, name));
          try {
            requirePath((mode(fstatSync(input)) & 0o100) !== 0, "NATIVE_TOOL_NOT_EXECUTABLE");
            const staged = join(fdPath(workFd), name);
            copyFileSync(fdPath(input), staged, constants.COPYFILE_EXCL);
            chmodSync(staged, 0o700);
            if (pins) {
              const copied = openSync(staged, constants.O_RDONLY | constants.O_NOFOLLOW);
              try {
                requirePath(descriptorSha256(copied) === pins[name], "NATIVE_TOOL_PIN_MISMATCH");
              } finally {
                closeSync(copied);
              }
            }
          } finally {
            closeSync(input);
          }
        }
      } finally {
        tools.close();
      }
      const identity = fstatSync(workFd);
      const visible = lstatSync(path);
      requirePath(visible.dev === identity.dev && visible.ino === identity.ino, "WORKSPACE_PATH_CHANGED");
      return {
        path,
        close() {
          try {
            const current = lstatSync(entry, { throwIfNoEntry: false });
            if (current?.dev === identity.dev && current.ino === identity.ino) {
              rmSync(entry, { recursive: true });
            }
          } finally {
            parent.close();
          }
        },
      };
    } finally {
      closeSync(workFd);
    }
  } catch (error) {
    try {
      if (entry) rmSync(entry, { recursive: true, force: true });
    } finally {
      parent.close();
    }
    throw error;
  }
}
