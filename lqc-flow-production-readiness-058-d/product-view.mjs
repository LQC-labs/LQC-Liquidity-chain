import {showRiskStatus} from './status.mjs';
import {positionDisplay} from './display.mjs';
const root=document.querySelector('#local-recovery'),panel=document.querySelector('#local-execution');
const service=document.querySelector('#product-service'),plans=document.querySelector('#product-plan');
const draftButton=document.querySelector("#create-draft"),operation=document.querySelector("#product-operation"),amount=document.querySelector("#product-amount");
const [review,confirm,refresh,cancel]=[...panel.querySelectorAll("button")].filter(b=>b!==draftButton);
const status=panel.querySelector('[role=status]'),preview=panel.querySelector('pre'),result=panel.querySelector('output');
const accountStatus=document.querySelector('#account-state'),walletRows=document.querySelector('#wallet-positions');
const portfolioRows=document.querySelector('#portfolio-positions'),history=document.querySelector('#transaction-state');
const wallet=()=>window.LQCLocalWallet;
const hexText=text=>'0x'+Array.from(new TextEncoder().encode(text),b=>b.toString(16).padStart(2,'0')).join('');
let currentOwner,view,draft,busy=false,connecting=false,version=0;
const publicErrors=new Set([
    'ACCOUNT_SCOPE_DENIED', 'ACTIVITY_LINEAGE_CONFLICT', 'AMOUNT_INVALID', 'AMOUNT_MISMATCH',
    'APPROVAL_ALREADY_BOUND', 'APPROVAL_EXPIRED', 'APPROVAL_REQUIRED', 'BALANCE_LIMIT',
    'BASELINE_STYLESHEET_MISSING', 'BORROW_LIMIT', 'CANCEL_HOLD', 'CANCEL_JOURNAL_TIMEOUT',
    'CHAIN_HOLD', 'CLAIM_NOT_AVAILABLE', 'COLLATERAL_BALANCE_LIMIT', 'COLLATERAL_LIMIT',
    'COLLATERAL_RATIO_LIMIT', 'COMMON_QUOTA_BINDING_HOLD', 'COMMON_QUOTA_EXHAUSTED', 'COMMON_QUOTA_POLICY_HOLD',
    'EXECUTION_FENCE_HOLD', 'FINANCE_APPROVAL_REQUIRED', 'GASLESS_HOLD', 'GRANT_ALREADY_CONFIRMED',
    'GRANT_REQUIRED', 'HYBRID_SIGNATURE_REQUIRED', 'INPUT_SCOPE_INVALID', 'INPUT_TOO_LARGE',
    'INVALID_AMOUNT', 'JSON_INVALID', 'JSON_REQUIRED', 'LOCAL_ORIGIN_REQUIRED',
    'LOCAL_REQUEST_DENIED', 'LOCAL_WALLET_REQUIRED', 'MARGIN_BALANCE_LIMIT', 'NOT_FOUND',
    'ORACLE_POLICY_HOLD', 'ORACLE_QUOTE_HOLD', 'PARTICIPATION_LIMIT', 'PAYOUT_FINALITY_HOLD',
    'POSITION_LIMIT', 'POSITION_OR_PRICE_HOLD', 'PRODUCT_NETWORK_HOLD', 'PRODUCT_RESPONSE_HOLD',
    'PRODUCT_ROUTE_HOLD', 'PROTECTED_EXECUTION_HOLD', 'REFUND_NOT_AVAILABLE', 'REPAYMENT_LIMIT',
    'RESERVE_EVIDENCE_HOLD', 'REWARD_CLAIM_HOLD', 'REWARD_MINIMUM_NOTIONAL', 'REWARD_NOT_PAYABLE',
    'RISK_HOLD', 'RUNTIME_BINDING_HOLD', 'SALE_WINDOW_HOLD', 'SESSION_CHANGED',
    'SIGNED_FINANCE_TRANSACTION_REQUIRED', 'STAKING_ADMISSION_HOLD', 'STALE_EXECUTION_BINDING', 'STALE_FINANCE_APPROVAL',
    'SUPPLY_LIMIT', 'UNSTAKE_COOLDOWN_HOLD', 'UNSTAKE_REQUEST_HOLD', 'VOTE_REQUIRED',
    'WALLET_METHOD_DENIED', 'WITHDRAWAL_LIMIT',
]);
function showError(error){state(publicErrors.has(error?.message)?error.message:'PROTECTED_EXECUTION_HOLD');}
function state(value){status.dataset.state=value;status.textContent=value;}
async function api(path,input){
    let response;
    try{
        response=await fetch('/api/'+path,{credentials:'same-origin',cache:'no-store',
            ...(input===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(input)})});
    }catch{throw Error('PRODUCT_NETWORK_HOLD');}
    let data;
    try{data=await response.json();}catch{throw Error('PRODUCT_RESPONSE_HOLD');}
    if(!response.ok)throw Error(publicErrors.has(data?.error)?data.error:'PROTECTED_EXECUTION_HOLD');
    return data;
}
function add(list,title,value,kind){
    const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=title;dd.textContent=value;
    if(kind)dd.dataset.kind=kind;list.append(dt,dd);
}
function operationOptions(){
    const old=operation.value,items=view?.permissions?.[service.value]??[];
    operation.replaceChildren(...items.map(([id,name])=>new Option(name,id)));
    if(items.some(x=>x[0]===old))operation.value=old;
    draftButton.disabled=busy||!currentOwner||!items.length||!view?.finance;
}
function planOptions(){
    operationOptions();
    const old=plans.value,items=(view?.plans??[]).filter(x=>x.service===service.value);
    plans.replaceChildren(...items.map(x=>{const o=new Option(x.summary?.label??x.id,x.id);o.disabled=x.state!=='ADMISSION_OPEN';o.dataset.state=x.state;return o;}));
    if(items.some(x=>x.id===old&&x.state==='ADMISSION_OPEN'))plans.value=old;
    review.disabled=busy||!items.some(x=>x.id===plans.value&&x.state==='ADMISSION_OPEN');
}
function render(value){
    view=value;
    accountStatus.textContent=value.portfolio.operationalFinality;
    walletRows.replaceChildren();portfolioRows.replaceChildren();history.replaceChildren();
    for(const row of value.portfolio.positions){
        const target=row.kind==='WALLET'?walletRows:portfolioRows;
        const display=positionDisplay(row);
        add(target,display.label,display.amount,row.kind);
        const cell=target.lastElementChild;
        cell.dataset.asset=row.asset;cell.dataset.amount=row.amount;cell.dataset.chain=String(row.chain);
        cell.title=display.exact;
    }
    if(value.unverifiedZeroReads?.length)add(portfolioRows,'부재 증명 확인 대기',String(value.unverifiedZeroReads.length)+' 필드','EVIDENCE_HOLD');
    if(value.quota) add(portfolioRows,'공통 Gasless 이용 횟수 · UTC '+value.quota.day,value.quota.count+' / 5','QUOTA');
    for(const row of value.requests){
        const title=value.plans.find(p=>p.id===row.id)?.service??row.id;
        const cost=value.costs?.find(p=>p.id===row.id);
        add(history,title,[row.state,row.tx,cost?.state].filter(Boolean).join(' · '),row.state);
    }
    const priorService=service.value;
    service.replaceChildren(...value.routes.map(x=>new Option(x.service+' · '+x.state,x.service)));
    if(value.routes.some(x=>x.service===priorService))service.value=priorService;
    const services=document.querySelector('#services');
    services.replaceChildren(...value.routes.map(x=>{
        const a=document.createElement('a');a.href='#local-execution';a.textContent=x.service;a.dataset.state=x.state;
        a.addEventListener('click',()=>{service.value=x.service;invalidate().catch(()=>{});planOptions();});return a;
    }));
    const list=root.querySelector('dl');
    // Reuse the existing status renderer and include the separately scoped
    // remote chain state, with no synthetic financial balance.
    showRiskStatus(list,value.risk[97]);
    const remote=value.risk[31337].services['Intent/Solver'];
    add(list,'Intent/Solver · 31337',remote.state,'REMOTE_RISK');
    for(const row of value.routes)add(list,row.service+' · '+row.chain,row.state+(row.reason?' · '+row.reason:''),'PRODUCT_ROUTE');
    const finance=document.querySelector('#finance-state');finance.replaceChildren();
    if(value.finance){
        const format=n=>{const d=BigInt(n).toString().padStart(19,'0'),frac=d.slice(-18).replace(/0+$/,'');return d.slice(0,-18)+(frac?'.'+frac:'');};
        const L=value.finance.Launchpad;
        if(L)for(const k of ['sale1','sale2']){
            const p=L[k];add(finance,k+' 참여 / 배정 / 수령 / 환불',[p.status[0],p.status[1],p.status[2],p.status[6]].map(format).join(' · ')+' 시험 토큰');
        }
        for(const name of ['Creator','Space']){
            const v=value.finance[name];if(!v)continue;
            const confirmedGrant=value.confirmedFinance?.[name]?.grant;
            const status=g=>g?(g.paid?'PAID':g.approval==='0x'+'0'.repeat(64)?'FINANCE_APPROVAL_PENDING':'APPROVED_RESERVED'):'FINALITY_CONFIRMATION_PENDING';
            add(finance,name+' 수익 귀속 (실시간 조회)',format(v.credit)+' 시험 토큰');
            add(finance,name+' 실시간 지급 조회',status(v.grant));
            add(finance,name+' 독립 확정 지급 상태',status(confirmedGrant));
            if(confirmedGrant)add(finance,name+' 독립 확정 금액 / 수취 계정',format(confirmedGrant.amount)+' · '+confirmedGrant.recipient);
            if(v.grant)add(finance,name+' 실시간 지급 승인 금액 / 수령 계정',format(v.grant.amount)+' · '+v.grant.recipient);
        }
        if(value.finance.finance)add(finance,'재무 승인 역할','독립 확정 증명·하이브리드 투표·지급 승인');
        add(finance,'확정 Portfolio','독립 최종성 · 상태 증명 / '+(value.confirmedSnapshots?.[0]?.height??'HOLD'));
    }
    planOptions();
}
async function reload(){
    const accountAtStart=currentOwner,versionAtStart=version;
    const sameSession=()=>versionAtStart===version&&accountAtStart===currentOwner;
    try{
        if(!accountAtStart||await selectedAccount()!==accountAtStart)throw Error('SESSION_CHANGED');
        const value=await api('account/portfolio');
        if(await selectedAccount()!==accountAtStart||!sameSession())return;
        render(value);
    }catch{
        if(!sameSession())return;
        view=undefined;accountStatus.textContent='지갑 인증 필요';walletRows.replaceChildren();portfolioRows.replaceChildren();history.replaceChildren();service.replaceChildren();plans.replaceChildren();
        root.querySelector('dl').replaceChildren();document.querySelector('#finance-state').replaceChildren();review.disabled=true;confirm.disabled=true;draftButton.disabled=true;
    }
}
async function invalidate(){
    const prior=draft;draft=undefined;const cancelVersion=++version;confirm.disabled=true;preview.textContent='';
    if(prior){try{await api('account/cancel',{id:prior.binding.id});}catch{}}
    if(prior&&cancelVersion===version)state('CANCELLED');
}
async function selectedAccount(){
    const accounts=await wallet().request({method:'eth_accounts'});
    return accounts[0]?.toLowerCase();
}
async function checkSession(binding,v){
    const [address,chain]=await Promise.all([selectedAccount(),wallet().request({method:'eth_chainId'})]);
    if(version!==v||currentOwner!==address||address!==binding.owner||BigInt(chain)!==BigInt(binding.chain))throw Error('SESSION_CHANGED');
}
async function connect(){
    if(connecting)return;
    connecting=true;
    const cancelled=invalidate(),connectionVersion=version;
    try{
        await cancelled;
        if(!wallet())throw Error('LOCAL_WALLET_REQUIRED');
        const address=await selectedAccount();if(!address)throw Error('LOCAL_WALLET_REQUIRED');
        const proof=await api('challenge',{account:address});
        const signature=await wallet().request({method:'personal_sign',params:[hexText(proof.message),address]});
        if(await selectedAccount()!==address||version!==connectionVersion)throw Error('SESSION_CHANGED');
        await api('login',{account:address,nonce:proof.nonce,signature});
        if(await selectedAccount()!==address||version!==connectionVersion)throw Error('SESSION_CHANGED');
        currentOwner=address;await reload();
    }catch(error){if(version===connectionVersion)showError(error);}
    finally{connecting=false;}
}
document.querySelector('#connect-account').addEventListener('click',connect);
root.querySelector('button').disabled=false;root.querySelector('button').addEventListener('click',()=>reload());
service.addEventListener('change',()=>{invalidate().catch(()=>{});planOptions();});
plans.addEventListener('change',()=>{invalidate().catch(()=>{});planOptions();});
draftButton.addEventListener('click',async()=>{
    if(busy)return;busy=true;draftButton.disabled=true;state("DRAFTING");
    const cancelled=invalidate(),v=version;
    try{
        await cancelled;if(version!==v)return;const address=await selectedAccount();
        if(address!==currentOwner||BigInt(await wallet().request({method:'eth_chainId'}))!==97n)throw Error('SESSION_CHANGED');
        const item=await api('account/draft',{service:service.value,operation:operation.value,amount:amount.value});
        if(v!==version||await selectedAccount()!==address)throw Error('SESSION_CHANGED');
        await reload();if(version===v&&currentOwner===address){plans.value=item.id;state('TERMS_READY');}
    }catch(e){if(version===v)showError(e);}
    finally{busy=false;planOptions();}
});
cancel.addEventListener('click',async()=>{await invalidate();await reload();});
refresh.addEventListener('click',()=>reload());
review.addEventListener('click',async()=>{
    if(busy)return;busy=true;review.disabled=true;
    const cancelled=invalidate(),v=version;
    try{
        await cancelled;if(version!==v)return;const selected=plans.value;
        const choice=view?.plans.find(x=>x.id===selected);
        if(!choice||choice.state!=='ADMISSION_OPEN')throw Error('PRODUCT_ROUTE_HOLD');
        const address=await selectedAccount();
        if(address!==currentOwner||BigInt(await wallet().request({method:'eth_chainId'}))!==BigInt(choice.chain))throw Error('SESSION_CHANGED');
        const prepared=await api('account/prepare',{id:selected});
        try{await checkSession(prepared.binding,v);}catch(e){await api('account/cancel',{id:prepared.binding.id}).catch(()=>{});throw e;}
        draft=prepared;preview.textContent=JSON.stringify(prepared.binding,null,2);state('AWAITING_HYBRID_APPROVAL');confirm.disabled=false;
    }catch(e){if(version===v)showError(e);}
    finally{busy=false;planOptions();}
});
confirm.addEventListener('click',async()=>{
    if(busy||!draft)return;busy=true;confirm.disabled=true;
    const current=draft,v=version;
    try{
        await checkSession(current.binding,v);state('SIGNING');
        let hybrid,nativeRaw;
        if(current.binding.admissionMode==='FINANCE_NATIVE')nativeRaw=await wallet().request({method:'lqc_signNative',params:[current.binding]});
        else{
            hybrid=await wallet().request({method:'lqc_signHybrid',params:[current.binding]});
            if(current.binding.admissionMode==='FINANCE_HYBRID_VOTE')nativeRaw=await wallet().request({method:'lqc_signFinanceVoteTx',params:[current.binding,hybrid]});
        }
        await checkSession(current.binding,v);
        const sig=await wallet().request({method:'personal_sign',params:[hexText(current.challenge.message),current.binding.owner]});
        await checkSession(current.binding,v);
        const accepted=await api('account/submit',{id:current.binding.id,hybrid,nativeRaw,proof:{nonce:current.challenge.nonce,signature:sig}});
        if(await selectedAccount()!==current.binding.owner||version!==v||currentOwner!==current.binding.owner)return;
        draft=undefined;state(accepted.state);result.textContent=accepted.hash;await reload();
    }catch(e){
        if(version===v&&draft===current){const cancellation=invalidate(),cancelVersion=version;await cancellation;if(version===cancelVersion)showError(e);}
    }
    finally{busy=false;planOptions();}
});
if(wallet()){
    wallet().on('accountsChanged',()=>{currentOwner=undefined;view=undefined;result.textContent='';state('SESSION_CHANGED');invalidate().catch(()=>{});walletRows.replaceChildren();portfolioRows.replaceChildren();history.replaceChildren();accountStatus.textContent='지갑 인증 필요';document.querySelector('#finance-state').replaceChildren();draftButton.disabled=true;review.disabled=true;});
    wallet().on('chainChanged',()=>{result.textContent='';state('SESSION_CHANGED');invalidate().catch(()=>{});planOptions();});
}
confirm.disabled=true;review.disabled=true;reload();
