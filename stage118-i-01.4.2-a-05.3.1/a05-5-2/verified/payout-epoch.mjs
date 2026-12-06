// Standalone SDK candidate. Adapter must pin reads to a canonical block and bind chain/vault.
const zero = '0x'+'0'.repeat(64);
function uint(x) { if(typeof x !== 'bigint' || x<0n || x>=2n**256n) throw Error('invalid uint256'); return x; }
function digest(x) { if(typeof x!=='string'||!/^0x[0-9a-fA-F]{64}$/.test(x)) throw Error('invalid digest'); return x.toLowerCase(); }
function address(x) { if(typeof x!=='string'||!/^0x[0-9a-fA-F]{40}$/.test(x)||/^0x0{40}$/.test(x)) throw Error('invalid address'); return x.toLowerCase(); }
function validate(s) { uint(s.epoch); uint(s.approvalEpoch); uint(s.chainId); address(s.vault); digest(s.approval); if(s.authenticated!==true||s.enabled!==true) throw Error('payout unavailable'); return s; }
export function prepareApproval(request,s) {
 validate(s); const id=digest(request.id); if(id===zero) throw Error('invalid id');
 const req=Object.freeze({id,asset:address(request.asset),recipient:address(request.recipient),amount:uint(request.amount),nonce:uint(request.nonce),deadline:uint(request.deadline)});
 if(req.amount===0n||req.deadline>=2n**64n||req.deadline<=uint(s.timestamp)||req.nonce!==uint(s.nonce)) throw Error('invalid request');
 if(digest(s.rewardId)!==id||address(s.asset)!==req.asset||address(s.recipient)!==req.recipient||uint(s.amount)!==req.amount||s.paid!==false) throw Error('reward mismatch');
 if(digest(s.approval)!==zero) throw Error('existing approval; separate retirement required');
 return Object.freeze({chainId:s.chainId,vault:address(s.vault),epoch:s.epoch,request:req});
}
export function approvalCall(plan,s) {
 if(plan.chainId!==s.chainId||plan.vault!==address(s.vault)||plan.epoch!==s.epoch) throw Error('context changed');
 prepareApproval(plan.request,s);
 return {to:plan.vault,functionName:'approvePayoutAtEpoch',args:[plan.request,plan.epoch]};
}
export function retirementCall(id,expectedDigest,expectedEpoch,s) {
 // Retirement may occur while payments are held; no automatic new approval.
 uint(expectedEpoch); uint(s.epoch); uint(s.approvalEpoch); id=digest(id); expectedDigest=digest(expectedDigest);
 if(id!==digest(s.rewardId)||id===zero||expectedEpoch!==s.epoch||s.approvalEpoch===s.epoch||expectedDigest===zero||expectedDigest!==digest(s.approval)) throw Error('stale retirement context');
 return {to:address(s.vault),functionName:'retireStalePayout',args:[id,expectedDigest,expectedEpoch]};
}
