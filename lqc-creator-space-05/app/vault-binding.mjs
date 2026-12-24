// SPDX-License-Identifier: MIT
import { londonDay } from "../../lqc-creator-space-03/app/daily-accounting.mjs";

export function createVaultBinding({ rpc, abi, hash, address, chainId, expectedRuntimeHash, expectedRoles }) {
  address = address.toLowerCase();
  const encode = (name, args) => abi.encodeFunctionData(name,args);
  async function call(name, args, block) {
    const raw = await rpc("eth_call", [{ to:address, data:encode(name,args) },
      { blockHash:block.hash, requireCanonical:true }]);
    return abi.decodeFunctionResult(name,raw);
  }
  async function verify(block) {
    if (BigInt(await rpc("eth_chainId")) !== BigInt(chainId)) throw new Error("Wrong Vault chain");
    const code = await rpc("eth_getCode", [address,{ blockHash:block.hash, requireCanonical:true }]);
    if (hash(code).toLowerCase() !== expectedRuntimeHash.toLowerCase()) throw new Error("Wrong Vault runtime");
    const roles = {};
    for (const name of ["treasury","approver","activationAuthority","payoutExecutor","payoutGate"]) {
      roles[name] = (await call(name,[],block))[0].toLowerCase();
      if (expectedRoles[name] && roles[name] !== expectedRoles[name].toLowerCase()) {
        throw new Error(`Wrong Vault role: ${name}`);
      }
    }
    return { ...roles, enabled:(await call("paymentsEnabled",[],block))[0] };
  }
  async function rewardId({ source, campaign, asset, recipient, amount }, block, abiCoder) {
    const id = hash(abiCoder.encode(
      ["uint256","address","bytes32","bytes32","uint8","address","address","uint256"],
      [chainId,address,source,campaign,2,asset,recipient,amount],
    ));
    const [actualSource, actualCampaign, category, actualAsset, actualRecipient, actualAmount, paid] =
      await call("rewards",[id],block);
    const used = (await call("usedSource",[source],block))[0];
    if (!used && actualAmount === 0n) return { id, state:"unconfirmed" };
    if (!used || actualSource !== source || actualCampaign !== campaign || BigInt(category) !== 2n ||
        actualAsset.toLowerCase() !== asset.toLowerCase() || actualRecipient.toLowerCase() !== recipient.toLowerCase() ||
        actualAmount !== amount) throw new Error("Vault grant conflicts with the allocation");
    return { id, state:paid ? "paid" : "confirmed" };
  }
  return { verify, rewardId };
}

/** Independent transactions; do not award an executor broader permissions or permit batching via delegation. */
export function splitPayoutWork(items, size = 25) {
  if (!Number.isInteger(size) || size < 1 || size > 260) throw new Error("Invalid work group size");
  const ids = new Set();
  const groups = [];
  for (const item of items) {
    if (!item.id || ids.has(item.id)) throw new Error("Duplicate allocation");
    ids.add(item.id);
    if (groups.length === 0 || groups.at(-1).length === size) groups.push([]);
    groups.at(-1).push(item);
  }
  return groups;
}

export function verifyExitClearance({ state, space, wallet, round, throughDay, legacyCleared, evidenceComplete }) {
  if (!legacyCleared || !evidenceComplete || !state.cursor.get(space) ||
      state.cursor.get(space) <= throughDay) return false;
  const recipient = wallet.toLowerCase();
  for (const [key, books] of state.accounting.days) {
    if (!key.startsWith(`${space}:`)) continue;
    for (const book of books) {
      if (book.recipients.some((entry) => entry.wallet.toLowerCase() === recipient &&
          entry.round === round && !state.payments.has(entry.id))) return false;
    }
  }
  return true;
}

/** Fee-free preparation only. The attestor must independently verify both evidence sources. */
export function prepareExitAttestation({ state, space, wallet, round, cutoff, legacyEvidence,
    dayCoverageEvidence, registry, abi, hashText }) {
  if (!/^0x(?!0{64}$)[a-f0-9]{64}$/i.test(legacyEvidence) ||
      !/^0x(?!0{64}$)[a-f0-9]{64}$/i.test(dayCoverageEvidence)) {
    throw new Error("Exit evidence is incomplete");
  }
  const throughDay = londonDay(cutoff - 1);
  if (!verifyExitClearance({ state, space, wallet, round, throughDay, legacyCleared:true,
    evidenceComplete:true })) throw new Error("Exit liabilities remain open");
  const receipts = [];
  for (const [key, books] of state.accounting.days) {
    if (!key.startsWith(`${space}:`)) continue;
    for (const book of books) {
      for (const entry of book.recipients) {
        if (entry.wallet.toLowerCase() === wallet.toLowerCase() && entry.round === round) {
          receipts.push([entry.id,state.payments.get(entry.id)]);
        }
      }
    }
  }
  receipts.sort(([a],[b]) => a.localeCompare(b));
  const proof = { registry:registry.toLowerCase(), space, wallet:wallet.toLowerCase(),
    round:String(round), cutoff, legacyEvidence, dayCoverageEvidence, receipts };
  const evidence = hashText(JSON.stringify(proof));
  return { to:registry,value:"0",data:abi.encodeFunctionData("attestExit",[wallet,round,evidence]),proof };
}
