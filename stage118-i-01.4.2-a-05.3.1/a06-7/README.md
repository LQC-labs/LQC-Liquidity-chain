# A-06 Creator payout integration candidate

Use the Stage A-06.6.4 modules as the canonical Space V3 SDK, SQLite fencing and epoch cutover. FinanceBatchV3 lives under this directory's src. The batch planner, prior signer, etcd authority and coordinated release wrapper live under stages A-06.6.2, A-06.6.3 and A-06.6.5. Keep the A-06.1 registry and wallet role checks, A-06.2 dual RPC observer, A-06.3 witness and restore services, A-06.4 Python restore prototype and A-06.5 legacy receipt coverage review. The Python restore prototype has no authority over the final Finance signer. Earlier parallel SDK and fencing implementations are referenced in baseline-evidence.json. The fixed-address RPC probe used to collect the historical A-06.2 evidence stays an audit record. Consumers use the injected read-only observer.

## Reproduce

Use Node.js 22 with node:sqlite, Python with cryptography, Foundry and Anvil 1.7.1 and Solidity 0.8.30. Install the repository lockfile with `npm ci --ignore-scripts` in dex. From this directory run `bash verify.sh`. FORGE_BIN, ANVIL_BIN, SOLC_BIN and ETCD_BIN can select verified tools. The script uses repository-relative Solidity and JS inputs, compiles offline, and starts isolated loopback processes. Solidity is compiled with optimizer 200, viaIR and Shanghai. Existing baseline test fixtures are compiled for their artifacts. The harness runs the new integration scenarios.

Official etcd v3.7.4 Linux amd64 release archive: https://github.com/etcd-io/etcd/releases/tag/v3.7.4 . SHA-256: `a0d47d07d081c12611fe69dc81a16ae8dd758401c0fe3a83d508823a1dac558e`. The archive from the official mirror was verified against GitHub release asset metadata. Provision it outside the repository. This stage uses one real local etcd member for the integrated path. Run the tracked A-06.6.6 test directly to reproduce the three-member loopback fault tests. Independent operating host or RPC evidence is still NOT_RUN.

## Operating boundary

Operating payout is BLOCKED. The restore SDK is REVIEW_ONLY. The etcd and SQLite commits remain separate. An uncertain nonce stays quarantined and there is no automatic retry or resend. An independently mutable witness can advance after attesting and before its new checkpoint is published to etcd. The current coordinated signer does not establish atomicity across this gap. Authority-backed witness publication, exclusive signing custody, a finalized chain epoch barrier and complete nonce reconciliation are required before activation. The deployed role ledger, Guardian, legacy registration control and full independent legacy log and asset reconciliation remain separate conditions.

The baseline source checksums and 75 historical scenarios are indexed without re-running them. A-06.6.2's two Foundry results have a checksum-protected summary and a locally hashed raw log. The historical checksum list did not include that raw log.
