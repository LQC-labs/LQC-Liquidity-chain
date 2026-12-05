import {mountCopy} from "../../lqc-system-e2e-32-stage114-d/app/launchpad-copy.mjs";
import {lendingCopy,isLendingActionDisabled,lendingMetrics} from "./lending-view.mjs";
import {withRecoveryAnchor,reconcileJournalEntry,recoveryMessage} from './transaction-recovery.mjs';
import {guardWallet} from "../../lqc-system-e2e-32-stage114-a/app/wallet-guard.mjs";
import {createLendingLedger} from "../../lqc-system-e2e-32-stage107-candidate/app/lending-ledger.mjs";
import {createSolverJournal} from "../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs";
import {lendingScope,readLendingPosition,reviewLendingAction,submitLendingAction,verifyLendingReceipt}
  from "../../lqc-system-e2e-32-stage107-candidate/app/lending-service.mjs";

const $=id=>document.getElementById(id);
const t=mountCopy(document,lendingCopy);
const tr=(ko,en)=>document.documentElement.lang==="en"?en:ko;
let statusKey="loading";
function status(key){
  statusKey=key;
  $("status").removeAttribute("data-copy");
  $("status").textContent=t(key);
}
const provider=guardWallet(window.ethereum,"lending",()=>window.ethers);
const earn=new URLSearchParams(location.search).get("view")==="earn";
$(earn?"earnView":"lendingView").setAttribute("aria-current","page");
if (earn) {
  $("earnEstimate").hidden=false;
  for (const row of document.querySelectorAll("[data-lending-only]")) row.hidden=true;
  $("title").textContent="LQC Supply Earn";
  for (const option of [...$("action").options])
    if (!["approveDebt","supply","withdraw","withdrawAll"].includes(option.value)) option.remove();
}
let profile,journal,review,scanLedger,visibleMarket,revision=0,busy=false;
const fmt=(value,decimals)=>window.ethers.formatUnits(value,Number(decimals));
function clearReview() {
  review=undefined;
  $("preview").textContent="";
  $("send").disabled=true;
}
function invalidate() {
  revision++;
  clearReview();
  $("controls").disabled=true;
  $("history").replaceChildren();
  $("txHash").value="";
  $("result").textContent="";
  $("position").textContent="";
  latestState=undefined;
  renderMetrics();
  status("refreshWallet");
  $("ledger").textContent="";
  $("ledgerStatus").textContent="";
  $("scanLedger").disabled=true;
  visibleMarket=undefined;
}
for (const event of ["accountsChanged","chainChanged","disconnect"]) provider?.on?.(event,invalidate);
for (const input of ["action","amount"]) $(input).addEventListener("input",()=>{
  clearReview();
  updateControls();
});
async function run(work) {
  if (busy) return;
  busy=true;
  $("controls").setAttribute("aria-busy","true");
  try { await work(); }
  catch(error) { status(error.code===4001?"walletRejected":"requestError"); }
  finally {
    busy=false;
    $("controls").setAttribute("aria-busy","false");
  }
}
let latestState;
function updateControls() {
  for (const option of $("action").options) option.disabled=isLendingActionDisabled(latestState,option.value);
  $("review").disabled=isLendingActionDisabled(latestState,$("action").value);
}
function renderMetrics() {
  for(const [id,value] of Object.entries(lendingMetrics(latestState,t,fmt))) $(id).textContent=value;
  updateControls();
}
function renderPosition(state) {
  latestState=state;
  renderMetrics();
  const {market,risk}=state;
  const debt=value=>fmt(value,market.debtDecimals);
  const collateral=value=>fmt(value,market.collateralDecimals);
  const details=[
    `${tr("체인","Chain")} ${state.scope.chainId} · ${state.scope.wallet}`,
    `${tr("공급·대출 토큰","Supply / debt token")} ${market.debtAsset} · ${tr("지갑 잔액","Wallet balance")} ${debt(state.debtBalance)} · ${tr("승인","Allowance")} ${debt(state.debtAllowance)}`
  ];
  if(earn) {
    details.push(
      `${tr("회수 가능","Withdrawable")} ${debt(state.withdrawable)} · ${tr("장부 준비금","Reserves")} ${debt(state.reserves)} · ${tr("이용률","Utilization")} ${fmt(state.utilization*10000n/10n**27n,2)}%`,
      market.enabled?tr("공급 가능","Supply enabled"):tr("공급 중지","Supply paused"),
      state.badDebtShares>0n?tr("시장 부실채무 있음","Market has bad debt"):tr("시장 부실채무 없음","No market bad debt")
    );
  } else {
    details.push(
      `${tr("담보 토큰","Collateral token")} ${market.collateralAsset} · ${tr("잔액","Balance")} ${collateral(state.collateralBalance)} · ${tr("승인","Allowance")} ${collateral(state.collateralAllowance)}`,
      `${tr("담보 가치","Collateral value")} ${risk?fmt(risk.collateralValue,18):t("oracleUnavailable")} · ${tr("장부 반영 전 이자","Unbooked interest")} ${debt(state.unbookedInterest)}`,
      `${tr("최대 LTV","Maximum LTV")} ${fmt(market.maxLtvBps,2)}% · ${tr("청산 기준","Liquidation threshold")} ${fmt(market.liquidationThresholdBps,2)}% · ${risk?(risk.liquidatable?tr("청산 가능","Liquidatable"):tr("청산 기준 미도달","Below liquidation threshold")):t("oracleUnavailable")}`
    );
  }
  $("position").textContent=details.join("\n");
}
window.addEventListener("lqc:localechange",()=>{
  $("status").textContent=t(statusKey);
  if(latestState) renderPosition(latestState); else renderMetrics();
});
renderMetrics();
async function renderHistory() {
  const current=revision;
  const scope=await lendingScope(provider,profile,window.ethers);
  if (current!==revision) return;
  $("history").replaceChildren();
  for (const row of [...journal.read(scope)].reverse()) {
    const line=document.createElement("li");
    const button=document.createElement("button");
    line.textContent=`${row.action} · nonce ${row.nonce} · ${row.hash??"전송 결과 미확인"} `;
    button.textContent="온체인 확인";
    button.addEventListener("click",()=>run(async ()=>{
      $("result").textContent="";
      const result=await reconcileJournalEntry({rpc:(method,params)=>provider.request({method,params}),journal,scope,row,
        providedHash:$("txHash").value.trim()||undefined,verify:hash=>verifyLendingReceipt(provider,profile,row,window.ethers,hash)});
      if (current!==revision) return;

      $("result").textContent={
        CONFIRMED: row.action==="withdrawAll" && result.remainingClaim!==0n?"회수 거래 확인 · 남은 공급 청구액이 있습니다.":row.action==="repayAll" && result.remainingDebt!==0n?
          "상환 거래 확인 · 실행 시점 이자 반영 후 잔여 부채가 있습니다.":"거래 완료 · 영수증과 장부 일치",
        FAILED:"거래 실패",PENDING:"확정 대기",UNKNOWN:"전송 결과 미확인",REJECTED:"지갑 요청 거부"
      }[result.status] ?? recoveryMessage[result.status] ?? result.status;
      $("txHash").value="";
      if (result.status==="CONFIRMED") {
        const state=await readLendingPosition(provider,profile,window.ethers);
        if (current===revision) {
          renderPosition(state);
          $("ledger").textContent="";
          $("ledgerStatus").textContent="거래 후 확정 장부를 다시 확인하세요.";
        }
      }
    }));
    line.append(button);
    $("history").append(line);
  }
}
$("connect").addEventListener("click",()=>run(async ()=>{
  invalidate();
  await provider.request({method:"eth_requestAccounts"});
  const current=revision, state=await readLendingPosition(provider,profile,window.ethers);
  if (current!==revision) return;
  renderPosition(state);
  visibleMarket=state.market;
  await renderHistory();
  if (current!==revision) return;
  $("controls").disabled=false;
  $("scanLedger").disabled=false;
  status(state.risk?"readTestnet":"readOracleMissing");
}));
$("review").addEventListener("click",()=>run(async ()=>{
  clearReview();
  const current=revision;
  const action=$("action").value;
  if(isLendingActionDisabled(latestState,action))return;
  if (action==="withdrawAll" && latestState) $("amount").value=fmt(latestState.claim,latestState.market.debtDecimals);
  const amount=$("amount").value.trim();
  const reviewed=await reviewLendingAction(provider,profile,action,amount,window.ethers);
  if (current!==revision || $("action").value!==action || $("amount").value.trim()!==amount) return;
  review=reviewed;
  const {market}=review.state;
  $("preview").textContent=[
    `${tr("거래 수량","Transaction amount")} ${fmt(review.predictedTransfer,market[review.asset+"Decimals"])}`,
    `${tr("예상 네트워크 수수료","Estimated network fee")} ${window.ethers.formatEther(review.networkFee)} (네이티브 토큰)`,
    `${tr("거래 후 예상 부채","Estimated debt after transaction")} ${fmt(review.afterDebt,market.debtDecimals)}`,
    `${tr("거래 후 담보","Collateral after transaction")} ${fmt(review.afterCollateral,market.collateralDecimals)} · Health Factor ${review.afterRisk?(review.afterDebt===0n?t("noDebt"):fmt(review.afterRisk.healthFactor,18)):t("oracleUnavailable")}`,
    `${tr("현재 차입 APR","Observed borrow APR")} ${fmt(review.aprBps,2)}% · ${tr("7일 단순 예상 이자","Simple estimated interest · 7 days")} ${fmt(review.sevenDayInterest,market.debtDecimals)}`
  ].join("\n");
  $("send").disabled=false;
}));
$("send").addEventListener("click",()=>run(async ()=>{
  if (!review || isLendingActionDisabled(latestState,review.action)) return;
  const current=revision, order=review;
  clearReview();
  try {
    const result=await submitLendingAction(provider,profile,order,journal,window.ethers);
    if (current===revision) $("result").textContent=`${tr("제출됨 · 확정 대기","Submitted · awaiting finality")} · ${result.hash}`;
  } finally {
    if (current===revision) await renderHistory().catch(()=>{});
  }
}));
try {
  const response=await fetch("../../lqc-system-e2e-32-stage114-a/app/lending-deployment.json",{cache:"no-store"});
  if(!response.ok)throw Error("Configuration unavailable");
  profile=await response.json();
  if (profile.status!=="READY") status("configBlocked");
  else if (!provider || !window.ethers) status("noWallet");
  else {
    scanLedger=createLendingLedger(provider,profile,window.ethers);
    journal=withRecoveryAnchor(createSolverJournal(localStorage,navigator.locks,window.ethers),(method,params)=>provider.request({method,params}));
    $("connect").disabled=false;
    status("connectTestnet");
  }
} catch(error) { status("configUnavailable"); }
document.documentElement.dataset.lendingReady="true";

$("scanLedger").addEventListener("click",()=>run(async ()=>{
  const current=revision;
  $("ledger").textContent="";
  $("ledgerStatus").textContent="블록과 영수증 확인 중";
  try {
    const output=await scanLedger();
    if (current!==revision) return;
    $("ledgerStatus").textContent=`확인 구간 ${output.last} / 확정 블록 ${output.target}`;
    if (output.status!=="VERIFIED") return;
    const {ledger:l,totals:t}=output;
    const d=value=>fmt(value,visibleMarket.debtDecimals);
    $("ledger").textContent=[
      `확정 블록 ${output.last} · 지갑 RPC의 로그·영수증·장부 일치`,
      `예치 원금 유입 ${d(l.supplied)} · 인출액 ${d(l.withdrawn)} · 현재 공급 청구액 ${d(t.claim)}`,
      `누적 공급 이자 ${d(t.supplyInterest)} · 공급 손실 ${d(l.supplyLoss)}`,
      `종료 공급 포지션 순현금 손익 ${d(l.closedSupplyCash)} · 실현 이자 별도 배분 미기록`,
      `차입 원금 누계 ${d(l.borrowed)} · 누적 차입 이자 ${d(t.borrowInterest)} · 직접 상환액 ${d(l.repaid)}`,
      `잔여 부채 ${d(t.debt)} · 잔여 부실채무 ${d(t.badDebt)}`,
      `청산 상환 ${d(l.liquidationRepaid)} · 준비금 충당 ${d(l.reserveCovered)} · 재자본화 ${d(l.recapitalized)} · 상각 ${d(l.writtenOff)}`,
      ...l.liquidations.map(row=>`청산 ${row.hash} · 상환 ${d(row.repaid)} · 담보 차감 ${fmt(row.seized,visibleMarket.collateralDecimals)}`)
    ].join("\n");
  } catch(error) {
    if (current===revision) $("ledgerStatus").textContent="장부 확인 불가 · "+error.message;
    throw error;
  }
}));
