# 117-E-14.9 Gasless policy

| User route | Existing policy carried into the candidate | Pending operating decisions |
| --- | --- | --- |
| DEX pinned direct swap | USD 100 minimum; signed minOut, price and Risk checks | Approved live feed and Risk wiring |
| External token withdrawal or transfer | USD 50 minimum for sponsorship | Live eligible token list |
| Lending deposit and borrowing | USD 20 deposit, USD 50 borrow | Live assets and lending permissions |
| Lending repayment | No amount floor on classified repayment; common budget and quota apply | Emergency allocation policy |
| Futures opening and increase | USD 20 margin; approved Session proof required | Official Dual Oracle authentication |
| Futures reduce and close | No amount floor on classified exits; common budget and quota apply | Emergency allocation policy |
| Futures margin adjustment | Governance-configured minimums | Production add/remove dollar values need approval |
| Staking deposit | USD 20 | Live asset and limits |
| Staking principal recovery and reward claim | USD 20 and USD 10 are prior configurable candidates | Approve final recovery and claim values |
| Launchpad participation | USD 20 | Live sale allowlist |
| Launchpad claim and refund | Shared policy floor; no extra service minimum configured | Decide whether additional operational rules are needed |
| Creator reward claim | USD 10; existing Vault approval, recipient signature and Gate permit | Vault binding, obligations review and activation |
| Intent request open and cancel | Shared policy floor; no new service minimum | Approve any separate route floor |
| Solver bidding, selection and settlement | Solver pays network costs directly. Existing QuoteBook requires fee zero | Any future Solver fee policy needs separate approval |

The common monthly reservation cap is USD 1,000 and includes unsettled reservations from previous months. The USD 900 general and USD 100 emergency allocation remains a candidate for a later reviewed policy change. Current priority classification does not reserve a separate emergency pool. Shared wallet quota, amount floor where applicable, signed gas ceilings, sponsor funding and approved state are evaluated in the existing Policy and Relay.

Direct payment offers the same call list, account, chain and nonce. The UI can show the indicative gas cost and reviewed limit and must obtain separate explicit approval. Outstanding or conflicted transactions use the original journal and recovery path. Solver operating costs never enter the user sponsor ledger.

The historical Creator Vault is compatible with the new adapter on the local replay of its deployed artifact. Existing payout-executor, Gate and activation state must be rechecked at the execution block, and production rights and legacy obligations must be cleared before the one-time binding.
