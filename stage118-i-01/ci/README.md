# LQC FLOW 118-I-01.2 — dual Creator Gate candidate

Research candidate only; not compiled or deployed. Original sources and deployed artifacts are not changed. The actual Gate's recoverHold checks the caller's payout() and governance(); a single parent cannot expose two immutable Gate identities through the same getter. This candidate retains the legacy payout() and adds a dedicated child guardian for the new Space Gate. The child is governance-recovery-only; the parent can restrict it. The child must be bound to its actual vault, Gate, risk, parent and code hashes, with governance equal to the vault activation authority. Parent and child use state commitments and separate nonces. A connected-services bundle requires both Gate paths; old individual restrictions remain available. The new Space restriction requires its own commitment. No existing live Gate can be migrated by changing its immutable guardian. No reserved CREATE address, nonce, deployment count or governance policy is approved by this candidate.

## Local verification
The 37-file transfer and 19 offline dependencies were checked against their manifests. The parent source matches the GitHub baseline blob. The included Gate and service fixture are byte-identical to the pinned originals. Static checks are source-pattern checks only, not compiler or EVM results. 9 Foundry cases are authored against the real Gate with fixture vault and other fixture services. Full CreatorSpaceVault/Relay accounting, actual service E2E, EIP-170 and initcode size, and deployment sequencing remain unverified.

## Reproduce in an isolated environment with pinned tools
From stage118-i-01, use the verified Forge 1.7.1 and Solidity 0.8.30 binaries (same checksums as stage118-h-02). Run `forge build --offline --use /path/to/solc --sizes` then `forge test --offline --use /path/to/solc --match-contract DualCreatorGateTest -vv`. No public RPC or live keys are needed. Confirm runtime size <= 24576 and initcode <= 49152 for each deployable contract before further integration. The test harness uses the original Gate with synthetic vaults and service fixtures, not the deployed contracts. If tests fail, retain logs; do not weaken authorization or time checks.

## Next gate
118-I-01.3 isolated compile + actual Gate tests, then 118-I-01.4 real Creator Space Vault and accounting integration. No remote write or deployment is included.
