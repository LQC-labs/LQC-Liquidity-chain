// SPDX-License-Identifier: MIT
import {recoveryAnchor,searchFinalizedTransaction}
  from '../../lqc-system-e2e-32-stage114-c/app/transaction-recovery.mjs';

const allowed=new Set(['eth_chainId','eth_getBlockByNumber','eth_getTransactionReceipt']);
const hash=value=>typeof value==='string'&&/^0x[0-9a-f]{64}$/i.test(value);

function readonly(rpc) {
  return (method,params)=>{
    if(!allowed.has(method))throw Error('Space recovery RPC is read only');
    return rpc(method,params);
  };
}

export function spaceRecoveryAnchor(rpc,chainId) {
  return recoveryAnchor(readonly(rpc),chainId);
}

export async function observeSpaceRecovery(rpc,row) {
  if(row.recoveryConflict)return {status:'CONFLICT_PENDING'};
  const found=await searchFinalizedTransaction(readonly(rpc),row);
  if(found.status!=='REPLACED')return found;
  const receipt=found.receipt;
  if(!hash(found.hash)||!hash(receipt?.blockHash)||receipt.transactionHash!==found.hash) {
    throw Error('Space replacement evidence mismatch');
  }
  return {status:'CONFLICT_PENDING',replacement:{
    hash:found.hash,blockHash:receipt.blockHash,blockNumber:receipt.blockNumber,
    status:receipt.status,
  }};
}
