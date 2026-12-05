import {withRecoveryAnchor,reconcileJournalEntry,recoveryMessage} from './transaction-recovery.mjs';
import {guardWallet} from "../../lqc-system-e2e-32-stage114-a/app/wallet-guard.mjs";
import {createSolverJournal} from "../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs";
import {readStaking,reviewStaking,submitStaking,verifyStakingReceipt} from "../../lqc-system-e2e-32-stage107-candidate/app/staking-service.mjs";

const $=id=>document.getElementById(id);
const provider=guardWallet(window.ethereum,"staking",()=>window.ethers);
const ethers=window.ethers;
let profile,journal,review,epoch=0,busy=false;
function clearReview(){
  review=undefined;
  $("preview").textContent="";
  $("send").disabled=true;
}
function reset(){
  epoch++;
  clearReview();
  $("controls").disabled=true;
  $("history").replaceChildren();
  for(const id of ["principal","rewards","result"])$(id).textContent="";
  $("txHash").value="";
}
for(const event of ["accountsChanged","chainChanged","disconnect"])provider?.on?.(event,reset);
for(const id of ["action","amount"])$(id).addEventListener("input",clearReview);
async function run(callback){
  if(busy)return;
  busy=true;
  $("controls").setAttribute("aria-busy","true");
  try{await callback();}
  catch(error){$("status").textContent=error.code===4001?"지갑에서 요청을 거부했습니다.":error.message;}
  finally{busy=false;$("controls").setAttribute("aria-busy","false");}
}
function render(state){
  const f=value=>ethers.formatUnits(value,state.decimals);
  $("principal").textContent=[
    `체인 ${state.scope.chainId} · ${state.scope.wallet}`,
    `토큰 ${profile.token} · 잔액 ${f(state.walletBalance)} · 승인 ${f(state.allowance)}`,
    `활성 원금 ${f(state.active)} · 회수 대기 원금 ${f(state.pending)}`,
    `락업 만료 ${state.lockUntil||"없음"} · 원금 수령 가능 시각 ${state.availableAt||"없음"} (Unix 초)`,
    `기본 대기 ${state.cooldown}초 · 신규 스테이킹 ${state.paused?"중지":"가능"} · 비상 회수 ${state.emergency?"활성":"비활성"}`,
    `Vault 실제 잔액 ${f(state.principalBalance)} · 원금 담보 ${state.principalBacked?"충족":"부족"}`
  ].join("\n");
  $("rewards").textContent=[
    `내 누적 미청구 보상 ${f(state.earned)} · 청구 ${state.earned>0n&&state.rewardBacked&&state.earned<=state.reserve?"가능":"불가"}`,
    `프로그램 총 재원 ${f(state.funded)} · 잔여 준비금 ${f(state.reserve)} · 지급 누계 ${f(state.claimed)}`,
    `Rewards 실제 잔액 ${f(state.programBalance)} · 준비금 담보 ${state.rewardBacked?"충족":"부족"}`,
    `보상 속도 ${f(state.rate)}/초 · 종료 ${state.finish} (Unix 초) · 신규 재원 ${state.fundingPaused?"중지":"가능"}`,
    `프로그램 한도 ${f(state.budget)} · 최대 보상 속도 ${f(state.rateCap)}/초 · 최대 기간 ${state.durationCap}초`
  ].join("\n");
}
function recent(scope,current){
  $("history").replaceChildren();
  for(const row of [...journal.read(scope)].reverse()){
    const line=document.createElement("li");
    const button=document.createElement("button");
    line.textContent=`${row.action} · nonce ${row.nonce} · ${row.hash??"전송 결과 미확인"} `;
    button.textContent="온체인 확인";
    button.addEventListener("click",()=>run(async()=>{
      $("result").textContent="";
      const verified=await reconcileJournalEntry({rpc:(method,params)=>provider.request({method,params}),journal,scope,row,
        providedHash:$("txHash").value.trim()||undefined,verify:hash=>verifyStakingReceipt(provider,profile,row,ethers,hash)});
      if(current!==epoch)return;
      if(["CONFIRMED","FAILED"].includes(verified.status))row.hash=verified.hash;
      $("result").textContent={CONFIRMED:"거래 완료 · 영수증과 장부 일치",FAILED:"거래 실패",PENDING:"확정 대기",
        UNKNOWN:"전송 결과 미확인",REJECTED:"지갑 요청 거부"}[verified.status] ?? recoveryMessage[verified.status] ?? verified.status;
      if(verified.status==="CONFIRMED"){
        const state=await readStaking(provider,profile,ethers);
        if(current===epoch)render(state);
      }
    }));
    line.append(button);
    $("history").append(line);
  }
}
$("connect").addEventListener("click",()=>run(async()=>{
  await provider.request({method:"eth_requestAccounts"});
  const current=epoch;
  const state=await readStaking(provider,profile,ethers);
  if(current!==epoch)return;
  render(state);
  recent(state.scope,current);
  $("controls").disabled=false;
  $("status").textContent="스테이킹 상태 확인 완료";
}));
$("review").addEventListener("click",()=>run(async()=>{
  clearReview();
  const current=epoch,action=$("action").value,input=$("amount").value.trim();
  const checked=await reviewStaking(provider,profile,action,input,ethers);
  if(current!==epoch || action!==$("action").value || input!==$("amount").value.trim())return;
  review=checked;
  $("preview").textContent=`작업 ${$("action").selectedOptions[0].textContent} · ${input}\n예상 네트워크 수수료 ${ethers.formatEther(checked.networkFee)}`;
  $("send").disabled=false;
}));
$("send").addEventListener("click",()=>run(async()=>{
  if(!review)return;
  const current=epoch,checked=review;
  clearReview();
  try{
    const result=await submitStaking(provider,profile,checked,journal,ethers);
    if(current===epoch)$("status").textContent=`제출됨 · 확정 대기 · ${result.hash}`;
  }finally{
    if(current===epoch)recent(checked.state.scope,current);
  }
}));
try{
  profile=await (await fetch("../../lqc-system-e2e-32-stage114-a/app/staking-deployment.json",{cache:"no-store"})).json();
  if(profile.status!=="READY")throw Error(profile.reason);
  if(!provider||!ethers)throw Error("호환 지갑이 필요합니다");
  journal=withRecoveryAnchor(createSolverJournal(localStorage,navigator.locks,ethers),(method,params)=>provider.request({method,params}));
  $("connect").disabled=false;
  $("status").textContent="지갑을 연결하세요.";
}catch(error){$("status").textContent=error.message;}
