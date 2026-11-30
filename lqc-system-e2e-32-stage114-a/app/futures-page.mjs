import {guardWallet} from "./wallet-guard.mjs";
const provider114=guardWallet(window.ethereum,"futures",()=>window.ethers);
import {futuresRisk,verifyRiskExecution} from "../../lqc-system-e2e-32-stage107-candidate/app/futures-risk.mjs";
import {createSolverJournal} from "../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs";
import {reviewFutures,submitFutures,verifyFuturesReceipt} from "../../lqc-system-e2e-32-stage107-candidate/app/futures-service.mjs";

const ethers=window.ethers,provider=provider114,$=id=>document.getElementById(id);
const fields=["action","side","size","leverage","amount","slippageBps"];
const inputs=()=>Object.fromEntries(fields.map(key=>[key,$(key).value.trim()]));
const format=value=>value==null?"확인 불가":ethers.formatUnits(value,18);
const mode=["ACTIVE","REDUCE_ONLY","HALTED"];
let profiles=[],journal,review,revision=0,busy=false;
const profile=()=>profiles[Number($("market").value)];
function clear(){
  review=undefined;
  $("preview").textContent="";
  $("send").disabled=true;
}
function reset(){
  revision++;
  clear();
  $("controls").disabled=true;
  $("position").textContent="";
  $("history").replaceChildren();
  $("result").textContent="";
  $("txHash").value="";
  $("risk").textContent="";$("riskResult").textContent="";$("riskHash").value="";$("verifyRisk").disabled=true;
}
for(const key of fields)$(key).addEventListener("input",clear);
for(const name of ["accountsChanged","chainChanged","disconnect"])provider?.on?.(name,reset);
function render(state){
  $("position").textContent=[
    `시장 ${mode[Number(state.mode)]} · 현재 가격 ${format(state.price)} USD · 수수료 ${state.fee} bps`,
    `지갑 담보 ${format(state.balance)} · 승인 ${format(state.allowance)} · 가용/출금 가능 ${format(state.available)} · 잠금 ${format(state.locked)}`,
    state.open?`${state.isLong?"Long":"Short"} · 규모 ${format(state.size)} USD · 진입 ${format(state.entry)} USD · 레버리지 ${ethers.formatUnits(state.leverage,4)}×`:"열린 포지션 없음",
    state.open?`예상 청산가 ${format(state.liquidation)} USD · 미실현 손익 ${format(state.pnl)} · 미정산 Funding ${format(state.funding)} · 현 포지션 누적 인식 Funding ${format(state.recognizedFunding)}`:""
  ].filter(Boolean).join("\n");
}
function renderRisk(state){
  $("risk").textContent=[
    `유지 증거금 ${format(state.maintenance)} · 추정 청산 심사 자본 ${format(state.equity)} · ${state.equity==null?"위험 확인 불가":state.equity<=state.maintenance?"청산 기준 도달":"유지 증거금 충족"}`,
    `보험 준비금 ${format(state.insurance)} · 누적 충당 ${format(state.covered)} · 잔여 부실채무 ${format(state.debt)}`,
    `Vault 실잔액 ${format(state.cash)} · 사용자 총장부 ${format(state.accounted)} · Funding 준비금 ${format(state.pool)} · Treasury ${format(state.treasury)}`,
    `실잔액 충당 ${state.backed?"충족":"부족"} · 지급능력 ${state.solvent?"충족":"미충족"}`,
    `ADL 비상 조건 ${state.adl?"충족":"미충족"} · 포지션 위험 ${state.adlCandidate?"수익 포지션 · 실행 후보 가능":state.adl&&state.open&&state.pnl==null?"가격 확인 불가":"후보 조건 미충족"} · 1회 최대 축소 ${state.cap} bps`
  ].join("\n");
}
$("verifyRisk").onclick=()=>run(async()=>{
  const current=revision;
  $("riskResult").textContent="";
  const result=await verifyRiskExecution(provider,profile(),$("riskHash").value.trim(),ethers);
  if(current!==revision)return;
  $("riskResult").textContent=result.status==="CONFIRMED"?
    `확정 ${result.kind} · 수량 ${format(result.size)} USD · 실행가 ${format(result.price)} USD · 잔여 증거금 ${format(result.margin)}\n이벤트 손익 ${format(result.reportedPnl)} · 장부 손익 ${format(result.realized)} · 별도 수수료 ${format(result.fee)} · 보험 충당 ${format(result.covered)} · 부실채무 변동 ${format(result.debt)} · ADL 흡수액 ${format(result.absorbed)}`:"확정 대기";
});
async function run(work){
  if(busy)return;
  busy=true;
  $("controls").setAttribute("aria-busy","true");
  try{await work();}
  catch(error){$("status").textContent=error.code===4001?"지갑에서 요청을 거부했습니다.":error.message;}
  finally{busy=false;$("controls").setAttribute("aria-busy","false");}
}
function showHistory(state,current){
  $("history").replaceChildren();
  for(const row of [...journal.read(state.scope)].reverse()){
    const item=document.createElement("li"),button=document.createElement("button");
    item.textContent=`${row.action} · nonce ${row.nonce} · ${row.hash??"전송 결과 미확인"} `;
    button.textContent="온체인 확인";
    button.onclick=()=>run(async()=>{
      $("result").textContent="";
      const result=await verifyFuturesReceipt(provider,profile(),row,ethers,$("txHash").value.trim()||undefined);
      if(current!==revision)return;
      if(["CONFIRMED","FAILED","CANCELLED"].includes(result.status))
        await journal.update(state.scope,row.id,{hash:result.hash,finalized:true});
      if(current!==revision)return;
      $("result").textContent=result.status==="CONFIRMED"?
        `거래 완료 · 실현 손익 ${format(result.realized)} · Funding 정산 ${format(result.funding)} · 거래 수수료 ${format(result.fee)}`:
        ({FAILED:"거래 실패",CANCELLED:"거래 취소",PENDING:"확정 대기",UNKNOWN:"전송 결과 미확인",REJECTED:"지갑 요청 거부"})[result.status];
      if(result.status==="CONFIRMED"){
        const latest=await futuresRisk(provider,profile(),ethers);
        if(current===revision){render(latest);renderRisk(latest);}
      }
    });
    item.append(button);$("history").append(item);
  }
}
async function refresh(){
  const current=revision;
  const state=await futuresRisk(provider,profile(),ethers);
  if(current!==revision)return;
  render(state);renderRisk(state);showHistory(state,current);
  $("verifyRisk").disabled=false;
  $("controls").disabled=false;
  $("status").textContent="시장, Vault 및 지갑 확인";
}
$("market").onchange=()=>{reset();run(refresh);};
$("connect").onclick=()=>run(async()=>{await provider.request({method:"eth_requestAccounts"});await refresh();});
$("review").onclick=()=>run(async()=>{
  const current=revision,input=inputs();
  const result=await reviewFutures(provider,profile(),input,ethers);
  if(current!==revision||JSON.stringify(input)!==JSON.stringify(inputs()))return;
  review=result;
  const leverage=result.action==="open"?ethers.formatUnits(result.size*10000n/result.margin,4)+"×":"—";
  $("preview").textContent=`확인할 거래 ${input.action} · 시장 ${profile().label} · 지갑 ${result.state.scope.wallet}\n명목 금액 ${format(result.size)} · 증거금/담보 ${format(result.margin)} · 레버리지 ${leverage}\n가격 한도 ${format(result.message?BigInt(result.message.priceLimit):undefined)} · 거래 수수료 ${format(result.fee)}`;
  if(result.extension){
    const {entry,leverage,liquidation}=result.extension;
    $("preview").textContent+=`\n추가 후 평균 진입가 ${format(entry)} USD · 레버리지 ${ethers.formatUnits(leverage,4)}× · 예상 청산가 ${format(liquidation)} USD`;
  }
  $("send").disabled=false;
});
$("send").onclick=()=>run(async()=>{
  if(!review)return;
  const current=revision,draft=review;
  clear();
  try{await submitFutures(provider,profile(),draft,journal,ethers);}
  finally{if(current===revision)showHistory(draft.state,current);}
});
try{
  const response=await fetch("./futures-deployment.json");
  if(!response.ok)throw Error("배포 구성 조회 실패");
  const config=await response.json();
  if(config.status!=="READY")throw Error(config.reason);
  if(!provider)throw Error("브라우저 지갑을 연결하세요.");
  profiles=config.markets;
  if(!profiles.length)throw Error("지원 시장이 없습니다.");
  profiles.forEach((market,index)=>$("market").add(new Option(market.label,index)));
  journal=createSolverJournal(localStorage,navigator.locks,ethers);
  $("connect").disabled=false;
}catch(error){$("status").textContent=error.message;}
