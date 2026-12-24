const copy={
  title:["통합 스테이블코인 잔액","Unified stablecoin balance"],spot:["스테이블코인 지원","Stablecoin support"],
  disconnected:["지갑 미연결","Wallet disconnected"],loading:["조회 중","Reading"],
  unknown:["미확인","Unverified"],failed:["조회 실패","Read failed"],
  synthetic:["합성 검증 자료","Synthetic review data"],
  unapproved:["실제 발행·거래 미승인","Issuance and trading unapproved"],
  future:["향후 승인 검토 대상 · 거래 미승인","Future candidates · trading unapproved"],
  chain:["체인별 보유량","Holdings by chain"],available:["체인별 가용량","Available on chain"],
  unified:["통합 조회 소계","Combined viewing subtotal"],
  displayOnly:["조회 전용 · 체인 간 즉시 사용 불가","View only · unavailable for cross-chain spending"],
  reserve:["준비금 검증","Reserve verification"],peg:["디페깅 관측","Depeg observation"],
  price:["가격 출처","Price source"], depeg:["합성 디페깅 신호","Synthetic depeg signal"],
  within:["합성 관측 범위 내","Within synthetic observation band"],
  history:["이전 제출·청구 기록","Prior submissions and claims"],status:["정산 상태","Settlement state"],
  LENDING_DEPOSIT:["Lending 예치","Lending deposit"],LENDING_COLLATERAL:["Lending 담보","Lending collateral"],
  FUTURES_MARGIN:["Futures 증거금","Futures margin"],ESCROW:["에스크로","Escrow"],
  PENDING_TRADE:["미결 정산","Pending settlement"],LOCKED:["잠금","Locked"],
  IN_TRANSIT:["전송 중","In transit"],BURNED_UNPAID:["미지급 상환 청구권","Unpaid redemption claim"],
  LP_SHARE:["LP 지분","LP shares"],SUBMITTED:["제출 기록","Submission recorded"],
  SETTLEMENT_RECORDED:["정산 기록","Settlement recorded"],PENDING:["미결","Pending"],
  BLOCKED:["차단","Blocked"],NOT_RUN:["미검증","Not verified"],RECORDED:["합성 정산 기록","Synthetic settlement recorded"],
};
const services=new Set(["Spot","Futures","Lending","Solver","Gasless","Cross-chain"]);
const kinds=new Set(["LENDING_DEPOSIT","LENDING_COLLATERAL","FUTURES_MARGIN","ESCROW","PENDING_TRADE","LOCKED",
  "IN_TRANSIT","BURNED_UNPAID","LP_SHARE"]);
const historical=new Set(["SUBMITTED","IN_TRANSIT","BURNED_UNPAID","SETTLEMENT_RECORDED"]);
const address=value=>typeof value==="string"&&/^0x[0-9a-f]{40}$/i.test(value)&&!/^0x0+$/i.test(value);
const id=value=>typeof value==="string"&&/^0x[0-9a-f]{64}$/i.test(value);
const chain=value=>typeof value==="string"&&/^[1-9]\d{0,77}$/.test(value);
const uint=value=>Number.isSafeInteger(value)&&value>=0;
const amount=value=>typeof value==="string"&&/^(0|[1-9]\d{0,155})$/.test(value);
let reader, generation=0;

export function setSyntheticStablecoinReader(next){
  reader=next;
  window.dispatchEvent(new Event("lqc:stablecoin-reader"));
}
function contextOf(row){
  if(!address(row?.wallet))return;
  try{
    const chainId=BigInt(row.chainId).toString();
    if(chain(chainId))return {wallet:row.wallet.toLowerCase(),chainId,trade:String(row.trade??"")};
  }catch{}
}
function formatted(raw,decimals){
  const value=raw.padStart(decimals+1,"0");
  if(!decimals)return value;
  const tail=value.slice(-decimals).replace(/0+$/,"");
  return value.slice(0,-decimals)+(tail?"."+tail:"");
}
function validate(data, request){
  if(data.source!=="SYNTHETIC"||data.wallet!==request.wallet||data.chainId!==request.chainId||
     data.trade!==request.trade||data.generation!==request.generation)throw Error("Stale or non-synthetic response");
  const balanceKeys=new Set();
  for(const row of data.chains){
    if(!chain(row.chainId)||!address(row.token)||!uint(row.decimals)||row.decimals>255||
       balanceKeys.has(row.chainId)||!["KNOWN","UNKNOWN","FAILED"].includes(row.state))throw Error("Invalid chain balance");
    balanceKeys.add(row.chainId);
    if(row.state==="KNOWN"){
      if(!amount(row.gross)||!amount(row.available)||BigInt(row.available)>BigInt(row.gross))
        throw Error("Invalid available balance");
    }else if("gross" in row||"available" in row)throw Error("Unverified amount");
  }
  if(data.unified){
    if(!amount(data.unified.amount)||!uint(data.unified.decimals)||data.unified.decimals>255||
       data.unified.spendableAcrossChains!==false||!data.chains.length||
       data.chains.some(row=>row.state!=="KNOWN"))throw Error("Invalid viewing subtotal");
    const scale=Math.max(data.unified.decimals,...data.chains.map(row=>row.decimals));
    const observed=data.chains.reduce((sum,row)=>sum+BigInt(row.gross)*10n**BigInt(scale-row.decimals),0n);
    if(BigInt(data.unified.amount)>observed/10n**BigInt(scale-data.unified.decimals))
      throw Error("Subtotal overstates chain observations");
  }
  const positions=new Set(), economics=new Set();
  for(const row of data.positions){
    if(!id(row.id)||!id(row.economicId)||positions.has(row.id.toLowerCase())||economics.has(row.economicId.toLowerCase())||
       !kinds.has(row.kind)||!balanceKeys.has(row.chainId)||row.includedInWalletTotals!==false||
       !["KNOWN","UNKNOWN","FAILED"].includes(row.state)||
       (row.state==="KNOWN"?(!amount(row.amount)||!uint(row.decimals)||row.decimals>255):("amount" in row))||
       (row.kind==="LP_SHARE"&&"underlyingAmount" in row))throw Error("Duplicate or invalid position");
    positions.add(row.id.toLowerCase());
    economics.add(row.economicId.toLowerCase());
  }
  const payments=new Set(), settlements=new Set();
  for(const row of data.settlements){
    if(!id(row.id)||!services.has(row.service)||settlements.has(row.id.toLowerCase())||
       !["RECORDED","PENDING","BLOCKED","NOT_RUN"].includes(row.status))throw Error("Invalid settlement record");
    settlements.add(row.id.toLowerCase());
    if(row.paymentId!=null){
      if(!id(row.paymentId)||payments.has(row.paymentId.toLowerCase()))throw Error("Duplicate payment");
      payments.add(row.paymentId.toLowerCase());
    }
  }
  const history=new Set();
  for(const row of data.history){
    if(!id(row.id)||history.has(row.id.toLowerCase())||!historical.has(row.kind)||row.includedInWalletTotals!==false)
      throw Error("Invalid historical evidence");
    history.add(row.id.toLowerCase());
  }
  if(!["NOT_RUN","SYNTHETIC_DEPEG","SYNTHETIC_WITHIN_BAND"].includes(data.peg)||
     data.reserve!=="NOT_RUN"||data.price!=="NOT_RUN")throw Error("Unsupported backing or price claim");
  return data;
}
export function mountStablecoinView(panel,getContext,event){
  const spot=panel.hasAttribute("data-stable-spot");
  const title=panel.querySelector("[data-stable-title]");
  const stateNode=panel.querySelector("[data-stable-state]");
  const facts=panel.querySelector("[data-stable-facts]");
  let current, model, state="unknown";
  const t=key=>copy[key][document.documentElement.lang==="en"?1:0];
  function render(){
    title.textContent=t(spot?"spot":"title");
    stateNode.dataset.state=state;
    stateNode.textContent=t(state);
    facts.replaceChildren();
    function fact(label,value,key){
      const row=document.createElement("div"), term=document.createElement("dt"), detail=document.createElement("dd");
      if(spot)row.className="route-source";
      row.dataset.stableFact=key;
      term.textContent=label;
      detail.textContent=value;
      detail.style.margin="0";
      detail.style.overflowWrap="anywhere";
      row.append(term,detail);
      facts.append(row);
    }
    fact("LQUSD",t("unapproved"),"lqusd");
    fact("USDT · USDC",t("future"),"future");
    if(spot)return;
    for(const row of model?.chains??[]){
      const title=" · "+row.chainId;
      const known=row.state==="KNOWN";
      fact(t("chain")+title,known?formatted(row.gross,row.decimals)+" LQUSD":t(row.state==="FAILED"?"failed":"unknown"),"balance");
      fact(t("available")+title,known?formatted(row.available,row.decimals)+" LQUSD":t(row.state==="FAILED"?"failed":"unknown"),"available");
    }
    fact(t("unified"),model?.unified?formatted(model.unified.amount,model.unified.decimals)+" LQUSD":t("unknown"),"unified");
    if(model?.unified)fact(t("unified"),t("displayOnly"),"view-only");
    for(const row of model?.positions??[]){
      const value=row.state==="KNOWN"?formatted(row.amount,row.decimals)+(row.kind==="LP_SHARE"?" LP":" LQUSD"):
        t(row.state==="FAILED"?"failed":"unknown");
      fact(t(row.kind)+" · "+row.chainId,value,"position");
    }
    for(const row of model?.history??[])fact(t("history"),t(row.kind),"history");
    for(const row of model?.settlements??[])fact(row.service,t(row.status),"settlement");
    fact(t("reserve"),t("NOT_RUN"),"reserve");
    fact(t("peg"),model?.peg==="SYNTHETIC_DEPEG"?t("depeg"):model?.peg==="SYNTHETIC_WITHIN_BAND"?t("within"):t("unknown"),"peg");
    fact(t("price"),t("unknown"),"price");
  }
  async function refresh(){
    const serial=++generation;
    const scope=contextOf(getContext());
    current=serial;
    model=undefined;
    const selected=reader;
    state=scope&&selected&&!spot?"loading":scope||spot?"unknown":"disconnected";
    render();
    if(!scope||!selected||spot)return;
    try{
      const request={...scope,generation:serial};
      const response=await selected(request);
      if(serial!==current)return;
      model=validate(response,request);
      state="synthetic";
    }catch{
      if(serial!==current)return;
      state="failed";
    }
    render();
  }
  for(const type of [event,"lqc:stablecoin-reader","lqc:stablecoin-account-change"])window.addEventListener(type,refresh);
  window.addEventListener("lqc:localechange",render);
  void refresh();
}
const spotPanel=document.querySelector("[data-stable-spot]");
if(spotPanel)mountStablecoinView(spotPanel,()=>undefined,"lqc:gasless-context");
