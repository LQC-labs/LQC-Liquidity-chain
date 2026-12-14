// SPDX-License-Identifier: MIT
export const capacity = 25;
const wallet = (index) => '0x' + index.toString(16).padStart(40,'0');
export function previewState() {
  return {
    spaces: Array.from({length:10}, (_,i) => ({ id:i+1, manager:i<8?wallet(100+i):null })),
    members: [
      { wallet:wallet(1), space:1, status:'active', round:1, scores:[80,60,70,90], amount:3400, paid:true },
      { wallet:wallet(2), space:1, status:'pending', round:1 },
      { wallet:wallet(3), space:2, status:'exiting', round:1, scores:[45,40,50,30], amount:1700, paid:false },
      { wallet:wallet(5), space:2, status:'exiting', round:1, scores:[30,40,50,20], amount:850, paid:true, exitAttested:true },
      { wallet:wallet(4), space:1, status:'active', round:1, scores:[65,50,90,60], amount:2125, paid:true },
    ],
  };
}
export const demoAccounts = {
  manager:{role:'manager',wallet:wallet(100)}, other:{role:'manager',wallet:wallet(101)},
};
export const reserved = (state, space) => state.members.filter((m) => m.space===space &&
  ['active','approved','exiting'].includes(m.status)).length;
export const registered = (state, space) => state.members.filter((m) => m.space===space &&
  ['active','exiting'].includes(m.status)).length;
export function capabilities(state, session, space) {
  const target = state.spaces.find((entry) => entry.id === space);
  return {manage: session.role === 'manager' && target?.manager === session.wallet};
}

export function applyPreviewAction(state, session, space, action) {
  const rights = capabilities(state,session,space);
  const { type, target, round } = action;
  const member = state.members.find((m)=>m.wallet===target);
  if (['approve','reject'].includes(type)&&rights.manage&&member?.space===space&&
      member.round===round&&member.status==='pending'&&
      (type==='reject'||(reserved(state,space)<capacity&&state.members.filter((m)=>
        ['active','approved','exiting'].includes(m.status)).length<250))) {
    member.status = type==='approve'?'approved':'rejected';
    return;
  }
  throw new Error('현재 역할 또는 상태에서는 이 작업을 진행할 수 없습니다.');
}
