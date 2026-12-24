import { ethers } from "../../dex/node_modules/ethers/lib.esm/index.js";

export const payoutTypes = { Payout: [
  { name: "id", type: "bytes32" }, { name: "asset", type: "address" }, { name: "recipient", type: "address" },
  { name: "amount", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint64" },
] };

export function payoutPlan(chainId, vault, grant, deadline) {
  const request = { id: grant.id, asset: grant.asset, recipient: grant.recipient,
    amount: grant.amount, nonce: grant.nonce, deadline };
  const domain = { name: "LQC Creator Reward Vault", version: "2", chainId, verifyingContract: vault };
  const digest = ethers.TypedDataEncoder.hash(domain, payoutTypes, request);

  return { request, domain, types: payoutTypes, digest, approvalCalldata: payoutAbi.encodeFunctionData("approvePayout", [request]) };
}

const tuple = "tuple(bytes32 id,address asset,address recipient,uint256 amount,uint256 nonce,uint64 deadline)";
const payoutAbi = new ethers.Interface([
  `function approvePayout(${tuple})`, `function executeApprovedPayout(${tuple},bytes)`,
]);
export function executionCalldata(request, signature) {
  if (typeof signature !== "string" || !/^0x(?:[a-f0-9]{2}){1,4096}$/i.test(signature)) throw Error("Invalid wallet signature");
  return payoutAbi.encodeFunctionData("executeApprovedPayout", [request, signature]);
}
