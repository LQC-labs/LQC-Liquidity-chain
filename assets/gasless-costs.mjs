const text={
  unknown:["미확보","Unavailable"], disconnected:["지갑 미연결","Wallet disconnected"],
  loading:["조회 중","Reading"], failed:["조회 실패","Read failed"],
  unsupported:["지원 불가","Unsupported"], unapproved:["스폰서 미승인","Sponsor unapproved"],
  exhausted:["스폰서 예산 부족","Sponsor budget exhausted"], reviewable:["스폰서 지원 검토","Sponsorship under review"],
  pending:["미결 제출 · 결제 방식 변경 및 중복 제출 차단","Pending submission · payment changes and duplicate submissions blocked"],
  synthetic:["합성 검증 표본","Synthetic verification fixture"],
  sponsor:["스폰서 지원","Sponsored gas"], direct:["사용자 직접 부담","User-paid gas"],
  separate:["별도 비용 승인 필요","Separate fee consent required"],
  estimate:["예상 가스비","Estimated gas fee"], actual:["확정 비용","Settled cost"],
  sponsorAmount:["스폰서 지원액","Sponsor amount"], userAmount:["사용자 부담액","User amount"],
  source:["출발지 비용","Source chain cost"], destination:["목적지 비용","Destination chain cost"],
  component:["L2 데이터 / 비EVM 비용 검증 미완료","L2 data / non-EVM fee verification incomplete"],
  history:["기존 거래 기록","Previous transaction record"], chain:["체인","Chain"],
};
const states=new Set(["unknown","unsupported","unapproved","exhausted","reviewable"]);
const address=value=>typeof value==="string"&&/^0x[0-9a-f]{40}$/i.test(value);
const hash=value=>typeof value==="string"&&/^0x[0-9a-f]{64}$/i.test(value);
const money=value=>typeof value==="string"&&/^(0|[1-9][0-9]{0,77})$/.test(value)&&BigInt(value)<2n**256n;
let reader;
export function setSyntheticGaslessReader(value){
  reader=value;
  window.dispatchEvent(new Event("lqc:gasless-reader"));
}
function scopeOf(value){
  if(!address(value?.wallet))return null;
  try{
    const chain=BigInt(value.chainId);
    if(chain<=0n)return null;
    return {wallet:value.wallet.toLowerCase(),chainId:chain.toString(),trade:String(value.trade??"")};
  }catch{return null;}
}
function formatted(value,unit){
  const digits=value.padStart(unit.decimals+1,"0");
  const whole=unit.decimals?digits.slice(0,-unit.decimals):digits;
  const fraction=unit.decimals?digits.slice(-unit.decimals).replace(/0+$/,""):"";
  return whole+(fraction?"."+fraction:"")+" "+unit.symbol;
}
function validateCost(row,scope){
  const chain=String(row.chainId);
  if(!/^[1-9][0-9]*$/.test(chain)||row.assetId!==`native:${chain}`||
     !Number.isInteger(row.decimals)||row.decimals<0||row.decimals>255||
     !/^[a-z0-9_-]{1,20}$/i.test(row.symbol)||!money(row.amount)||
     !money(row.sponsorAmount)||!money(row.userAmount)||
     BigInt(row.sponsorAmount)+BigInt(row.userAmount)!==BigInt(row.amount))throw Error("Invalid native amount");
  if(row.side==null&&chain!==scope.chainId)throw Error("Chain scope mismatch");
  if(row.side!=null&&!["source","destination"].includes(row.side))throw Error("Invalid cost leg");
  return row;
}
function validate(data,request){
  if(data.source!=="SYNTHETIC"||data.revision!==request.revision||data.wallet!==request.wallet||
     data.chainId!==request.chainId||data.trade!==request.trade||!states.has(data.support)||
     !["SPONSORED","DIRECT",null].includes(data.mode)||typeof data.pending!=="boolean")
    throw Error("Invalid current session response");
  const estimates=(data.estimates??[]).map(row=>validateCost(row,request));
  if(estimates.length){
    if(!Number.isSafeInteger(data.expiresAt)||data.expiresAt<=Date.now())throw Error("Expired quote");
    if(estimates.length>2||new Set(estimates.map(row=>row.side??"single")).size!==estimates.length||
       (estimates.length===2&&(!estimates.every(row=>row.side)||String(estimates[0].chainId)===String(estimates[1].chainId))))
      throw Error("Duplicate or ambiguous quote leg");
    if(data.mode==="SPONSORED"&&data.support!=="reviewable")throw Error("Sponsor unavailable");
    if(data.mode==="DIRECT"&&estimates.some(row=>row.sponsorAmount!=="0"))throw Error("Direct quote charged to sponsor");
  }
  const ids=new Set();
  const history=(data.history??[]).map(row=>{
    const value=validateCost(row,request);
    const key=String(row.chainId)+":"+String(row.txHash).toLowerCase();
    if(!hash(row.txHash)||row.wallet!==request.wallet||ids.has(key))throw Error("Invalid past cost");
    ids.add(key);
    return value;
  });
  return {support:data.support,mode:data.mode,pending:data.pending,estimates:data.pending?[]:estimates,history,expiresAt:data.expiresAt};
}
let readRevision=0;
export function mountGaslessCosts(panel,getContext,event){
  let request, model, state="disconnected", timer, alive=0;
  const el=panel.querySelector("[data-fee-status]");
  const facts=panel.querySelector("[data-fee-facts]");
  const t=key=>text[key][document.documentElement.lang==="en"?1:0];
  function render(){
    el.dataset.state=state;
    el.textContent=t(state)+(model?" · "+t("synthetic"):"");
    facts.replaceChildren();
    const fact=(label,value,key)=>{
      const row=document.createElement("div");
      if(panel.hasAttribute("data-swap-costs"))row.className="route-source";
      row.dataset.fee=key??label;
      const term=document.createElement("dt"), detail=document.createElement("dd");
      term.textContent=t(label);
      detail.textContent=value;
      detail.style.margin="0";
      detail.style.overflowWrap="anywhere";
      row.append(term,detail);
      facts.append(row);
    };
    if(request)fact("chain",request.chainId);
    if(model?.mode==="DIRECT")fact("direct",t("separate"));
    if(model?.mode==="SPONSORED")fact("sponsor",t(model.support));
    if(model?.pending)fact("pending",t("separate"));
    const amountRow=(row,label)=>{
      const chain=`${t("chain")} ${row.chainId}`;
      const side=row.side?t(row.side)+" · ":"";
      fact(label,side+chain+" · "+formatted(row.amount,row),label);
      fact("sponsorAmount",chain+" · "+formatted(row.sponsorAmount,row));
      fact("userAmount",chain+" · "+formatted(row.userAmount,row));
    };
    if(model?.estimates.length)model.estimates.forEach(row=>amountRow(row,"estimate"));
    else fact("estimate",t("unknown"));
    if(model?.history.length){
      fact("history",t("actual"));
      model.history.forEach(row=>amountRow(row,"actual"));
    }else fact("actual",t("unknown"));
    fact("component",t("unknown"));
  }
  async function refresh(){
    const revision=++readRevision;
    alive=revision;
    clearTimeout(timer);
    const scope=scopeOf(getContext());
    request=scope&&{...scope,revision};
    model=undefined;
    const selected=reader;
    state=!scope?"disconnected":selected?"loading":"unknown";
    render();
    if(!scope||!selected)return;
    try{
      const data=await selected({...request});
      if(alive!==revision)return;
      if(data==null)state="unknown";
      else{
        model=validate(data,request);
        state=model.pending?"pending":model.support;
        if(model.estimates.length)timer=setTimeout(()=>{
          model.estimates=[];
          render();
        },Math.min(model.expiresAt-Date.now(),2147483647));
      }
    }catch{
      if(alive!==revision)return;
      model=undefined;
      state="failed";
    }
    render();
  }
  window.addEventListener(event,refresh);
  window.addEventListener("lqc:gasless-reader",refresh);
  window.addEventListener("lqc:localechange",render);
  void refresh();
}
const spot=document.querySelector("[data-swap-costs][data-gasless-costs]");
if(spot){
  let context;
  window.addEventListener("lqc:gasless-context",event=>{context=event.detail;});
  mountGaslessCosts(spot,()=>context,"lqc:gasless-context");
}
