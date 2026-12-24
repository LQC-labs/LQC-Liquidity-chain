// SPDX-License-Identifier: MIT
import { closeSpaceDay, londonDay } from "../../lqc-creator-space-03/app/daily-accounting.mjs";

export const followingDay = (day) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0,10);

export function nextLondonMidnight(now) {
  const day = londonDay(now);
  let lo = now + 1;
  let hi = now + 26 * 3600;
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (londonDay(mid) === day) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export async function settleDue({ store, source, firstDay, maxDaysPerSpace = 7 }) {
  if (!/^\d{4}-\d\d-\d\d$/.test(firstDay) ||
      londonDay(Date.parse(firstDay) / 1000) !== firstDay) throw new Error("Invalid first settlement day");
  const snapshot = await source.snapshot();
  const closedBefore = londonDay(snapshot.timestamp);
  const results = [];
  for (let space = 1; space <= 10; space++) {
    for (let count = 0; count < maxDaysPerSpace; count++) {
      const { revision, state } = store.load();
      const day = state.cursor.get(space) ?? firstDay;
      if (day >= closedBefore) break;
      try {
        const scoped = await source.day({ space, day, snapshot });
        if (scoped.status !== "complete") {
          results.push({ space, day, status: "pending-evidence" });
          break;
        }
        const result = await closeSpaceDay({
          ...scoped, ledger: state.accounting, space, day, finalizedAt: snapshot.timestamp,
        });
        if (result.pending.length) {
          results.push({ space, day, status: "pending-evidence" });
          break;
        }
        // Vault campaign availability is checked independently of the shared token balance.
        for (const book of result.allocations) {
          let prior = 0n;
          for (const [key, entries] of state.accounting.days) {
            if (!key.startsWith(`${space}:`)) continue;
            const previous = entries.find(({ asset }) => asset === book.asset);
            if (!previous) continue;
            const managerPaid = state.payments.has(previous.managerId) ? previous.managerAmount : 0n;
            const creatorPaid = previous.recipients.reduce((sum, entry) =>
              sum + (state.payments.has(entry.id) ? entry.amount : 0n), 0n);
            prior += previous.net - managerPaid - creatorPaid;
          }
          if (book.net && prior + book.net > await scoped.campaignAvailable(book.asset)) {
            throw new Error("Insufficient campaign funding");
          }
        }
        await source.assertSnapshot(snapshot);
        state.accounting = result.ledger;
        state.cursor.set(space, followingDay(day));
        if (!store.commit(revision, state)) {
          results.push({ space, day, status: "concurrent-update" });
          break;
        }
        results.push({ space, day, status: "allocated" });
      } catch (error) {
        results.push({ space, day, status: "blocked", error: error.message });
        break;
      }
    }
  }
  return { results, finalityBehind: closedBefore < londonDay(Math.floor(Date.now() / 1000)) };
}

export function startSettlementScheduler({ onResult, onError, retrySeconds = 60, ...options }) {
  if (typeof onResult !== "function" || typeof onError !== "function" ||
      !Number.isSafeInteger(retrySeconds) || retrySeconds < 1 || retrySeconds > 3600) {
    throw new Error("Invalid scheduler options");
  }
  let stopped = false;
  let timer;
  const tick = async () => {
    let retry = true;
    try {
      const result = await settleDue(options);
      onResult(result.results);
      // Check again after a processed day to finish bounded catch-up and to
      // wait for finality if the UTC clock crossed midnight ahead of the chain.
      retry = result.finalityBehind || result.results.length > 0;
    } catch (error) {
      onError(error);
    } finally {
      if (!stopped) {
        const now = Math.floor(Date.now() / 1000);
        const midnight = nextLondonMidnight(now);
        const next = retry ? Math.min(midnight, now + retrySeconds) : midnight;
        timer = setTimeout(tick, Math.max(0, next * 1000 - Date.now()));
      }
    }
  };
  // Poll across the finality delay even when a boundary tick found no due days.
  timer = setTimeout(tick, 0);
  return () => { stopped = true; clearTimeout(timer); };
}
