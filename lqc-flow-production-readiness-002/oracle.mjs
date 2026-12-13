import {aggregateSynthetic} from '../lqc-oracle-independence-002/observation.mjs';

export function createOracleRehearsal(market, configurations, initialVersion) {
  if (!Number.isInteger(market.scale) || market.scale < 0 || market.scale > 8) {
    throw new Error('INVALID_AGGREGATION_SCALE');
  }
  const manifests = new Map();
  for (const [version, manifest] of configurations) {
    manifests.set(version, new Map([...manifest].map(([id, source]) => [
      id, {configVersion: version, roots: [...source.roots]}
    ])));
  }
  let active = initialVersion;
  let clock = 0;
  const watermarks = new Map();
  function select(version) {
    if (!manifests.has(version)) throw new Error('UNKNOWN_CONFIGURATION');
    active = version;
  }
  select(initialVersion);

  function evaluate(version, now, rows) {
    const fresh = rows.filter(row => {
      const previous = watermarks.get(row.sourceId);
      return !previous || row.publishedAtMs > previous;
    });
    try {
      const result = aggregateSynthetic({...market, manifest: manifests.get(version), now}, fresh);
      if (version === active) {
        for (const row of fresh) {
          if (result.accepted.includes(row.sourceId)) {
            watermarks.set(row.sourceId, row.publishedAtMs);
          }
        }
      }
      return {version, status: 'accepted', result};
    } catch (error) {
      return {version, status: 'unavailable', reason: error.message};
    }
  }

  return {
    select,
    review(now, batches) {
      if (!Number.isSafeInteger(now) || now <= 0 || now < clock) throw new Error('INVALID_REVIEW_TIME');
      clock = now;
      // Evaluate candidates before active evaluation advances replay watermarks.
      const candidates = [...manifests.keys()].filter(version => version !== active)
        .map(version => evaluate(version, now, batches.get(version) ?? []));
      return {active: evaluate(active, now, batches.get(active) ?? []), candidates};
    }
  };
}
