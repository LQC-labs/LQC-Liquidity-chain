# Offline Intent evidence review

This audit-only candidate covers normalized Master 8 Intent records, Master 9
capacity and exposure, and Master 10 settlement, transaction/receipt inclusion,
EIP-712 digest and header structure. It accepts explicitly synthetic fixtures.
Historical archives and validation results are kept with the review handoff.

Run from this directory using Python 3 or Node.js 22.

```sh
PYTHONDONTWRITEBYTECODE=1 python3 review.py intent fixtures/intent.json
PYTHONDONTWRITEBYTECODE=1 python3 review.py capacity fixtures/capacity.json
PYTHONDONTWRITEBYTECODE=1 python3 review.py integrated fixtures/integrated.json
node review.cjs receipt fixtures/receipt.json
node review.cjs transaction fixtures/transaction.json
node review.cjs digest fixtures/digest.json
node review.cjs header fixtures/header.json
```

The Python modules use the standard library. The Node modules reuse the
repository-vendored ethers bundle and pin its SHA-256. The vendor directory
contains its MIT license at
[LICENSE.ethers.md](../../lqc-system-e2e-32-stage107-candidate/app/vendor/LICENSE.ethers.md).
The tools read local files and make no RPC requests.

## Inputs and linkage

- The Intent fixture contains normalized order, winning bid, Assignment, Router,
  receipt, settlement, exposure release and Reporter records. Contract addresses
  and chain identity are pinned in the static testnet compatibility profile.
- Capacity windows use one chain, block, Solver, asset and decimal unit. Registry
  custody and Vault custody remain separate. Intent digest, amount, block and
  transaction/log identities associate reservations and releases. Across blocks,
  the closing and opening windows are evaluated separately. A complete intervening
  event history requires separate evidence.
- The receipt verifier independently calculates the protocol Receipt hash
  and Settlement ID, checks receipt-local event positions and proves an indexed
  raw receipt under a supplied header. The transaction verifier compares its
  independently computed Keccak-256 hash and proves raw transaction and receipt
  bytes at the same index under the two roots of that header. Receipt-local and
  block-wide log indices serve different roles.
- The digest verifier joins the domain, Route Hash, three epochs and quote to the
  Assignment, Receipt and Settlement records. It can verify the nested transaction
  and receipt fixture against the same digest. The header verifier can reuse that
  result and check that the exact bound header occurs in the supplied ordered
  sequence.
- Each command reports a tool-level status and always reports BSC97 E2E as
  BLOCKED. PASS applies to the named synthetic check. FAIL covers malformed or
  conflicting input and exits 1. NOT_RUN marks missing evidence. BLOCKED marks
  an unmet prerequisite. The same labels apply inside nested results.

## Remaining review

The candidate profile contains public contract addresses from the previous
archive. They are compatibility pins, never an anchor or an approval.
Keys, signed user inputs and archive RPC addresses are excluded. Raw signed-envelope
shaped fixtures contain fixed synthetic placeholders. All test inputs stay offline.

Historical direct Swap evidence belongs to the archive's DIRECT_SWAP result.
A real competitive Intent still needs a single bound order, selection, custody
and reservation history, original transaction and receipt, settlement, release
and Reporter evidence. The local compatibility examples exercise normalized
accounting and cryptographic inclusion in separate fixtures. They do not supply
all required real-world events or a continuous state proof.

EOA validity requires the approved original signature and historical account
conditions, plus digest, signature-format and recovered signer checks. ERC-1271
requires evidence of the historical contract and dependent authorization state,
and an authenticated execution returning the magic value. Both remain NOT_RUN.

Header checks cover encoding, supplied fingerprints and parent continuity.
Canonical chain and cryptographic finality remain NOT_RUN. An independently
approved chain/genesis and checkpoint, applicable Parlia fork configuration,
validator/BLS-key snapshots and transitions, valid seals, quorum attestations
and justified/finalized ancestry are still required. Production collateral
valuation, QuoteManager approval and BSC97 E2E remain separate gates.
