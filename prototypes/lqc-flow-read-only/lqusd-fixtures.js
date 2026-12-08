(function (root) {
  "use strict";
  const snapshot = {at:"2026-12-08T00:00:00Z",token:"LQUSD",chainId:"synthetic-chain-97",decimals:6,ledger:"synthetic-consolidated-lqusd"};
  const base = {
    scope: "synthetic-lqusd-ui",
    asOf: snapshot.at,
    issuanceSnapshot: snapshot,
    redemptionSnapshot: {...snapshot,basis:"verified-unique-pending"},
    reserveUsdCents: "105000000",
    outstanding: "1000000000000",
    circulating: "860000000000",
    pending: "12500000000",
    settled: "38000000000",
    redemption: "open",
    quote: { usdMicros: "999000", ageSeconds: 32 },
    holdings: [
      { custody: "smart-account:available", units: "2480123456" },
      { custody: "smart-account:available", units: "2480123456" },
      { custody: "connected-wallet:available", units: "120750000" }
    ],
    services: {
      dex: { units: "185400000000" },
      lending: { units: "62000000000" },
      futures: { units: "24500000000" },
      solver: { units: null }
    }
  };
  const cases = {
    normal: {},
    shortage: { reserveUsdCents: "92000000" },
    depeg: { quote: { usdMicros: "967500", ageSeconds: 41 } },
    delayed: { quote: { usdMicros: "999000", ageSeconds: 361 } },
    unknown: { reserveUsdCents: null, outstanding: null, circulating: null, pending: null,
      settled: null, redemption: null, quote: null, holdings: null },
    paused: { redemption: "paused", pending: "26500000000" }
  };
  const get = name => structuredClone({...base,...(cases[name] ?? cases.normal)});
  if (typeof module === "object") module.exports = {cases:Object.keys(cases),get};
  else root.LQC_USD_FIXTURES = {cases:Object.keys(cases),get};
})(globalThis);
