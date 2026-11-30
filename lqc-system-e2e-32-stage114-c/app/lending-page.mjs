import {withRecoveryAnchor,reconcileJournalEntry,recoveryMessage} from './transaction-recovery.mjs';
import {guardWallet} from "../../lqc-system-e2e-32-stage114-a/app/wallet-guard.mjs";
import {createLendingLedger} from "../../lqc-system-e2e-32-stage107-candidate/app/lending-ledger.mjs";
import {createSolverJournal} from "../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs";
import {lendingScope,readLendingPosition,reviewLendingAction,submitLendingAction,verifyLendingReceipt}
  from "../../lqc-system-e2e-32-stage107-candidate/app/lending-service.mjs";

const $=id=>document.getElementById(id);
const provider=guardWallet(window.ethereum,"lending",()=>window.ethers);
const earn=new URLSearchParams(location.search).get("view")==="earn";
if (earn) {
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
  $("ledger").textContent="";
  $("ledgerStatus").textContent="";
  $("scanLedger").disabled=true;
  visibleMarket=undefined;
}
for (const event of ["accountsChanged","chainChanged","disconnect"]) provider?.on?.(event,invalidate);
for (const input of ["action","amount"]) $(input).addEventListener("input",clearReview);
async function run(work) {
  if (busy) return;
  busy=true;
  $("controls").setAttribute("aria-busy","true");
  try { await work(); }
  catch(error) { $("status").textContent=error.code===4001?"지갑에서 요청을 거부했습니다.":error.message; }
  finally {
    busy=false;
    $("controls").setAttribute("aria-busy","false");
  }
}
let latestState;
function renderPosition(state) {
  latestState=state;
  const {market,risk}=state;
  const debt=value=>fmt(value,market.debtDecimals);
  const collateral=value=>fmt(value,market.collateralDecimals);
  const ratio=risk?.collateralValue ? fmt(risk.debtValue*10000n/risk.collateralValue,2)+"%" : "—";
  const health=risk ? state.debt===0n?"부채 없음":fmt(risk.healthFactor,18) : "확인 불가";
  if (earn) {
    $("position").textContent=[
      `체인 ${state.scope.chainId} · ${state.scope.wallet}`,
      `공급 토큰 ${market.debtAsset} · 지갑 잔액 ${debt(state.debtBalance)} · 승인 ${debt(state.debtAllowance)}`,
      `현재 공급 청구액 ${debt(state.claim)} · 회수 가능 ${debt(state.withdrawable)}`,
      `시장 가용 현금 ${debt(state.cash)} · 장부 준비금 ${debt(state.reserves)} · 이용률 ${fmt(state.utilization*10000n/10n**27n,2)}%`,
      `공급 APR ${fmt(state.supplyRate*31536000n*10000n/10n**27n,2)}% · 현재 청구액 기준 7일 단순 예상 수익 ${debt(state.claim*state.supplyRate*604800n/10n**27n)}`,
      `공급 ${market.enabled?"가능":"중지"} · 회수는 현재 청구액과 시장 가용 현금 중 작은 금액까지`,
      `시장 부실채무 ${state.badDebtShares>0n?"있음":"없음"} · 누적 이자와 손실은 확정 장부에서 별도 표시`
    ].join("\n");
    return;
  }
  $("position").textContent=[
    `체인 ${state.scope.chainId} · ${state.scope.wallet}`,`대출 토큰 ${market.debtAsset} · 잔액 ${debt(state.debtBalance)} · 승인 ${debt(state.debtAllowance)}`,
    `담보 토큰 ${market.collateralAsset} · 잔액 ${collateral(state.collateralBalance)} · 승인 ${collateral(state.collateralAllowance)}`,
    `예치 청구액 ${debt(state.claim)} · 시장 가용 유동성 ${debt(state.cash)}`,
    `담보 ${collateral(state.collateral)} · 담보 가치 ${risk?fmt(risk.collateralValue,18):"조회 불가"}`,
    `현재 부채 ${debt(state.debt)} · 장부 반영 전 이자 ${debt(state.unbookedInterest)}`,
    `차입 가능 ${debt(state.borrowable)} · LTV ${ratio} / 최대 ${fmt(market.maxLtvBps,2)}%`,
    `Health Factor ${health} · 청산 기준 ${fmt(market.liquidationThresholdBps,2)}% · ${risk?(risk.liquidatable?"청산 가능":"청산 기준 미도달"):"Oracle 확인 불가"}`,
    `차입 APR ${fmt(state.borrowRate*31536000n*10000n/10n**27n,2)}% · 공급 APR ${fmt(state.supplyRate*31536000n*10000n/10n**27n,2)}%`
  ].join("\n");
}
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
  await provider.request({method:"eth_requestAccounts"});
  const current=revision, state=await readLendingPosition(provider,profile,window.ethers);
  if (current!==revision) return;
  renderPosition(state);
  visibleMarket=state.market;
  await renderHistory();
  if (current!==revision) return;
  $("controls").disabled=false;
  $("scanLedger").disabled=false;
  $("status").textContent=state.risk?"시장 준비 완료":"Oracle 확인 불가 · 차입과 부채가 있는 담보 회수 제한";
}));
$("review").addEventListener("click",()=>run(async ()=>{
  clearReview();
  const current=revision;
  const action=$("action").value;
  if (action==="withdrawAll" && latestState) $("amount").value=fmt(latestState.claim,latestState.market.debtDecimals);
  const amount=$("amount").value.trim();
  const reviewed=await reviewLendingAction(provider,profile,action,amount,window.ethers);
  if (current!==revision || $("action").value!==action || $("amount").value.trim()!==amount) return;
  review=reviewed;
  const {market}=review.state;
  $("preview").textContent=[
    `거래 수량 ${fmt(review.predictedTransfer,market[review.asset+"Decimals"])}`,
    `예상 네트워크 수수료 ${window.ethers.formatEther(review.networkFee)} (네이티브 토큰)`,
    `거래 후 예상 부채 ${fmt(review.afterDebt,market.debtDecimals)}`,
    `거래 후 담보 ${fmt(review.afterCollateral,market.collateralDecimals)} · Health Factor ${review.afterRisk?(review.afterDebt===0n?"부채 없음":fmt(review.afterRisk.healthFactor,18)):"확인 불가"}`,
    `현재 차입 APR ${fmt(review.aprBps,2)}% · 7일 단순 예상 이자 ${fmt(review.sevenDayInterest,market.debtDecimals)}`
  ].join("\n");
  $("send").disabled=false;
}));
$("send").addEventListener("click",()=>run(async ()=>{
  if (!review) return;
  const current=revision, order=review;
  clearReview();
  try {
    const result=await submitLendingAction(provider,profile,order,journal,window.ethers);
    if (current===revision) $("status").textContent=`제출됨 · 확정 대기 · ${result.hash}`;
  } finally {
    if (current===revision) await renderHistory().catch(()=>{});
  }
}));
try {
  profile=await (await fetch("../../lqc-system-e2e-32-stage114-a/app/lending-deployment.json",{cache:"no-store"})).json();
  if (profile.status!=="READY") throw Error(profile.reason);
  if (!provider || !window.ethers) throw Error("호환 지갑이 필요합니다");
  scanLedger=createLendingLedger(provider,profile,window.ethers);
  journal=withRecoveryAnchor(createSolverJournal(localStorage,navigator.locks,window.ethers),(method,params)=>provider.request({method,params}));
  $("connect").disabled=false;
  $("status").textContent="지갑을 연결하세요.";
} catch(error) { $("status").textContent=error.message; }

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
