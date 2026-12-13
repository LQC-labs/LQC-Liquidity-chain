export function rewardBreakdown(grants) {
  const buckets = new Map();
  for (const grant of grants) {
    if (!grant.asset) continue;
    const key = `${grant.chainId}:${grant.asset.toLowerCase()}:${grant.category}`;
    const row = buckets.get(key) ?? { chainId: grant.chainId, asset: grant.asset, category: grant.category,
      confirmed: 0n, claimable: 0n, paid: 0n, scheduled: 0n, evidencePending: 0n };
    row.confirmed += grant.amount;
    row.claimable += grant.claimable;
    row.paid += grant.paidAmount ?? 0n;
    row.scheduled += grant.pending ?? 0n;
    row.evidencePending += grant.evidencePending ?? 0n;
    buckets.set(key, row);
  }
  return [...buckets.values()];
}

export function rewardHistory(grants) {
  return grants.map((grant) => ({
    rewardId: grant.id, asset: grant.asset, chainId: grant.chainId, amount: grant.amount,
    status: grant.status, scheduled: grant.pending ?? 0n, transactionHash: grant.proof?.transactionHash,
    evidenceId: grant.proof?.id, blockHash: grant.proof?.blockHash, logIndex: grant.proof?.logIndex,
  }));
}
