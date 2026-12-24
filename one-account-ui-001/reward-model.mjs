import {rewardBreakdown} from '../lqc-creator-core-04-continuity-isolated.xxvvr0/app/reward-breakdown.mjs';

export const grants = Object.freeze([
  {id:'a1',project:'atlas',space:1,date:'2026-12-12',activity:['연구 요약 제출','Research brief submitted'],stage:'submitted',estimate:48n},
  {id:'a2',project:'atlas',space:1,date:'2026-12-10',activity:['기술 설명 검토','Technical explainer reviewed'],stage:'accepted',amount:120n},
  {id:'s1',project:'studio',space:1,date:'2026-12-08',activity:['번역 기여','Translation contribution'],stage:'accepted',amount:80n,paidAmount:80n},
  {id:'g1',project:'garden',space:2,date:'2026-11-28',activity:['커뮤니티 리서치','Community research'],stage:'accepted',amount:25n,paidAmount:25n}
].map(Object.freeze));

export const rewardRecordsFor = account => grants.filter(row=>row.space===(account==='beta'?2:1));

// These synthetic reward states stay outside the balance ledger.
export function rewardTotals(records) {
  const postings=records.filter(row=>row.amount!==undefined).map(row=>({
    ...row,asset:'tLQC',chainId:'synthetic',category:'creator',claimable:0n
  }));
  const [accounted]=rewardBreakdown(postings);
  return {
    expected:records.reduce((sum,row)=>sum+(row.estimate??0n),0n),
    confirmed:accounted?accounted.confirmed-accounted.paid:0n,
    paid:accounted?.paid??0n
  };
}
