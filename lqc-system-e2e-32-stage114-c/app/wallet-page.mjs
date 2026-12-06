import {mountStablecoinView} from "../../assets/stablecoin-view.mjs";
import {mountGaslessCosts} from "../../assets/gasless-costs.mjs";
import {mountOneAccount} from "./one-account.mjs";
import {mountCopy} from "../../lqc-system-e2e-32-stage114-d/app/launchpad-copy.mjs";
import {readWalletSession} from "./wallet-status.mjs";
import {readWalletAssets} from "./wallet-assets.mjs";

const copy={
  readOnly:["읽기 전용","Read only"], connection:["지갑 연결","Wallet connection"],
  provider:["지갑 선택","Select wallet"], connectWallet:["지갑 연결","Connect wallet"],
  refreshWallet:["새로고침","Refresh"], target:["대상 네트워크","Target network"],
  actual:["실제 연결 네트워크","Connected network"], account:["연결 계정","Connected account"],
  assets:["검토된 자산","Reviewed assets"], valuation:["자산 평가액 미확보 · 확인된 가격 출처가 없습니다.","Asset valuation unavailable · no verified price source."],
  defi:["서비스별 DeFi 자산","DeFi assets by service"], futuresMargin:["Futures 증거금","Futures margin"], futuresBlocked:["시장 차단","Market blocked"],
  lendingPositions:["Lending 예치·부채","Lending supply and debt"], serviceRead:["서비스 화면에서 조회","Read in the service"],
  rewards:["검증된 보상","Verified rewards"], rewardUnlinked:["검증 출처 미연결","Verified source unlinked"],
  noHistorySource:["이 화면에 연결된 검증 거래 기록 출처가 없습니다.","No verified transaction history source is linked to this view."],
  noProvider:["호환 지갑을 찾지 못했습니다.","No compatible wallet found."],
  disconnected:["지갑 미연결","Wallet disconnected"], wrongNetwork:["대상 네트워크와 불일치","Network mismatch"],
  failed:["조회 실패","Read failed"], loading:["조회 중","Reading"], connected:["지갑 연결 확인","Wallet connected"],
  denied:["지갑에서 연결 요청을 거부했습니다.","Wallet connection request rejected."],
  unknown:["미확보","Unavailable"], injected:["브라우저 지갑","Browser wallet"], chainId:["체인 ID","Chain ID"],
};
const t=mountCopy(document,copy);
const $=id=>document.getElementById(id);
const config=window.LQC_FLOW_CONFIG;
const ethers=window.ethers;
const providers=[];
let active,version=0;
let state={key:"noProvider"};

const rows=config.tokens.map(token=>{
  const row=document.createElement("div");
  const name=document.createElement("dt");
  const value=document.createElement("dd");
  name.textContent=token.displaySymbol??token.symbol;
  row.append(name,value);
  $("assets").append(row);
  return value;
});
function render(){
  $("wallet-status").textContent=t(state.key);
  $("target").textContent=config.chainName+" ("+config.chainId+")";
  $("actual").textContent=state.chainId==null?t("unknown"):
    state.chainId===BigInt(config.chainId)?config.chainName+" ("+state.chainId+")":t("chainId")+" "+state.chainId;
  $("account").textContent=state.account??t("disconnected");
  $("connect").disabled=!active||state.key==="loading";
  $("refresh").disabled=!active||state.key==="loading";
  const reason=state.key==="noProvider"?"disconnected":state.key==="connected"?"failed":state.key==="denied"?"disconnected":state.key;
  rows.forEach((row,i)=>{row.textContent=state.balances?.[i]??t(reason);});
}
export function getWalletContext() {
  return state.key==="connected"?{provider:active,account:state.account,chainId:state.chainId}:undefined;
}
const panel=document.querySelector("[data-one-account]");
if(panel)mountOneAccount(panel,()=>({status:state.key,wallet:state.account,chainId:state.chainId}),
  config.chainId);
const gaslessPanel=document.querySelector("[data-gasless-costs]");
if(gaslessPanel)mountGaslessCosts(gaslessPanel,()=>({wallet:state.account,chainId:state.chainId,trade:""}),"lqc:walletstate");
const stablecoinPanel=document.querySelector("[data-stablecoin]");
if(stablecoinPanel)mountStablecoinView(stablecoinPanel,
  ()=>({wallet:state.account,chainId:state.chainId}),"lqc:walletstate");
function update(next){
  state=next;
  render();
  window.dispatchEvent(new Event("lqc:walletstate"));
}
async function refresh(connect=false){
  if(!active)return;
  const selected=active;
  const revision=++version;
  update({key:"loading"});
  let context={};
  try{
    if(connect)await selected.request({method:"eth_requestAccounts"});
    const session=await readWalletSession(selected);
    if(revision!==version)return;
    context={chainId:session.chainId,account:session.account?ethers.getAddress(session.account):undefined};
    if(!context.account){
      update({key:"disconnected",...context});
    }else if(session.chainId!==BigInt(config.chainId)){
      update({key:"wrongNetwork",...context});
    }else{
      const balances=await readWalletAssets(selected,session,config,ethers);
      if(revision===version)update({key:"connected",...context,balances});
    }
  }catch(error){
    if(revision!==version)return;
    // Failed snapshots can no longer establish the account or chain context.
    const key=Number(error?.code)===4001?"denied":Number(error?.code)===4900?"disconnected":"failed";
    update({key});
  }
}
function discover(provider,name){
  if(typeof provider?.request!=="function"||providers.some(row=>row.provider===provider))return;
  const index=providers.length;
  providers.push({provider});
  $("provider").add(new Option(typeof name==="string"&&name.trim()?name:t("injected"),String(index)));
  $("provider-label").hidden=providers.length<2;
  for(const event of ["accountsChanged","chainChanged"]){
    provider.on?.(event,()=>{if(active===provider)void refresh();});
  }
  provider.on?.("disconnect",()=>{
    if(active!==provider)return;
    ++version;
    update({key:"disconnected"});
  });
  if(!active){
    active=provider;
    void refresh();
  }
}
$("provider").addEventListener("change",()=>{
  active=providers[Number($("provider").value)].provider;
  void refresh();
});
$("connect").addEventListener("click",()=>void refresh(true));
$("refresh").addEventListener("click",()=>void refresh());
window.addEventListener("lqc:localechange",render);
render();
window.addEventListener("eip6963:announceProvider",event=>discover(event.detail?.provider,event.detail?.info?.name));
window.dispatchEvent(new Event("eip6963:requestProvider"));
discover(window.ethereum);
document.documentElement.dataset.walletReady="true";
