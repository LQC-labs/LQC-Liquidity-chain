"""Review the two non-consensus build transformations using existing 055-D ELF evidence."""
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

prior_c, prior_d, work = map(Path, sys.argv[1:])
baseline = json.loads((prior_d / "BUILD-RESULT.json").read_text())

def elf(path):
    listing = subprocess.check_output(["/usr/bin/readelf", "-SW", path], text=True)
    rows = re.findall(r"^\s*\[\s*\d+\]\s+(\S+)\s+\S+\s+([\da-f]+)\s+([\da-f]+)\s+([\da-f]+)", listing, re.M)
    with path.open("rb") as stream:
        sections = {}
        for name, address, offset, length in rows:
            stream.seek(int(offset, 16))
            sections[name] = (int(address, 16), hashlib.sha256(stream.read(int(length, 16))).hexdigest())
    return sections

def dynamic(path):
    output = subprocess.check_output(["/usr/bin/readelf", "-dW", path], text=True)
    return dict(re.findall(r"^\s*0x[\da-f]+\s+\(([^)]+)\)\s+(.+)$", output, re.M))

mapped = {"GNU_HASH": ".gnu.hash", "STRTAB": ".dynstr", "SYMTAB": ".dynsym", "JMPREL": ".rela.plt",
          "RELA": ".rela.dyn", "VERNEED": ".gnu.version_r", "VERSYM": ".gnu.version"}
results = []
for row in baseline["binaries"]:
    name = row["name"]
    first = work / "alpha/bin" / name
    normalized = work / "final-a/prelink" / name
    final = prior_d / "candidate/bin" / name
    paths = [first, normalized, final]
    hashes = [hashlib.sha256(path.read_bytes()).hexdigest() for path in paths]
    assert hashes == [row["trimpathOnly"][0], row["normalizedPathsBeforePinnedBuildId"][0], row["laneA"]]
    before, mid, after = map(elf, paths)
    assert all(before[part] == mid[part] == after[part] for part in (".text", ".rodata", ".plt"))
    d1, d2 = dynamic(normalized), dynamic(final)
    assert d1.keys() == d2.keys()
    changed = {tag for tag, value in d1.items() if d2[tag] != value}
    assert changed == mapped.keys()
    for tag in changed:
        section = mapped[tag]
        assert int(d1[tag], 16) == mid[section][0]
        assert int(d2[tag], 16) == after[section][0]
        assert mid[section][1] == after[section][1]
    results.append({
      "name": name, "inputs": hashes, "executableTextSha256": after[".text"][1],
      "unchanged": [".text", ".rodata", ".plt"],
      "changedAfterBuildId": sorted(section for section in mid.keys() | after.keys()
                                     if mid[section][1] != after[section][1]),
      "validatedDynamicAddressTags": sorted(changed),
      "normalizationSectionChanges": sorted(section for section in before.keys() | mid.keys()
                                            if before[section][1] != mid[section][1]),
      "priorReleaseTextMatchesCandidate": row["pinnedText"] == row["candidateText"]
    })
source = (prior_d / "BUILD-SOURCES.sha256").read_text()
assert len(source.splitlines()) == 7
print(json.dumps({"scope": "retained build intermediates, no native rebuild",
                  "buildSourceManifestSha256": hashlib.sha256(source.encode()).hexdigest(),
                  "binaries": results}, indent=2))
