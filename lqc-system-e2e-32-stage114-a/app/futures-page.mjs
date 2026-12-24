import {mountFuturesCopy, metric} from "./futures-copy.mjs";
import {guardWallet} from "./wallet-guard.mjs";
const provider114=guardWallet(window.ethereum,"futures",()=>window.ethers);
import {futuresRisk,verifyRiskExecution} from "../../lqc-system-e2e-32-stage107-candidate/app/futures-risk.mjs";
import {createSolverJournal} from "../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs";
import {reviewFutures,submitFutures,verifyFuturesReceipt} from "../../lqc-system-e2e-32-stage107-candidate/app/futures-service.mjs";

const ethers=window.ethers,provider=provider114,$=id=>document.getElementById(id);
const fields=["action","side","size","leverage","amount","slippageBps"];
const inputs=()=>Object.fromEntries(fields.map(key=>[key,$(key).value.trim()]));
const tr=mountFuturesCopy(document);
const missing=()=>tr("미확보","Unavailable");
const format=(value,decimals=18,suffix="")=>metric(value,n=>ethers.formatUnits(n,decimals)+suffix,missing());
const mode=["ACTIVE","REDUCE_ONLY","HALTED"];
const priceActions=new Set(["open","increase","reduce","close","addMargin","removeMargin"]);
const exposureActions=new Set(["open","increase","removeMargin"]);
let profiles=[],journal,review,snapshot,revision=0,busy=false;
let statusText=()=>tr("서비스 상태 확인 중","Checking service status");
function status(text){
  statusText=text;
  $("status").removeAttribute("data-copy");
  $("status").textContent=text();
}
function actionBlocked(state,action){
  return !state || (priceActions.has(action) &&
    (!state.approved || state.price==null || state.price<=0n || state.mode==null || !mode[Number(state.mode)] || state.mode===2n ||
      (state.mode!==0n && exposureActions.has(action))));
}
function updateControls(){
  for(const option of $("action").options) option.disabled=actionBlocked(snapshot,option.value);
  $("review").disabled=actionBlocked(snapshot,$("action").value);
}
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
  snapshot=undefined;
  render();
  updateControls();
  $("history").replaceChildren();
  $("result").textContent="";
  $("txHash").value="";
  $("risk").textContent=missing();$("riskResult").textContent="";$("riskHash").value="";$("verifyRisk").disabled=true;
}
for(const key of fields)$(key).addEventListener("input",clear);
for(const name of ["accountsChanged","chainChanged","disconnect"])provider?.on?.(name,reset);
function render(state){
  const usd=value=>format(value,18," USD");
  const open=state?.open===true;
  const side=state && (open ? state.isLong?"Long":"Short" : tr("열린 포지션 없음","No open position"));
  const metrics={
    marketState:state && mode[Number(state.mode)],markPrice:usd(state?.price),positionState:side,
    entry:usd(open?state.entry:undefined),margin:format(open?state.margin:undefined),
    leverageValue:format(open?state.leverage:undefined,4,"×"),maintenance:format(open?state.maintenance:undefined),
    liquidation:usd(open?state.liquidation:undefined),pnl:usd(open?state.pnl:undefined)
  };
  for(const [id,value] of Object.entries(metrics)) $(id).textContent=value??missing();
  $("position").textContent=state?[
    `${tr("수수료","Fee")} ${state.fee} bps · ${tr("지갑 담보","Wallet collateral")} ${format(state.balance)} · ${tr("승인","Allowance")} ${format(state.allowance)}`,
    `${tr("가용/출금 가능","Available / withdrawable")} ${format(state.available)} · ${tr("잠금","Locked")} ${format(state.locked)}`,
    open?`${tr("규모","Notional")} ${usd(state.size)} · ${tr("미정산 Funding","Unsettled funding")} ${format(state.funding)} · ${tr("현 포지션 누적 인식 Funding","Recognized position funding")} ${format(state.recognizedFunding)}`:""
  ].filter(Boolean).join("\n"):"";
}
function renderRisk(state){
  const yes=(value)=>value?tr("충족","Met"):tr("미충족","Not met");
  $("risk").textContent=[
    `${tr("유지 증거금","Maintenance margin")} ${format(state.maintenance)} · ${tr("추정 청산 심사 자본","Estimated liquidation equity")} ${format(state.equity)} · ${state.equity==null?tr("위험 확인 불가","Risk unavailable"):state.equity<=state.maintenance?tr("청산 기준 도달","Liquidation threshold reached"):tr("유지 증거금 충족","Maintenance margin met")}`,
    `${tr("보험 준비금","Insurance reserve")} ${format(state.insurance)} · ${tr("누적 충당","Covered")} ${format(state.covered)} · ${tr("잔여 부실채무","Residual bad debt")} ${format(state.debt)}`,
    `${tr("Vault 실잔액","Vault balance")} ${format(state.cash)} · ${tr("사용자 총장부","Accounted user assets")} ${format(state.accounted)} · ${tr("Funding 준비금","Funding reserve")} ${format(state.pool)} · Treasury ${format(state.treasury)}`,
    `${tr("실잔액 충당","Backing")} ${yes(state.backed)} · ${tr("지급능력","Solvency")} ${yes(state.solvent)}`,
    `${tr("ADL 비상 조건","ADL emergency conditions")} ${yes(state.adl)} · ${tr("포지션 위험","Position risk")} ${state.adlCandidate?tr("수익 포지션 · 실행 후보 가능","Profitable position · potential candidate"):state.adl&&state.open&&state.pnl==null?tr("가격 확인 불가","Price unavailable"):tr("후보 조건 미충족","Candidate conditions not met")} · ${tr("1회 최대 축소","Maximum reduction per action")} ${state.cap} bps`
  ].join("\n");
}
window.addEventListener("lqc:localechange",()=>{
  $("status").textContent=statusText();
  render(snapshot);
  if(snapshot)renderRisk(snapshot);else $("risk").textContent=missing();
});
render();
$("risk").textContent=missing();
$('action').addEventListener("change",()=>{clear();updateControls();});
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
  catch(error){status(()=>error.code===4001?tr("지갑에서 요청을 거부했습니다.","Wallet request rejected."):tr(error.message,"The request could not be verified."));}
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
        if(current===revision){snapshot=latest;render(latest);renderRisk(latest);updateControls();}
      }
    });
    item.append(button);$("history").append(item);
  }
}
async function refresh(){
  const current=revision;
  const state=await futuresRisk(provider,profile(),ethers);
  if(current!==revision)return;
  snapshot=state;
  render(state);renderRisk(state);showHistory(state,current);updateControls();
  $("verifyRisk").disabled=false;
  $("controls").disabled=false;
  status(()=>state.price==null?tr("가격 미확보 · 가격이 필요한 주문 비활성","Price unavailable · orders requiring a price are disabled"):tr("시장·Vault·지갑 조회 완료","Market, Vault and wallet read complete"));
}
$("market").onchange=()=>{reset();run(refresh);};
$("connect").onclick=()=>run(async()=>{reset();await provider.request({method:"eth_requestAccounts"});await refresh();});
$("review").onclick=()=>run(async()=>{
  const current=revision,input=inputs();
  if(actionBlocked(snapshot,input.action))return;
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
  if(!review||actionBlocked(snapshot,$("action").value))return;
  const current=revision,draft=review;
  clear();
  try{await submitFutures(provider,profile(),draft,journal,ethers);}
  finally{if(current===revision)showHistory(draft.state,current);}
});
try{
  const response=await fetch("./futures-deployment.json");
  if(!response.ok)throw Error("Deployment configuration unavailable");
  const config=await response.json();
  if(config.status!=="READY"){
    status(()=>tr("시장 차단 · 검토된 배포와 공식 Dual Oracle 검증 필요","Market blocked · reviewed deployment and official Dual Oracle verification required"));
  }else if(!provider){
    status(()=>tr("브라우저 지갑을 연결하세요.","Connect a browser wallet."));
  }else if(!Array.isArray(config.markets)||!config.markets.length){
    status(()=>tr("지원 시장이 없습니다.","No supported markets."));
  }else{
    profiles=config.markets;
    $("market").replaceChildren(...profiles.map((market,index)=>new Option(market.label,index)));
    journal=createSolverJournal(localStorage,navigator.locks,ethers);
    $("market").disabled=false;
    $("connect").disabled=false;
    status(()=>tr("지갑을 연결하여 시장을 조회하세요.","Connect your wallet to read the market."));
  }
}catch(error){status(()=>tr("배포 구성 미확보","Deployment configuration unavailable"));}
document.documentElement.dataset.futuresReady="true";
