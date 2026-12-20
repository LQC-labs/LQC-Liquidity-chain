import assert from "node:assert/strict";
import {closeSync, fstatSync, openSync, readFileSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {ethers} from "../dex/node_modules/ethers/lib.esm/index.js";
import {evidenceCache} from "../lqc-flow-production-readiness-054-l/proofs.mjs";
import {openArchive} from "../lqc-flow-production-readiness-054-m/archive.mjs";
import {custodySha256, descriptorSha256, openCustodyRoot} from "../lqc-flow-production-readiness-054-i/fixture-paths.mjs";

const read = (file) => readFileSync(new URL(file, import.meta.url), "utf8");
const load = (file) => JSON.parse(read(file));
const stage = (id, file) => `../lqc-flow-production-readiness-054-${id}/${file}`;
const cache = evidenceCache();
const chain = 97;
const quantity = (hex) => hex === "0x" ? 0n : BigInt(hex);

function inclusion(lane, result) {
  const header = lane.records.find((row) => row.Height === result.height);
  assert.equal(header.Hash, result.block);
  assert.equal(ethers.keccak256(header.Header), result.block);
  const rows = lane.receipts.filter((row) => row.Height === result.height);
  const index = rows.findIndex((row) => row.Hash === result.hash);
  const proof = cache.evidence(chain, header.Header, rows, index);
  const receipt = ethers.decodeRlp(rows[index].Encoded);
  const tx = ethers.Transaction.from(rows[index].Raw);
  const gas = quantity(receipt[1]) - (index ? quantity(ethers.decodeRlp(rows[index - 1].Encoded)[1]) : 0n);
  assert.equal(tx.hash, result.hash);
  assert.equal(tx.chainId, BigInt(chain));
  assert.equal(receipt[0], "0x01");
  assert.ok(tx.gasLimit <= 16_777_216n && gas <= tx.gasLimit);
  const stateRoot = ethers.decodeRlp(header.Header)[3];
  return {tx, gas, stateRoot, logs: receipt[3], proofHash: ethers.keccak256(ethers.concat(proof.receiptNodes))};
}

function confirmed(lane, result) {
  let parent = lane.checkpoint.hash;
  for (const header of lane.records) {
    assert.equal(ethers.keccak256(header.Header), header.Hash);
    assert.equal(ethers.decodeRlp(header.Header)[0], parent);
    parent = header.Hash;
  }
  const tip = lane.records.at(-1);
  assert.equal(tip.Height, result.witnessTip);
  assert.ok(result.height <= tip.Finalized);
  assert.equal(lane.records.find((row) => row.Height === tip.Finalized).Hash, tip.FinalHash);
  const found = inclusion(lane, result);
  assert.equal(found.stateRoot, result.stateRoot);
  assert.equal(found.proofHash, result.receiptProof);
  assert.equal(found.gas, BigInt(result.gas));
  return {...found, archivedFinalizedHeight: tip.Finalized};
}

const local = load(stage("r", "RESULT.json"));
const continuation = load(stage("r", "CONTINUATION.json")).continuation;
const pending = load(stage("q", "RESULT.json")).protectedTransaction;
assert.equal(pending.status, "CONFIRMATION_PENDING");
for (const field of ["hash", "height", "block", "gas"]) assert.equal(continuation[field], pending[field]);
const qLane = load(stage("q", "PARLIA-EVIDENCE.json"))[chain];
assert.ok(qLane.records.at(-1).Finalized < continuation.height);
const qExtended = load(stage("r", "CONTINUATION-EVIDENCE.json"))[chain];
assert.deepEqual(qExtended.records.slice(0, qLane.records.length), qLane.records);
const q = confirmed(qExtended, continuation);
const r = confirmed(load(stage("r", "PARLIA-EVIDENCE.json"))[chain], local.finality);

const binding = local.bindings[chain];
const relay = ethers.getAddress(binding.relay.address);
const account = ethers.getAddress(binding.hybrid.address);
const token = ethers.getAddress(binding.token.address);
assert.equal(r.tx.to, relay);
const hybridEvent = new ethers.Interface(binding.hybrid.abi);
const tokenEvent = new ethers.Interface(["event Transfer(address indexed from,address indexed to,uint256 value)"]);
function event(logs, emitter, abi, name) {
  const signature = abi.getEvent(name).topicHash;
  const matches = logs.filter(([address, topics]) => ethers.getAddress(address) === emitter && topics[0] === signature);
  assert.equal(matches.length, 1, name);
  return abi.decodeEventLog(name, matches[0][2], matches[0][1]);
}
const execution = event(r.logs, account, hybridEvent, "Executed");
const transfer = event(r.logs, token, tokenEvent, "Transfer");
const {protectedBefore, protectedAfter, recipientBefore, recipientAfter} = local.accounting.localToken;
assert.equal(execution[1], 0n);
assert.equal(execution[2], relay);
assert.equal(execution[3], transfer.to);
assert.equal(execution[4], transfer.value);
assert.equal(transfer.from, account);
assert.equal(transfer.value, BigInt(protectedBefore - protectedAfter));
assert.equal(transfer.value, BigInt(recipientAfter - recipientBefore));

const held = load(stage("r", "HELD-EVIDENCE.json"));
const inventory = openArchive();
const original = load(stage("l", "EVIDENCE-24.json"))[chain];
const byIntent = new Map(Array.from({length: 24}, (_, index) => [inventory.workload(index).intent, index]));
assert.deepEqual(inventory.point(chain), held.anchor);
assert.equal(held.records.length, 10);
assert.equal(new Set(held.records.map((row) => row.intent)).size, 10);
assert.equal(held.released, 0);
const heights = {};
for (const row of held.records) {
  const index = byIntent.get(row.intent);
  assert.ok(Number.isInteger(index));
  const workload = inventory.workload(index);
  const risk = inventory.riskEvidence(index);
  assert.equal(BigInt(row.retained.destination), BigInt(risk.amount));
  const {terminal} = row;
  assert.equal(workload.steps.reconcile.hash, terminal.tx);
  assert.equal(terminal.chain, chain);
  assert.equal(terminal.finalized, false);
  const observed = inclusion(original, {...terminal, hash: terminal.tx});
  assert.equal(observed.stateRoot, terminal.stateRoot);
  assert.ok(terminal.height > held.anchor.height);
  assert.throws(() => inventory.terminal(index), /FINALITY_HOLD/);
  heights[terminal.height] = (heights[terminal.height] ?? 0) + 1;
}
for (const key of ["source", "destination"]) {
  const units = held.records.reduce((sum, row) => sum + BigInt(row.retained[key]), 0n);
  assert.equal(units, BigInt(held[key]));
  assert.equal(held[key], local.retained[key]);
}

const root = process.env.LQC054S_INPUT_ROOT;
const custodyRoot = openCustodyRoot(root);
let custody;
try {
  const native = process.env.LQC054S_NATIVE_DIR ?? root;
  const paths = {
    openssl: process.env.LQC054S_OPENSSL ?? join(root, "openssl"),
    chromium: process.env.LQC054S_CHROMIUM ?? join(root, "chromium"),
    anvil: process.env.LQC054S_ANVIL ?? join(root, "anvil"),
    "parlia-test": join(native, "parlia"),
    "bsc-vm": join(native, "bsc-vm"),
    "bsc-source-archive": process.env.LQC054S_BSC_ARCHIVE ?? join(root, "bsc-v1.8.1.tar.gz")
  };
  const archiveHash = /^Archive SHA-256 ([a-f0-9]{64})$/m.exec(read(stage("a", "SOURCE-PROVENANCE.txt")));
  assert.ok(archiveHash);
  const pins = [...load("./TOOLCHAIN.json"), {name: "bsc-source-archive", sha256: archiveHash[1]}];

  // The kernel descriptor for the running image cannot be redirected by
  // replacing the executable's former filesystem path.
  const runningNode = openSync("/proc/self/exe", "r");
  let nodeHash;
  try {
    const image = fstatSync(runningNode);
    assert.ok(image.isFile() && (image.mode & 0o022) === 0, "Invalid running Node image");
    nodeHash = descriptorSha256(runningNode);
  } finally {
    closeSync(runningNode);
  }

  custody = pins.map(({name, sha256}) => {
    assert.equal(name === "node" ? nodeHash : custodySha256(custodyRoot, paths[name]), sha256, name);
    return {name, sha256};
  });
} finally {
  custodyRoot.close();
}
const report = {
  scope: "offline archive and local file custody; no live consensus rerun or rebuild",
  q: {hash: continuation.hash, height: continuation.height, finalizedHeight: q.archivedFinalizedHeight, gas: String(q.gas)},
  r: {hash: local.finality.hash, height: local.finality.height, finalizedHeight: r.archivedFinalizedHeight,
    gas: String(r.gas), relay, account, token, recipient: transfer.to, transferred: String(transfer.value)},
  held: {count: held.records.length, finalizedThrough: held.anchor.height, heights,
    sourceBaseUnits: held.source, destinationBaseUnits: held.destination, released: held.released, status: "FINALITY_HOLD"},
  custody
};
const output = JSON.stringify(report, null, 2) + "\n";
const artifact = "./AUDIT-EVIDENCE.json";
if (process.argv.includes("--check")) assert.equal(read(artifact), output);
else writeFileSync(new URL(artifact, import.meta.url), output, {flag: "wx", mode: 0o600});
console.log("PASS archived trie inclusion and gas for Q/R, R protected event and token accounting, ten held Intent records, seven custody hashes");
