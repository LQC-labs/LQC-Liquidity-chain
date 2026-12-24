import {getWalletContext} from "./wallet-page.mjs";
import {readLendingPosition} from "../../lqc-system-e2e-32-stage107-candidate/app/lending-service.mjs";
import {createLaunchpadParticipant} from "./launchpad-participant.mjs";
import serviceConfig from "../../lqc-system-e2e-32-stage114-a/app/service-config.mjs";

const $=id=>document.getElementById(id);
const ethers=window.ethers;
const tokens=window.LQC_FLOW_CONFIG.tokens;
const text={
  summary:["자산 평가","Asset valuation"], gross:["총평가액","Gross valuation"], net:["순자산","Net asset value"],
  unavailable:["미확보","Unavailable"], loading:["조회 중","Reading"], blocked:["시장 차단","Market blocked"],
  disconnected:["지갑 연결 확인 필요","Wallet connection required"], failed:["조회 실패","Read failed"],
  unlinked:["검증 출처 미연결","Verified source unlinked"], rewards:["검증된 보상","Verified rewards"],
  noAggregation:["확인된 가격과 공통 조회 기준이 필요합니다. 지갑 잔액, 예치 청구액, 담보, 증거금과 부채를 별도로 표시합니다.","Verified prices and a common snapshot are required. Wallet balances, supply claims, collateral, margin and debt are shown separately."],
  margin:["증거금","Margin"], position:["포지션","Position"], realized:["실현 손익","Realized PnL"], unrealized:["미실현 손익","Unrealized PnL"],
  claim:["예치 청구액","Supply claim"], collateral:["예치 담보","Posted collateral"], debt:["대출 부채","Outstanding debt"],
  noSales:["검토된 판매 목록 미등록","No reviewed sales configured"], read:["조회 완료","Read complete"],
  holding:["참여금","Contribution"], available:["청구 가능","Claimable"], allocated:["배분","Allocation"], partial:["일부 조회 실패","Some reads failed"],
};
const t=key=>text[key][document.documentElement.lang==="en"?1:0];
const profiles="../../lqc-system-e2e-32-stage114-a/app/";
const services={
  futures:{status:"loading"}, lending:{status:"loading"}, launchpad:{status:"loading"}
};
let revision=0;

async function json(path) {
  const response=await fetch(path,{cache:"no-store"});
  if(!response.ok) throw Error("Configuration unavailable");
  return response.json();
}
function quantity(value,decimals,address) {
  const token=tokens.find(item=>item.address.toLowerCase()===address.toLowerCase());
  return ethers.formatUnits(value,decimals)+" "+(token?.displaySymbol??token?.symbol??address);
}
function rows(id,entries){
  $(id).replaceChildren(...entries.map(([label,value])=>{
    const row=document.createElement("div");
    const term=document.createElement("dt");
    const detail=document.createElement("dd");
    term.textContent=t(label);
    detail.textContent=value;
    row.append(term,detail);
    return row;
  }));
}
function render(){
  for(const node of document.querySelectorAll("[data-portfolio-copy]")) node.textContent=t(node.dataset.portfolioCopy);
  const futures=t(services.futures.status);
  rows("futures-rows",["margin","position","realized","unrealized"].map(key=>[key,futures]));
  const lending=services.lending;
  $("lending-status").textContent=t(lending.status);
  rows("lending-rows",["claim","collateral","debt"].map(key=>[key,lending.values?.[key]??t(lending.status)]));
  const launch=services.launchpad;
  $("launchpad-status").textContent=t(launch.status);
  $("launchpad-rows").replaceChildren(...(launch.values??[]).map(({id,values})=>{
    const li=document.createElement("li");
    li.textContent="#"+id+" · "+(values?values.map(([key,value])=>t(key)+" "+value).join(" · "):t("failed"));
    return li;
  }));
}
function readProvider(context) {
  const methods=new Set(["eth_chainId","eth_accounts","eth_getBlockByNumber","eth_getCode","eth_call","eth_getBalance"]);
  return {request(args){
    if(!methods.has(args.method)) throw Error("Portfolio reads only");
    return context.provider.request(args);
  }};
}
async function loadLending(context) {
  const profile=await json(profiles+"lending-deployment.json");
  if(profile.status!=="READY") return {status:"blocked"};
  if(!context) return {status:"disconnected"};
  const state=await readLendingPosition(readProvider(context),profile,ethers);
  if(state.scope.wallet.toLowerCase()!==context.account.toLowerCase()) throw Error("Wallet changed");
  const {market}=state;
  return {status:"read",values:{
    claim:quantity(state.claim,market.debtDecimals,market.debtAsset),
    collateral:quantity(state.collateral,market.collateralDecimals,market.collateralAsset),
    debt:quantity(state.debt,market.debtDecimals,market.debtAsset),
  }};
}
async function loadLaunchpad(context){
  const {chainId,projects}=await json("../../lqc-system-e2e-32-stage114-d/app/launchpad-sales.json");
  if(chainId!==97||!projects||typeof projects!=="object"||Array.isArray(projects)) throw Error("Invalid sale configuration");
  const entries=Object.entries(projects);
  if(!entries.length)return {status:"noSales"};
  if(!context)return {status:"disconnected"};
  const provider=readProvider(context);
  const factories={legacy:serviceConfig.legacyLaunchFactory,new:serviceConfig.services.launchpad.LQCRelayLaunchSaleFactory};
  const settled=await Promise.allSettled(entries.map(async ([key,project])=>{
    const {lineage,projectId,sale}=project;
    if(!Object.hasOwn(factories,lineage)||typeof projectId!=="string"||!(/^[1-9]\d*$/.test(projectId))||
      key!==lineage+":"+projectId||!ethers.isAddress(sale))throw Error("Unreviewed sale");
    const reader=createLaunchpadParticipant(provider,ethers,factories[lineage],{[projectId]:project});
    const state=await reader.read(projectId);
    if(state.owner.wallet.toLowerCase()!==context.account.toLowerCase())throw Error("Wallet changed");
    return {id:projectId,values:[
      ["holding",quantity(state.status.contributed,state.paymentDecimals,state.terms.paymentToken)],
      ["allocated",quantity(state.status.allocated,state.saleDecimals,state.terms.saleToken)],
      ["available",quantity(state.status.available,state.saleDecimals,state.terms.saleToken)],
    ]};
  }));
  const count=settled.filter(row=>row.status==="fulfilled").length;
  return {status:count===settled.length?"read":count?"partial":"failed",
    values:settled.map((row,i)=>row.status==="fulfilled"?row.value:{id:entries[i][0]})};
}
async function refresh(){
  const current=++revision;
  const context=getWalletContext();
  const readers={
    futures:async()=>({status:(await json(profiles+"futures-deployment.json")).status==="BLOCKED"?"blocked":"unavailable"}),
    lending:()=>loadLending(context),launchpad:()=>loadLaunchpad(context),
  };
  for(const key of Object.keys(readers)) services[key]={status:"loading"};
  render();
  await Promise.all(Object.entries(readers).map(async ([key,read])=>{
    let result;
    try{result=await read();}catch{result={status:"failed"};}
    if(current!==revision)return;
    services[key]=result;
    render();
  }));
  if(current===revision)document.documentElement.dataset.portfolioReady="true";
}
window.addEventListener("lqc:localechange",render);
window.addEventListener("lqc:walletstate",()=>void refresh());
void refresh();
