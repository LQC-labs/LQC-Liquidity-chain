const copy={
  loading:["조회 중","Reading"], disconnected:["미연결","Disconnected"],
  failed:["조회 실패","Read failed"], unknown:["미확인","Unverified"],
  wallet:["연결 지갑","Connected wallet"], chain:["체인 ID","Chain ID"],
  reviewed:["기존 Wallet 검토 네트워크 · Smart Account 운영 미승인","Reviewed Wallet network · Smart Account operation unapproved"],
  candidate:["확장 후보 · 미승인","Extension candidate · unapproved"],
  predicted:["미배포 · 예측 주소","Undeployed · predicted address"],
  deployed:["배포 기록 대조","Deployment record matched"],
  account:["Smart Account","Smart Account"], factory:["Factory","Factory"], runtime:["런타임 해시","Runtime hash"],
  owner:["계정 소유자","Account owner"], nonce:["Nonce","Nonce"], epoch:["Epoch","Epoch"],
  approval:["이전 승인","Prior approval"], invalid:["소유자 또는 epoch 변경 · 이전 승인 무효","Owner or epoch changed · previous approval invalid"],
  discarded:["현재 세션으로 이전 승인 캐시를 가져오지 않음","Prior approval cache excluded from this session"],
  walletAsset:["연결 지갑 잔액","Connected wallet balance"], accountAsset:["Smart Account 잔액","Smart Account balance"],
  signatures:["서명 인터페이스","Signature interfaces"],
  interfaces:["ERC-1271 후보 · 실제 서명 미검증 / ERC-4337 미확인","ERC-1271 candidate · signature unverified / ERC-4337 unconfirmed"],
  synthetic:["합성 검증 표본","Synthetic verification fixture"],
};
const id=(value,size)=>typeof value==="string"&&new RegExp(`^0x[0-9a-f]{${size}}$`,"i").test(value)&&!/^0x0+$/i.test(value);
const uint=value=>Number.isSafeInteger(value)&&value>=0;
const lower=value=>value.toLowerCase();
let reader;
export function setOfflineAccountReader(value){
  reader=value;
  window.dispatchEvent(new Event("lqc:accountreader"));
}
function validate(data, scope){
  if(data?.status!=="PASS"||data.scope!=="SYNTHETIC_CONTEXT_ONLY")throw Error("Unsupported evidence");
  const rows=data.mappings.filter(row=>row.revision===data.activeRevision);
  if(rows.length!==1)throw Error("Active revision ambiguous");
  const row=rows[0];
  if(!uint(row.revision)||!row.revision||!uint(row.chainId)||BigInt(row.chainId)!==scope.chainId||
     !["account","factory","owner","wallet"].every(key=>id(row[key],40))||
     lower(row.wallet)!==lower(scope.wallet)||[row.wallet,row.owner].some(value=>lower(value)===lower(row.account))||
     !id(row.blockHash,64))throw Error("Mapping scope mismatch");
  if(row.deployment==="DEPLOYED"){
    if(!id(row.runtimeHash,64)||!uint(row.nonce)||!uint(row.epoch)||!row.epoch)throw Error("Incomplete deployed state");
  }else if(row.deployment!=="PREDICTED"||["runtimeHash","nonce","epoch"].some(key=>key in row)){
    throw Error("Invalid deployment state");
  }
  const seen=new Set();
  const balances=data.balances.map(asset=>{
    const account=asset.role==="SMART_ACCOUNT";
    if((!account&&asset.role!=="CONNECTED_WALLET")||(account&&row.deployment!=="DEPLOYED")||
       asset.chainId!==row.chainId||asset.revision!==row.revision||!id(asset.holder,40)||
       lower(asset.holder)!==lower(account?row.account:row.wallet)||
       !id(asset.blockHash,64)||lower(asset.blockHash)!==lower(row.blockHash)||
       !(asset.token==="NATIVE"||id(asset.token,40))||!uint(asset.decimals)||asset.decimals>255||
       !["KNOWN","UNKNOWN","FAILED"].includes(asset.status))throw Error("Balance scope mismatch");
    if(asset.status==="KNOWN"){
      if(!((typeof asset.amount==="string"&&/^(0|[1-9]\d*)$/.test(asset.amount))||uint(asset.amount))||
         BigInt(asset.amount)>=2n**256n)throw Error("Unsafe amount");
    }else if("amount" in asset)throw Error("Unavailable amount");
    const key=[asset.chainId,lower(asset.holder),lower(asset.token)].join(":");
    if(seen.has(key))throw Error("Duplicate balance");
    seen.add(key);
    return asset;
  });
  return {row,balances,invalid:data.approvals.some(x=>["BLOCKED_EPOCH_CHANGED","BLOCKED_OWNER_CHANGED"].includes(x.decision))};
}
function formatAmount(amount,decimals){
  const digits=String(amount).padStart(decimals+1,"0");
  if(!decimals)return digits;
  const fraction=digits.slice(-decimals).replace(/0+$/,"");
  return digits.slice(0,-decimals)+(fraction?"."+fraction:"");
}
export function mountOneAccount(panel,getContext,reviewedChain){
  let generation=0,model={status:"disconnected"};
  const t=key=>copy[key][document.documentElement.lang==="en"?1:0];
  const facts=panel.querySelector("[data-account-facts]");
  const status=panel.querySelector("[data-account-state]");
  function render(){
    status.dataset.state=model.status;
    status.textContent=t(model.status)+(model.result?" · "+t("synthetic"):"");
    facts.replaceChildren();
    function fact(label,value,key){
      const row=document.createElement("div");
      const term=document.createElement("dt");
      const detail=document.createElement("dd");
      detail.style.overflowWrap="anywhere";
      term.textContent=t(label);
      detail.textContent=value;
      row.dataset.fact=key??label;
      row.append(term,detail);
      facts.append(row);
    }
    if(model.scope?.wallet){
      fact("wallet",model.scope.wallet);
      fact("chain",model.scope.chainId.toString()+" · "+t(model.scope.chainId===BigInt(reviewedChain)?"reviewed":"candidate"));
    }
    const {row,balances,invalid}=model.result??{};
    fact("account",row?.account??t("unknown"));
    for(const key of ["factory","runtime","owner","nonce","epoch"])
      fact(key,String(row?.[key==="runtime"?"runtimeHash":key]??t("unknown")));
    fact("approval",t(invalid?"invalid":"discarded"));
    fact("signatures",t("interfaces"));
    for(const asset of balances??[]){
      const value=asset.status==="KNOWN"?formatAmount(asset.amount,asset.decimals):t(asset.status==="FAILED"?"failed":"unknown");
      fact(asset.role==="SMART_ACCOUNT"?"accountAsset":"walletAsset",
        value+" · "+asset.token,asset.role);
    }
  }
  async function refresh(){
    const revision=++generation;
    const context=getContext();
    const hasScope=Boolean(context.wallet&&context.chainId!=null);
    const scope=hasScope?{wallet:context.wallet,chainId:context.chainId}:undefined;
    const selected=reader;
    model={scope,status:context.status==="loading"?"loading":context.status==="failed"?"failed":
      !scope?"disconnected":selected?"loading":"unknown"};
    render();
    if(!scope||!selected)return;
    try{
      const data=await selected(scope);
      if(revision!==generation)return;
      if(data==null){model={scope,status:"unknown"};}
      else{
        const result=validate(data,scope);
        model={scope,result,status:result.row.deployment==="PREDICTED"?"predicted":"deployed"};
      }
    }catch{
      if(revision!==generation)return;
      model={scope,status:"failed"};
    }
    render();
  }
  for(const event of ["lqc:walletstate","lqc:accountreader"])window.addEventListener(event,refresh);
  window.addEventListener("lqc:localechange",render);
  void refresh();
}
