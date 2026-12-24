# SYSTEM-E2E-32 audit update through 114-D

This update is based on Draft PR #461 head `e0190a64f26dad29a290fa12d21c66c6a182f9b1` and its recorded main base `764349d22d270aa1a9f22ce32c12034dbee9497b`.

- The audit Solidity project includes the pinned Flow pool, cumulative Solver exposure reservations, settlement evidence reporter, replacement Launchpad Factory, Emergency Relay and N20 Dual Oracle integration.
- `deployment-bindings.json` links 38 direct deployments and five constructor-created contracts to the BSC97 Manifest, original compiler artifacts, available original source files and observed runtime hashes.
- The Pyth decoder, RedStone consumer, dual boundary, N20 session and Emergency Relay entries are undeployed candidates. Official provider authentication and activation remain blocked.
- `rebuild-differences.json` records five source-lineage differences and two embedded child creation metadata differences. The 43 deployment records use the original artifacts. Candidate rebuilds are separate from the on-chain baseline.
- The inherited 85 PASS count covers the reported development evidence through 114-D. The new material includes browser and SDK fixtures for intent trading, transaction recovery and Launchpad claims/refunds. No existing test was rerun for this audit preparation.
- The integrated app starts at `lqc-system-e2e-32-stage114-d/app/index.html` when served from the repository root. Its public Launchpad sales list is empty pending a reviewed BSC97 sale. New service activation requires separate approval.
- Governance 15 calls, the unsigned Reporter action and unsigned Relay calls remain in the local evidence archive. `evidence-references.json` preserves their digests. Operational packets, private deployment journals, keystores, environment files and workspace logs are outside this update.
- Pyth sources retain their Apache-2.0 notices. RedStone source files retain their SPDX identifiers and upstream license text. The vendored RedStone files are included for non-production review. The browser ethers bundle has its accompanying MIT license. Existing LQC license notices and project file provenance are preserved.
- The existing audit tree SHA256SUMS is refreshed for modified paths and new audit files. To verify the original checksum list, use the original PR head tree.
