const day = 86_400_000;
export const retention = Object.freeze({ identity: 90 * day, channel: 7 * day, content: 30 * day, challenge: day });

export function evidenceSlot(data, owner, kind, id, entryKey) {
  const user = data.users[owner];
  if (kind === "identity" && user && id === "identity") return user.identityEvidence;
  if (kind === "channel" && user && Object.hasOwn(user.channels, id)) return user.channels[id];
  if (kind === "content") return data.entries[entryKey]?.content;
}

function purge(record, kind, user, status) {
  if (kind === "identity") {
    record.value = null;
    user.status = "재심사";
  } else if (kind === "channel") {
    record.evidence = null;
    record.challenge = null;
  } else {
    record.body = null;
    delete record.review;
    delete record.appeal;
    delete record.priorReview;
  }
  record.status = status;
}

export function eraseEvidence(data, owner, kind, record, actor, now, status, reference = null) {
  purge(record, kind, data.users[owner], status);
  record.purged = true;
  data.audit.push({ owner, kind, id: record.id, actor, status, time: now, reference });
}

export function sweepEvidence(data, now) {
  let changed = false;
  const sweep = (owner, kind, record) => {
    if (!record || record.purged || record.expiresAt > now) return;
    eraseEvidence(data, owner, kind, record, "retention", now, "기간 만료");
    changed = true;
    for (const deletion of Object.values(data.deletions)) {
      if (deletion.owner === owner && deletion.record === record.id && deletion.status === "요청") {
        deletion.status = "기간 만료로 처리";
        deletion.processedAt = now;
      }
    }
  };
  for (const [wallet, user] of Object.entries(data.users)) {
    sweep(wallet, "identity", user.identityEvidence);
    for (const channel of Object.values(user.channels)) sweep(wallet, "channel", channel);
  }
  for (const entry of Object.values(data.entries)) sweep(entry.owner, "content", entry.content);
  return changed;
}
