# A-07.2.7 Lending and Creator review candidate

Base commit: dfea4afdc2dd1cf4da73baa5941dee1e5a167187.

The candidate links conservative fresh-market Lending to the scoped revenue verifier, shared Economic Receipt Registry, Ledger, and existing Space Allocation and Vault. The review inventory covers 13 direct deployments, two Vault child contracts and 16 connection calls. Two optional Oracle configuration calls are listed separately. V3 Relay nonce 21 is conditional. Legacy Guardian nonce 26 belongs to a separate reserved deployer.

Existing CreatorSpaceVault, Allocation, Spaces, Finance Batch, Market Registry, Liquidation Engine and Relay Solidity sources are referenced in place. The direct Ledger artifact is the scoped source under this directory. A historical Ledger and base proof can appear in Forge output due to typed imports of earlier callers. The deployment inventory selects neither. The base proof is inherited by FreshMarketRevenueProof. The early-withdrawal research implementation is absent from the deployment closure. Synthetic test feeds and the forwarding fixture are used only for the local test.

## Reproduce checks

1. Install the existing repository lockfile dependencies with npm ci --ignore-scripts in dex. The test uses ethers 6.17.0.
2. Provide Foundry 1.7.1 and Solidity 0.8.30. The local build uses viaIR and Shanghai with foundry.toml remappings.
3. Run bash verify.sh in this directory. If needed, point FORGE_BIN and ANVIL_BIN at the installed executables. The test uses loopback Anvil chain ID 31337.

The verification entry point builds locally, checks all 15 reviewed ABIs, storage layouts and bytecode sizes, and exercises the scoped Lending reserve receipt to Ledger and Allocation flow. The Vault stays held and payouts stay disabled. The repository build avoids previous stage working directories and their generated artifacts. Compiler outputs, runtime binaries, test databases and dependencies are outside the review payload.

## Testnet remains blocked

The on-chain Oracle Manager had neither market asset configured at the preserved common finalized block. The candidate BNB/USD observation was 616 seconds old. Approve authenticated independent feeds, actual roles and custody, deployment and submission balances, address vacancy, nonce/dependency conditions and final initcode. Verify the exact finalized consumer, Registry, Ledger and verifier links and reconcile existing Creator liabilities before payout. There is no public deployment or signing entry point.
