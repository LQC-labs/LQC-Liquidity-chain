// SPDX-License-Identifier: MIT

const londonCalendar = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit",
});
const weights = [50n, 20n, 15n, 15n];

export function londonDay(timestamp) {
  if (!Number.isSafeInteger(timestamp) || timestamp < 0) throw new Error("Invalid timestamp");
  const parts = Object.fromEntries(londonCalendar.formatToParts(timestamp * 1000).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

const address = (value) => {
  if (typeof value !== "string" || !/^0x[0-9a-f]{40}$/i.test(value) || /^0x0{40}$/i.test(value)) {
    throw new Error("Invalid address");
  }
  return value.toLowerCase();
};

const amount = (value) => {
  if (typeof value !== "bigint" || value < 0n) throw new Error("Invalid atomic amount");
  return value;
};

const memberKey = (wallet, round) => {
  if (typeof round !== "bigint" || round <= 0n) throw new Error("Invalid registration round");
  return `${address(wallet)}:${round}`;
};

export function emptyDailyLedger() {
  return { days: new Map(), evidence: new Set(), reserved: new Map() };
}

/**
 * Isolated allocation candidate. The evidence reader must return canonical facts,
 * verified beneficial-party IDs and provenance, rather than echo submission data.
 * Membership checks must use each event's historical position and SPACE-02 round.
 * Publish the returned ledger atomically with a compare-and-swap on its predecessor.
 * Reservations stay locked until a separately verified payment reconciliation.
 */
export async function closeSpaceDay({
  ledger, space, day, finalizedAt, references, readEvidence, membershipWasActive, readManager, readFunding,
}) {
  if (!Number.isInteger(space) || space < 1 || space > 10 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(day) || londonDay(Date.parse(day) / 1000) !== day ||
      day >= londonDay(finalizedAt)) throw new Error("Space day is not closed");
  const dayKey = `${space}:${day}`;
  if (ledger.days.has(dayKey)) throw new Error("Space day already allocated");

  const manager = address(await readManager({ space, day, finalizedAt }));
  const evidence = new Set(ledger.evidence);
  const reserved = new Map(ledger.reserved);
  const scores = new Map();
  const books = new Map();
  const pending = new Set();

  for (const reference of references) {
    const fact = await readEvidence(reference);
    if (!fact?.canonicalId || fact.space !== space || londonDay(fact.timestamp) !== day ||
        fact.timestamp >= finalizedAt) throw new Error("Unverified evidence or wrong day");
    if (evidence.has(fact.canonicalId)) throw new Error("Duplicate canonical evidence");
    if (fact.kind !== "revenue" && fact.kind !== "performance") throw new Error("Unknown evidence kind");
    if (fact.status === "pending") {
      if (pending.has(fact.canonicalId)) throw new Error("Duplicate pending evidence");
      pending.add(fact.canonicalId);
      continue;
    }
    if (fact.status !== "finalized" || pending.has(fact.canonicalId)) throw new Error("Unverified finality");
    if (fact.kind === "performance" || fact.activity === "trade" || fact.activity === "referral") {
      if (typeof fact.actor !== "string" || !fact.actor || typeof fact.counterparty !== "string" ||
          !fact.counterparty || fact.actor === fact.counterparty ||
          address(fact.actorWallet) === address(fact.counterpartyWallet)) throw new Error("Self dealing or missing party evidence");
    }
    evidence.add(fact.canonicalId);

    if (fact.kind === "revenue") {
      const asset = address(fact.asset);
      // Candidate formula. An attested batch supplies non-overlapping gross revenue and eligible costs.
      const net = amount(fact.gross) - amount(fact.eligibleCost);
      books.set(asset, (books.get(asset) ?? 0n) + net);
      continue;
    }

    const wallet = address(fact.wallet);
    const key = memberKey(wallet, fact.round);
    if (wallet === manager || !await membershipWasActive({ space, wallet, round: fact.round, fact })) {
      throw new Error("Performance outside active membership");
    }
    const metric = fact.metric;
    if (!Number.isInteger(metric) || metric < 0 || metric >= weights.length) throw new Error("Unknown metric");
    const score = scores.get(key) ?? { wallet, round: fact.round, metrics: [0n, 0n, 0n, 0n] };
    score.metrics[metric] += amount(fact.points);
    if (score.metrics[metric] > 10_000n) throw new Error("Metric normalization overflow");
    scores.set(key, score);
  }
  // A pending fact may change both the distributable revenue and the score denominator.
  if (pending.size) return { ledger, pending: [...pending], allocations: [] };

  const weighted = [...scores.values()].map(({ wallet, round, metrics }) => ({
    wallet, round, score: metrics.reduce((sum, points, i) => sum + points * weights[i], 0n),
  }));
  const totalScore = weighted.reduce((sum, entry) => sum + entry.score, 0n);
  const allocations = [];
  for (const [asset, signedNet] of books) {
    const net = signedNet > 0n ? signedNet : 0n;
    const allocatedElsewhere = reserved.get(asset) ?? 0n;
    if (net > 0n && allocatedElsewhere + net > amount(await readFunding({ asset, finalizedAt }))) {
      throw new Error("Insufficient verified asset funding");
    }
    const managerAmount = net * 15n / 100n;
    const creatorPool = net * 85n / 100n;
    const recipients = [];
    let allocated = 0n;
    if (totalScore > 0n) {
      for (const { wallet, round, score } of weighted) {
        const share = creatorPool * score / totalScore;
        if (share === 0n) continue;
        const id = `${dayKey}:${asset}:${memberKey(wallet, round)}`;
        recipients.push({ id, wallet, round, amount: share });
        allocated += share;
      }
    }
    allocations.push({
      asset, net, loss: signedNet < 0n ? -signedNet : 0n, manager,
      managerId: `${dayKey}:${asset}:manager`, managerAmount, recipients,
      heldNoScore: totalScore === 0n ? creatorPool : 0n,
      heldRemainder: net - managerAmount - (totalScore === 0n ? creatorPool : allocated),
    });
    reserved.set(asset, allocatedElsewhere + net);
  }
  const days = new Map(ledger.days);
  days.set(dayKey, allocations);
  return { ledger: { days, evidence, reserved }, pending: [], allocations };
}
