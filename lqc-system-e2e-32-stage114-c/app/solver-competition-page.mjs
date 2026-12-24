import {searchFinalizedTransaction,recoveryMessage} from './transaction-recovery.mjs';
import {mountSolverTrade} from "./solver-trade-page.mjs";
import {guardWallet} from "../../lqc-system-e2e-32-stage114-a/app/wallet-guard.mjs";
const provider114=guardWallet(window.ethereum,"intent",()=>window.ethers);
import { recoveryAnchor } from "../../lqc-system-e2e-32-stage107-candidate/app/solver-autorecovery.mjs";
import { createSolverJournal, inspectTrackedOrder, journalScope } from "../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs";
import { prepareCompetitionOrder, submitCompetitionOrder } from "../../lqc-system-e2e-32-stage107-candidate/app/solver-order-create.mjs";
import { readSettlementResult, settlementDisplay } from "../../lqc-system-e2e-32-stage107-candidate/app/settlement-result.mjs";
import { competitionActions, submitCompetitionAction } from "../../lqc-system-e2e-32-stage107-candidate/app/solver-recovery.mjs";
import { inspectCompetition, reviewCompetitionWinner, signCompetitionWinner } from "../../lqc-system-e2e-32-stage107-candidate/app/solver-competition.mjs";

const $ = id => document.getElementById(id);
let profile, listing, accepted, submitted, openReview, signedOrder, journal, solverTrade;
let busy = false;
let revision = 0;
const statuses = {OPEN:"견적 접수 중",AWAITING_SELECTION:"선정 대기",SELECTED:"선정 완료",
  CANCELLED:"취소",EXPIRED:"만료",SETTLED:"정산 기록 있음",NONCE_USED:"nonce 사용됨"};
function clearReview() {
  ++revision;
  accepted = undefined;
  $("sign").disabled = true;
  $("details").textContent = "";
  $("export").hidden = true;
  $("envelope").value = "";
  $("settlementPanel").hidden = true;
  $("settlementStatus").textContent = "";
  $("settlementHash").value = "";
  signedOrder = undefined;
}
function reset() {
  clearReview();
  solverTrade?.refresh(null);
  listing = undefined;
  $("review").disabled = true;
  $("bids").replaceChildren();
  updateRecoveryButtons();
}
$("requestId").addEventListener("input",reset);
function resetWalletContext() {
  clearOpenReview();
  submitted = undefined;
  $("orderHistory").replaceChildren();
  $("recoverHash").value = "";
  $("journalStatus").textContent = "";
  $("recoveryStatus").textContent = "";
  reset();
}
provider114?.on?.("accountsChanged",resetWalletContext);
provider114?.on?.("chainChanged",resetWalletContext);
provider114?.on?.("disconnect",resetWalletContext);
try {
  const response = await fetch("../../lqc-system-e2e-32-stage114-a/app/signed-intent-deployment.json",{cache:"no-store"});
  if (!response.ok) throw Error("배포 구성을 읽을 수 없습니다.");
  profile = await response.json();
  if (profile.status !== "READY") throw Error(profile.reason || "경쟁 배포 구성 BLOCKED");
  if (!provider114 || !window.ethers || !window.LQCRouterSDK) throw Error("호환 지갑과 SDK가 필요합니다.");
  journal = createSolverJournal(window.localStorage, navigator.locks, window.ethers);
  solverTrade=mountSolverTrade(document,provider114,profile,journal,window.ethers);
  $("read").disabled = false;
  $("restoreHistory").disabled = false;
  $("newOrder").disabled = false;
  $("status").textContent = "요청 ID로 견적을 조회하세요.";
  await renderHistory().catch(() => {});
} catch (error) { $("status").textContent = error.message; }

async function perform(operation) {
  if (busy) return;
  busy = true;
  try { await operation(); }
  catch (error) {
    updateRecoveryButtons();
    $("status").textContent = error.code === 4001 ? "지갑에서 요청을 거부했습니다." : error.message;
  }
  finally { busy = false; }
}
async function loadCompetition() {
  reset();
  const current = revision;
  const result = await inspectCompetition(provider114,profile,$("requestId").value.trim(),window.ethers);
  if (current !== revision) return;
  listing = result;
  solverTrade?.refresh(result);
  $("status").textContent = (statuses[result.phase] ?? result.phase)
    + (result.retryFor !== window.ethers.ZeroHash ? ` / 새 요청 ${result.retryFor}` : "");
  for (const bid of result.bids) {
    const line = document.createElement("li");
    const isWinner = result.selected?.order.selectedSolver.toLowerCase() === bid.solver.toLowerCase();
    line.textContent = `${bid.solver} · 보장량 ${window.ethers.formatUnits(bid.guaranteedOut,result.outDecimals)} · 만료 ${bid.expiry} · ${bid.status}${isWinner ? " · 선정" : ""}`;
    $("bids").append(line);
  }
  $("review").disabled = result.phase !== "SELECTED";
  updateRecoveryButtons();
}
$("read").addEventListener("click",() => perform(loadCompetition));
$("review").addEventListener("click",() => perform(async () => {
  if (!listing) return;
  await provider114.request({method:"eth_requestAccounts"});
  const id = $("requestId").value.trim();
  clearReview();
  const current = revision;
  const result = await reviewCompetitionWinner(provider114,profile,id,window.LQCRouterSDK,window.ethers);
  if (current !== revision) return;
  accepted = result;
  const {order,route} = result.reviewed;
  const quote = result.result.selected.quote;
  $("details").textContent = [
    `Solver ${order.selectedSolver}`,`Adapter ${order.adapter}`,`경로 ${quote.path.join(" → ")}`,
    `입력 ${window.ethers.formatUnits(route.amountIn,result.result.inDecimals)}`,
    `예상 수령 ${window.ethers.formatUnits(quote.estimated,result.result.outDecimals)}`,
    `Solver 수수료 ${window.ethers.formatUnits(quote.solverFee,result.result.outDecimals)}`,
    `Pool 수수료 ${quote.poolFeeBps === null ? "조회 불가" : quote.poolFeeBps+" bps / 구간"} · 가스 별도`,
    `예상가 대비 최소 수령 허용차 ${window.ethers.formatUnits(quote.slippageBps,2)}%`,
    `최소 수령 ${window.ethers.formatUnits(route.amountOutMinimum,result.result.outDecimals)}`,
    `수령인 ${route.recipient}`,`견적 만료 ${order.quoteExpiry} / 주문 만료 ${route.deadline}`,
    `nonce ${order.nonce} / digest ${route.intentHash}`
  ].join("\n");
  $("sign").disabled = false;
}));
$("sign").addEventListener("click",() => perform(async () => {
  if (!accepted) return;
  const current = revision;
  $("sign").disabled = true;
  const anchor = await recoveryAnchor(provider114);
  const signed = await signCompetitionWinner(provider114,profile,accepted,window.LQCRouterSDK,window.ethers);
  if (current !== revision) return;
  const scope = await currentScope();
  if (current !== revision) return;
  await journal.trackSigned(scope,accepted.result.requestId,signed,anchor);
  if (current !== revision) return;
  $("envelope").value = JSON.stringify(signed,(_,v)=>typeof v==="bigint"?v.toString():v,2);
  $("export").hidden = false;
  signedOrder = {envelope:signed, profile:accepted.context.profile, decimals:accepted.result.outDecimals};
  $("settlementPanel").hidden = false;
  $("status").textContent = "선정된 주문의 서명이 준비됐습니다.";
  await renderHistory();
}));

function updateRecoveryButtons() {
  const actions = listing ? competitionActions(listing, window.ethers) : {};
  $("cancelCompetition").disabled = Boolean(submitted) || !actions.cancel;
  $("retryCompetition").disabled = Boolean(submitted) || !actions.retry;
  $("retryClose").disabled = $("retryCompetition").disabled;
  $("checkRecovery").hidden = !submitted;
  $("submitOpen").disabled = Boolean(submitted) || !openReview;
  $("review").disabled = Boolean(submitted) || listing?.phase !== "SELECTED";
}

function recover(action) {
  return perform(async () => {
    if (!listing || submitted) return;
    const id = listing.requestId;
    const close = $("retryClose").value.trim();
    reset();
    const current = revision;
    await provider114.request({ method: "eth_requestAccounts" });
    if (current !== revision) throw Error("요청이 변경되었습니다. 다시 조회하세요.");
    const result = await submitCompetitionAction(provider114, profile, id, action, close, window.ethers, dispatchTracked);
    if (current !== revision) return;
    submitted = result;
    $("recoveryStatus").textContent = `제출됨 · 확정 대기 · ${submitted.hash}`;
    updateRecoveryButtons();
  });
}

$("cancelCompetition").addEventListener("click", () => recover("cancel"));
$("retryCompetition").addEventListener("click", () => recover("retry"));
$("checkRecovery").addEventListener("click", () => perform(async () => {
  if (!submitted) return;
  const current = revision;
  const active = submitted;
  const scope = await currentScope();
  const row = journal.read(scope).find(entry=>entry.hash===active.hash);
  if (!row) throw Error("Submitted order is missing from history");
  const result = await inspectTrackedOrder(provider114,profile,row,undefined,window.ethers);
  if (current !== revision || active !== submitted || (await currentScope()).key !== scope.key) return;
  if (result.walletNonce || ["CONFIRMED","CANCELLED","FAILED"].includes(result.status))
    await journal.update(scope,row.id,{walletNonce:result.walletNonce ?? row.walletNonce,
      finalized:["CONFIRMED","CANCELLED","FAILED"].includes(result.status)});
  if (current !== revision || active !== submitted) return;
  if (result.status === "PENDING") return;
  const opened = submitted.action === "open" && result.status === "CONFIRMED";
  $("recoveryStatus").textContent = opened ? "경쟁 요청 생성 확정" : result.status === "FAILED" ? "거래 실패" :
    result.next ? `재경쟁 요청 확정 · ${result.next}` : "경쟁 요청 취소 확정";
  const newId = opened ? submitted.requestId :
    $("requestId").value.trim() === submitted.requestId ? result.next : undefined;
  if (newId) $("requestId").value = newId;
  submitted = undefined;
  reset();
  if (newId) await loadCompetition();
  await renderHistory();
}));

const inputFields = ["tokenIn","tokenOut","recipient","nonce","amountIn","minimum","close","deadline"];
const orderInput = () => Object.fromEntries(inputFields.map(key => [key,$(key).value.trim()]));
function clearOpenReview() {
  openReview = undefined;
  $("submitOpen").disabled = true;
  $("openDetails").textContent = "";
}
for (const key of inputFields) $(key).addEventListener("input",clearOpenReview);
$("reviewOpen").addEventListener("click",() => perform(async () => {
  if (submitted) return;
  await provider114.request({method:"eth_requestAccounts"});
  const input = orderInput();
  const current = revision;
  const result = await prepareCompetitionOrder(provider114,profile,input,window.ethers);
  if (current !== revision || JSON.stringify(input) !== JSON.stringify(orderInput())) return;
  openReview = result;
  $("openDetails").textContent = [
    `체인 ${result.chainId} / 지갑 ${result.tx.from}`, `요청 ID ${result.requestId}`,
    `입력 ${input.amountIn} · ${input.tokenIn}`, `최소 수령 ${input.minimum} · ${input.tokenOut}`,
    `수령인 ${input.recipient}`, `nonce ${input.nonce} · 접수 마감 ${input.close} · 주문 만료 ${input.deadline}`
  ].join("\n");
  updateRecoveryButtons();
}));
$("submitOpen").addEventListener("click",() => perform(async () => {
  if (!openReview || submitted) return;
  const review = openReview;
  clearOpenReview();
  const current = revision;
  const result = await submitCompetitionOrder(provider114,profile,orderInput(),review,window.ethers,dispatchTracked);
  if (current !== revision) return;
  submitted = result;
  $("recoveryStatus").textContent = `제출됨 · 확정 대기 · ${submitted.hash}`;
  updateRecoveryButtons();
}));
$("checkSettlement").addEventListener("click",() => perform(async () => {
  if (!signedOrder) return;
  const current = revision;
  $("settlementStatus").textContent = "";
  const hash = $("settlementHash").value.trim();
  const result = await readSettlementResult(provider114,signedOrder.profile,signedOrder.envelope,hash,window.ethers);
  if (current === revision && hash === $("settlementHash").value.trim()) {
    const scope = await currentScope();
    const row = journal.read(scope).find(row=>row.kind==="settlement" && row.digest===signedOrder?.envelope.digest);
    if (row) await journal.update(scope,row.id,{hash});
    if (current === revision) $("settlementStatus").textContent = settlementDisplay(result,signedOrder.decimals,window.ethers);
  }
}));
$("settlementHash").addEventListener("input",() => { $("settlementStatus").textContent = ""; });


const historyLabels = {
  SUBMISSION_UNKNOWN:"제출 대기 · 지갑 결과 미확인", PENDING:"제출 완료 · 확정 대기",
  CONFIRMED:"확정 완료", FAILED:"실패", CANCELLED:"취소", EXPIRED:"견적 만료",
  SEARCHING:"제출 미확인 · 다음 구간 확인 가능", SEARCH_LIMIT:"제출 미확인 · 자동 검색 범위 종료",
  AMBIGUOUS:"제출 미확인 · 복수 후보", REJECTED:"지갑 요청 거부", SIGNED:"서명 완료 · 실행 대기"
};
function currentScope() {
  return journalScope(provider114,profile,window.ethers);
}

async function dispatchTracked(draft, send) {
  const scope = await currentScope();
  try {
    const anchor = await recoveryAnchor(provider114);
    const pendingNonce=()=>provider114.request({method:"eth_getTransactionCount",params:[scope.wallet,"pending"]});
    draft.tx.nonce=await pendingNonce();
    return await journal.submit(scope,{...draft,anchor},async () => {
      if ((await currentScope()).key !== scope.key||BigInt(await pendingNonce())!==BigInt(draft.tx.nonce)) throw Error("Wallet or nonce changed before submission");
      return send();
    }, previous => inspectTrackedOrder(provider114,profile,previous,undefined,window.ethers));
  } finally {
    if (await currentScope().then(current=>current.key===scope.key,()=>false))
      await renderHistory().catch(()=>{});
  }
}

async function renderHistory() {
  const current = revision;
  const scope = await currentScope();
  if (current !== revision) return;
  $("orderHistory").replaceChildren();
  for (const row of [...journal.read(scope)].reverse()) {
    const line = document.createElement("li");
    const label = document.createElement("span");
    const button = document.createElement("button");
    label.textContent = `${row.requestId} · nonce ${row.nonce} · ${row.hash ? "제출 완료 · 상태 확인 필요" : "상태 확인 필요"} `;
    button.textContent = "온체인 상태 확인";
    button.addEventListener("click",()=>perform(async () => {
      if (current !== revision) return;
      label.textContent = "온체인 상태 확인 중";
      const override = $("recoverHash").value.trim();
      try {
        if ((await currentScope()).key !== scope.key) throw Error("Wallet changed before recovery");
        let hashCandidate=override;
        if(row.kind==='submission'&&!row.hash&&!override&&row.tx?.nonce&&row.anchor&&!row.rejected) {
          const found=await searchFinalizedTransaction((method,params)=>provider114.request({method,params}),row);
          if((await currentScope()).key!==scope.key||current!==revision) return;
          if(found.checkpoint) {
            await journal.update(scope,row.id,{recoveryScan:found.checkpoint});
            row.recoveryScan=found.checkpoint;
          }
          if(found.status!=='FOUND') {
            label.textContent=recoveryMessage[found.status]||found.status;
            return;
          }
          hashCandidate=found.hash;
        }
        const result = await inspectTrackedOrder(provider114,profile,row,hashCandidate,window.ethers);
        if (current !== revision || (await currentScope()).key !== scope.key) return;
        if (result.scan) {
          await journal.update(scope,row.id,{scan:result.scan});
          row.scan = result.scan;
        }
        if (result.hash) {
          const {hash,walletNonce} = result;
          const hashField = row.kind==="submission" && row.hash && row.hash!==hash ? "replacementHash" : "hash";
          const fields = {[hashField]:hash,finalized:["CONFIRMED","CANCELLED","FAILED"].includes(result.status)};
          if (walletNonce) fields.walletNonce = walletNonce;
          await journal.update(scope,row.id,fields);
          Object.assign(row,fields);
        }
        if (current !== revision) return;
        const state = row.kind==="settlement" && result.status==="CONFIRMED"
          ? settlementDisplay(result,result.decimals,window.ethers) : historyLabels[result.status];
        label.textContent = `${row.requestId} · ${state}${result.phase ? " · "+(statuses[result.phase] ?? result.phase) : ""} `;
        if (override === $("recoverHash").value.trim()) $("recoverHash").value = "";
        const open = document.createElement("button");
        open.textContent = "경쟁 조회";
        open.addEventListener("click",()=>perform(async () => {
          if ((await currentScope()).key !== scope.key) return;
          $("requestId").value = result.next ?? row.requestId;
          await loadCompetition();
        }));
        line.replaceChildren(label,button,open);
      } catch (error) {
        label.textContent = "온체인 상태를 확인할 수 없습니다.";
        throw error;
      }
    }));
    line.append(label,button);
    $("orderHistory").append(line);
  }
  $("journalStatus").textContent = "연결된 지갑의 기록입니다. 표시 상태는 온체인 확인 후 갱신됩니다.";
}
$("restoreHistory").addEventListener("click",()=>perform(async () => {
  await provider114.request({method:"eth_requestAccounts"});
  await renderHistory();
}));
