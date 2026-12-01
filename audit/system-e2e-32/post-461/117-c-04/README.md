# SYSTEM-E2E-32 audit update through 117-C

The patch targets Draft PR #461 at `e89d797da03bd0d0a528a3d6bfeae9a5ed402d4f`. The existing BSC97 Manifest, 43 original deployment artifacts, and artifact lineage records remain the deployment baseline. The Solidity changes are undeployed audit candidates.

## Changes and validation evidence

- 115-A adds pinned-pool smoke-swap preparation and preserves a read-only readiness snapshot with the unsigned Executor authority call omitted.
- 115-G-03 pins the Pyth signer policy and enforces a recent observation of the EIP-1967 implementation. 115-G-04 adds the independent-RPC observer. Its policy observations are time-bound and depend on the designated observer. A historical observation does not certify the present proxy state.
- 117-C checks the native Pyth microseconds and RedStone milliseconds before returning seconds to the existing N20 Session. Freshness, skew and deviation ceilings remain 120 seconds, 30 seconds and 500 bps. The N20 and N18 source files match the PR baseline. N18 inherits the additional N08 selector. The linked Pyth library address and runtime are deployment-time review inputs.
- CI #1740 SUCCESS covers the PR baseline. The carried local evidence is 112 PASS, composed of 85 through 114-D, 2 in 115-A, 8 in 115-G-03, 7 in 115-G-04 and 10 in 117-C. The latest 10 are 9 Foundry boundary cases and one local Anvil adapter readback. The adapter readback used a historical RedStone fixture held with the local evidence. The upload excludes provider payloads, raw logs and compiler output. Test evidence is carried forward rather than rerun for packaging.
- Solidity files retain SPDX MIT. Upstream Pyth and RedStone code and their license files stay in the existing vendor tree. The added LQC JavaScript is first-party project code with its original notices retained. No third-party package or signed provider payload is added.

## Ledger and execution status

At BSC97 common finalized block 145787950, the legacy Lending Registry and Core were scanned from deployment without gaps. Their combined three events are constructor authority records. No market registration, positions, supply, borrowing, repayment, withdrawal, collateral events or liquidation were found. The known tLQC/WBNB balances and accounting at that block are zero, and the remaining Core and Index connections are unset. PublicNode returned the history and state, and both RPCs agreed on the anchor hash.

The new Creator Reward Vault had no reward events or outstanding rewards at the same finalized block. Legacy Creator reconciliation remains BLOCKED because a legacy deployment receipt or authoritative nondeployment evidence is missing. No legacy payout obligation has been inferred. Governance's approved 15-call packet remains in the local evidence archive, and actual execution remains BLOCKED. Official Dual Oracle certification and the subsequent Futures activation remain BLOCKED. Independent external audit remains NOT_RUN.
