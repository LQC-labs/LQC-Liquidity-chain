import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {join} from "node:path";
import {createRequire} from "node:module";

const [bundle, runtime, overlay, observed] = process.argv.slice(2);
assert.equal(process.versions.node, "22.24.0");
assert.equal(process.versions.openssl, "3.5.10");
const require = createRequire(join(runtime, "dex/package.json"));
for (const [parent, name, version] of [
  ["ethers", "ws", "8.23.0"], ["solc", "follow-redirects", "1.16.2"], ["mocha", "serialize-javascript", "7.1.2"]
]) {
  assert.equal(createRequire(require.resolve(parent))(name + "/package.json").version, version);
}
assert.equal(require("solc").version(), "0.8.30+commit.73712a01.Emscripten.clang");

const ethersUrl = pathToFileURL(join(runtime, "dex/node_modules/ethers/lib.esm/index.js")).href;
const {ethers} = await import(ethersUrl);
const text = (path) => readFile(path, "utf8");
const read = async (path) => JSON.parse(await text(path));
const source = await text(join(bundle, "lqc-flow-production-readiness-048-e/historical-state.mjs"));
const start = source.indexOf("const requireEvidence =");
const end = source.indexOf("function scalar(");
assert.ok(start >= 0 && end > start);
const decoder = `import {decodeRlp, encodeRlp, dataLength, keccak256, isHexString} from "${ethersUrl}";\n`
  + source.slice(start, end) + "\nexport {includedValue, decode};";
const {includedValue, decode} = await import("data:text/javascript;base64," + Buffer.from(decoder).toString("base64"));

const fixture = await read(join(overlay, "lqc-flow-production-readiness-055-d/fixture/evm.json"));
const focus = await read(join(overlay, "lqc-flow-production-readiness-055-d/FOCUSED-RESULT.json"));
assert.deepEqual(focus.baseline, focus.candidate);
const root = focus.candidate.evm.checkpoint;
const proof = (await read(observed)).proof;
const key = ethers.keccak256(fixture.contract);
const account = decode(includedValue(root, key, proof.Account));
assert.equal(account.length, 4);
const codeHash = ethers.keccak256(fixture.code);
assert.equal(account[3], codeHash);
assert.equal(account[3], proof.CodeHash);
assert.equal(account[2], proof.StorageRoot);
const zero = ethers.ZeroHash;
const scalar = decode(includedValue(account[2], ethers.keccak256(zero), proof.Slots[zero]));
assert.equal(BigInt(scalar), BigInt(fixture.value));
assert.equal(BigInt(scalar), BigInt(focus.candidate.evm.retainedValue));

const catalog = await read(join(bundle, "lqc-flow-production-readiness-054-s/RELEASE-MANIFEST.json"));
const archive = await read(join(overlay, "evidence/055-c-result.json"));
const match = (item) => catalog.bindings.find((row) => row.path.startsWith("lqc-flow-production-readiness-" + item.fixture + "/")
  && row.chainFixture === item.chain && row.contract === item.name && row.address === item.address
  && row.runtimeHash === item.runtimeHash && row.runtimeBytes === item.runtimeBytes);
const archived = {
  qshield: archive.qshield.map((item) => (assert.ok(match(item), item.name), item)),
  finality: archive.finality.map((item) => (assert.ok(match(item), item.name), item)),
  finance: archive.finance.map((item) => (assert.ok(match(item), item.name), item))
};
assert.deepEqual([archived.qshield.length, archived.finality.length, archived.finance.length], [2, 2, 3]);
assert.equal(catalog.productionReadiness, "HOLD");
assert.equal(catalog.operationalFinality, "FINALITY_HOLD");
const held = await read(join(bundle, "lqc-flow-production-readiness-054-r/HELD-EVIDENCE.json"));
assert.equal(held.records.length, 10);
assert.equal(new Set(held.records.map((row) => row.intent)).size, 10);
assert.equal(held.anchor.height, 519);
assert.equal(held.released, 0);
assert.ok(held.records.every((row) => row.status === "FINALITY_HOLD" && !row.terminal.finalized));
for (const [field, expected] of [["source", 25n], ["destination", 130n]]) {
  assert.equal(held.records.reduce((sum, row) => sum + BigInt(row.retained[field]), 0n), expected * 10n ** 18n);
}
console.log(JSON.stringify({
  scope: "new local state proof; archived consensus, QShield and settlement compatibility",
  liveFixture: {root, contract: fixture.contract, codeHash, storageRoot: account[2], slot: zero, value: String(BigInt(scalar)),
    accountNodes: proof.Account.length, storageNodes: proof.Slots[zero].length},
  archived, holds: {count: 10, source: 25, destination: 130, released: 0}
}, null, 2));
