# 117-E-15.6 Gasless audit candidate

Draft PR #461 was open and draft at dcb7d704d9456e4fa6eb42ee641bca437518936e. Its 263 changed paths were compared with the candidate paths. CI #1741 SUCCESS belongs to the prior baseline. The 48 local passes are historical evidence, not a new CI run. Archived files retain workspace-relative paths. Historical test logs describe the source at the corresponding stage. Replaying those suites requires their original stage dependencies, fixtures and toolchain.

The existing 43 BSC97 contracts remain the deployed baseline. The 17 Gasless candidates comprise 15 direct and two internal CREATEs. Relay runtime remains 23,126 bytes. UI-002 is outside this candidate.

## Native USD source review

The existing Chainlink candidate in dex/scripts/validate-master7-7-7u-venus-resilient-sources.mjs is 0x2514895c72f50D8bd4B4F9b1110F0D6bD2c97526. PublicNode BSC97 finalized block 0x8b2b4a8, hash 0x6ff06aaa6674b4971e9231ccffedaabc3a749514b0a50ce062be33847a50305a, reported eight decimals, raw answer 56523600000, updatedAt 1796122426, block timestamp 1796124454, age 2028 seconds, proxy runtime keccak 0xbd6f524cdc4268b6bd1bb6f77a8821faeea9c52ee9e0afa0b6d948ce82c966c2, and aggregator 0xdbd22686749275932bf35d9a893da23505cc2804. This sample fails the 120-second gate. Pin and monitor the current aggregator and underlying implementation before any use.

Pyth BNB/USD Core ID 0x2f95862b045670cd22bee3114c39763a4a08beeb663b145d283c31d7d1101c4f is documented. Existing historical Core integration records and the current official BSC97 Pro verifier listing do not establish fresh signed delivery or a reviewed cache on BSC97. RedStone provider configuration lists BNB with multiple exchange sources. Validate production data service, denomination, signer quorum and fresh BSC97-readable prices before use. Provider branding or distinct contracts alone do not establish source independence. Deployment remains blocked. Limits remain 120 seconds, 30 seconds and 500 bps.

## Cost attestor

Governance appoints a distinct settlement authority. Relay excludes Governance, Guardian and funded sponsor addresses from the role. Only the designated authority may submit settleCost, with no self-attestation, asset movement or policy privileges. Its attestations can affect accounting and halt sponsorship. The independent readers must agree on chain, canonical finalized inclusion, original or replacement transaction, payer, target, calldata, nonce, reservation digest, outcome, gas used, effective gas price and historical USD quote. The on-chain contract constrains local reservation details, outcomes, duplicate hashes and available block hashes; it does not verify receipt inclusion proofs. Outer reverts lack on-chain reservation evidence, so attestors must bind the signed request and actual failed receipt and use the common/general lane. Source onboarding must verify operational separation from both RPCs and sponsor keys. No appointment or permission change was made.
