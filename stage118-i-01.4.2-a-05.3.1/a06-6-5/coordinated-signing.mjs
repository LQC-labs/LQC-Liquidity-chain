// SPDX-License-Identifier: MIT
import {Transaction,keccak256} from '../../dex/node_modules/ethers/lib.esm/index.js';

// The existing A-06.6.3 signer is local-only and journals its hash before returning raw bytes.
// Callers must keep its signing key and direct API behind this boundary.
export function createCoordinatedSigner({authority,lock,attest,signer,store}) {
  const pending=()=>[...store.load().state.financeTransactions?.values()??[]]
    .some(row=>row.status==='SIGNED_PENDING'||row.status==='CONFLICT_PENDING');
  return Object.freeze({
    async sign(draft,nonce) {
      if(pending())throw Error('Unresolved local Finance journal');
      const reservation=await authority.reserve(lock,await attest(),
        {batchId:draft.batchId,nonce:String(nonce),epoch:String(draft.epoch)});
      // An uncertain reservation or commit is recoverable by inspection only.
      await authority.assertReserved(lock,await attest(),reservation);
      const signed=await signer.sign(draft);
      const recorded=store.load().state.financeTransactions?.get(draft.batchId);
      const tx=Transaction.from(signed.raw);
      if(!recorded||recorded.status!=='SIGNED_PENDING'||recorded.hash!==signed.hash||
         String(tx.nonce)!==reservation.nonce||tx.chainId!==31337n||keccak256(tx.data)!==reservation.batchId||tx.hash!==signed.hash)
        throw Error('Signed Finance journal diverged from reservation');
      await authority.commit(lock,await attest(),reservation,signed.hash);
      return signed;
    },
    async recover() {
      const {value}=await authority.inspect();
      const reservation=value.reservation;
      if(!reservation)return {status:pending()?'BLOCKED_ORPHAN_JOURNAL':'EMPTY'};
      const journal=store.load().state.financeTransactions?.get(reservation.batchId);
      if(!journal)return {status:'BLOCKED_JOURNAL_MISSING',reservation};
      if(BigInt(journal.tx.nonce)!==BigInt(reservation.nonce)||
         (reservation.transactionHash&&reservation.transactionHash!==journal.hash))
        return {status:'BLOCKED_JOURNAL_MISMATCH',reservation};
      return {status:'BLOCKED_RECONCILE_ON_CHAIN',reservation,journalHash:journal.hash};
    },
  });
}
