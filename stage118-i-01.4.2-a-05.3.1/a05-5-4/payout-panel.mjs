// SPDX-License-Identifier: MIT
import {walletSession} from '/wallet-session.mjs';

const root=document.querySelector('#payout-panel');
const scope=root.querySelector('[data-scope]');
const review=root.querySelector('[data-review]');
const refresh=root.querySelector('[data-refresh]');
const status=root.querySelector('[role=status]');
const fields=root.querySelector('[data-fields]');
const legacy=root.querySelector('[data-legacy]');
const legacyGrant=root.querySelector('[data-legacy-grant]');
const provider=window.ethereum;
const labels={UNPAID:'미지급 보상',APPROVAL_PENDING:'승인 대기',APPROVED:'재무 승인 확인',
  PAID:'지급 완료 · 영수증 대조 완료',PAID_ONCHAIN:'온체인 지급 완료 · 영수증 미대사',
  PENDING:'거래 미확정 · 자동 재시도 없음',BLOCKED:'지급 차단'};
let rendered,busy=false,generation=0;
function clear(){
  generation++;
  rendered=null;
  fields.replaceChildren();
  legacy.textContent='별도 지갑 인증 필요';
  legacyGrant.textContent='';
  status.textContent='선택한 지급 장부의 지갑 인증이 필요합니다.';
  review.disabled=true;
}
async function api(path,body){
  const response=await fetch(path,{cache:'no-store',...(body&&{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  })});
  const value=await response.json();
  if(!response.ok)throw Error(value.error);
  return value;
}
const sessions=provider&&Object.fromEntries(['space','legacy'].map(name=>[name,walletSession({
  provider,clear,api:(action,input)=>api(`/wallet/${name}/${action}`,input),
})]));
function render(view){
  rendered=view;
  if(view.legacy){
    const row=view.legacy;
    legacy.textContent=row.status;
    legacyGrant.textContent=[row.vault,row.recipient,row.asset,row.amount].join(' · ');
    status.textContent='';
    return;
  }
  const row=view.space;
  const context=row.context;
  const entries={'확정 수익':row.confirmedRevenue?'인증된 수익 증거 확인':'미확인',
    '지급 상태':labels[row.status]??labels.BLOCKED,
    ...(context&&{'체인 ID':context.chainId,'Vault':context.vault,'회차':context.epoch,
      '수령인':context.recipient,'자산':context.asset,'금액 (최소 단위)':context.amount}),
    ...(row.receipt&&{'확정 거래 해시':row.receipt.hash})};
  fields.replaceChildren(...Object.entries(entries).flatMap(([key,value])=>{
    const term=document.createElement('dt'), detail=document.createElement('dd');
    term.textContent=key; detail.textContent=value;
    return [term,detail];
  }));
  status.textContent=row.reason??'';
  review.disabled=!view.canRequest;
}
async function run(action){
  if(busy)return;
  busy=true;
  review.disabled=true;
  const name=scope.value,session=sessions?.[name];
  let current=generation;
  try{
    if(!session)throw Error('호환 지갑이 필요합니다.');
    if(action==='connect'){
      await session.connect();
      current=generation;
      if(scope.value!==name)return;
    }
    if(action==='disconnect'){await session.reset();return;}
    async function check(){
      const [account]=await provider.request({method:'eth_accounts'});
      if(!session.current()||account?.toLowerCase()!==session.current().toLowerCase()||
          BigInt(await provider.request({method:'eth_chainId'}))!==31337n) {
        await session.reset();
        throw Error('지갑 또는 체인이 변경됐습니다.');
      }
    }
    await check();
    let body;
    if(action==='review'){
      const context=rendered?.space?.context;
      if(!context||!rendered.canRequest)return;
      const challenge=await api('/wallet/space/approve',{context});
      const signature=await session.signOperation(challenge);
      await check();
      body={context,proof:{nonce:challenge.nonce,signature}};
    }
    const view=await api('/payout-api/'+name,body);
    await check();
    if(current===generation&&scope.value===name)render(view);
  }catch(error){if(current===generation&&scope.value===name){clear();status.textContent=error.message;}}
  finally{busy=false;}
}
scope.addEventListener('change',clear);
root.querySelector('[data-connect]').addEventListener('click',()=>void run('connect'));
root.querySelector('[data-disconnect]').addEventListener('click',()=>void run('disconnect'));
review.addEventListener('click',()=>void run('review'));
refresh.addEventListener('click',()=>void run('refresh'));
clear();
