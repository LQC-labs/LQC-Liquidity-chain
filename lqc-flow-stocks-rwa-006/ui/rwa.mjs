const $=id=>document.getElementById(id);
const wallet=()=>window.LQCLocalWallet;
const hexText=text=>'0x'+Array.from(new TextEncoder().encode(text),b=>b.toString(16).padStart(2,'0')).join('');
let account=null,catalog=null,selected=null,quote=null,draft=null,side='BUY',busy=false,version=0,revision=0;
const publicCodes=new Set([
    'ACCOUNT_CHANGED', 'AUTH_REQUIRED', 'CANCEL_HOLD', 'CHAIN_CHANGED',
    'COMMON_QUOTA_EXHAUSTED', 'EXPIRED_QUOTE', 'FINALITY_HOLD', 'HYBRID_SIGNATURE_REQUIRED',
    'INVALID_TRADE_TERMS', 'LOCAL_EXECUTION_FINALIZED', 'LOCAL_REQUEST_DENIED', 'LOCAL_WALLET_REQUIRED',
    'MARKET_NOT_OPEN', 'MOCK_PROVIDER_UNAVAILABLE', 'MOCK_QUOTE_TIMEOUT', 'NOT_FOUND',
    'ORACLE_POLICY_HOLD', 'PRICE_DEVIATION', 'PRICE_HOLD', 'PRODUCT_NETWORK_HOLD',
    'PRODUCT_RESPONSE_HOLD', 'PRODUCT_ROUTE_HOLD', 'PROTECTED_EXECUTION_HOLD', 'PROVIDER_ELIGIBILITY_HOLD',
    'QUOTE_ONLY', 'QUOTE_STALE', 'RECONCILIATION_HOLD', 'REQUEST_HOLD',
    'RISK_HOLD', 'RWA_EXECUTION_BINDING_MISMATCH', 'SESSION_CHANGED', 'SIGNED_FINANCE_TRANSACTION_REQUIRED',
    'STALE_EXECUTION_BINDING', 'UNKNOWN_SUBMISSION_HOLD',
]);
const codeOr=(value,fallback='REQUEST_HOLD')=>publicCodes.has(value)?value:fallback;
const session=()=>({account,version});
const sameSession=pin=>account===pin.account&&version===pin.version;
const currentWallet=async()=>(await wallet().request({method:'eth_accounts'}))[0]?.toLowerCase();
const modeChain=mode=>mode==='DIRECT'?'0x61':'0x7a69';
function quoteTerms(){return {assetId:selected?.id,payment:$('payment').value,mode:$('execution-mode').value,side,quantity:$('quantity').value};}
function requireMockCatalog(list){
    if(list?.scope!=='OFFLINE_MOCK'||list.operatingAssetCount!==0||!Array.isArray(list.assets)||
        !list.assets.every(item=>item.status==='MOCK_ONLY')||!Array.isArray(list.research))throw Error('PRODUCT_ROUTE_HOLD');
}
const format=(raw,decimals=0)=>{
    if(raw===undefined||raw===null)return '—';
    const str=String(raw).padStart(decimals+1,'0');
    if(!decimals)return str;
    const whole=str.slice(0,-decimals),fraction=str.slice(-decimals).replace(/0+$/,'');
    return whole+(fraction?'.'+fraction:'');
};
function status(value,message=value){$('trade-status').dataset.state=value;$('trade-status').textContent=message;}
async function api(path,body){
    let response;
    try{
        response=await fetch('/api/'+path,{credentials:'same-origin',cache:'no-store',...(body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})});
    }catch{throw Error('PRODUCT_NETWORK_HOLD');}
    let data;
    try{data=await response.json();}catch{throw Error('PRODUCT_RESPONSE_HOLD');}
    if(!response.ok)throw Error(codeOr(data?.error));
    return data;
}
function add(dl,label,value){const dt=document.createElement('dt'),dd=document.createElement('dd');dt.textContent=label;dd.textContent=value;dl.append(dt,dd);}
function setEstimate(rows){const dl=$('estimate');dl.replaceChildren();for(const [label,value] of rows){const div=document.createElement('div');add(div,label,value);dl.append(div);}}
function controls(){
    $('request-quote').disabled=busy||!account||!selected||selected.status!=='MOCK_ONLY';
    $('prepare').disabled=busy||!quote?.executable||Boolean(draft);$('confirm').disabled=busy||!draft;
    $('cancel-review').disabled=busy||(!draft&&!quote);$('favorite').disabled=!selected||!account;
}
const favorites=()=>{try{return JSON.parse(localStorage.getItem('rwa-favorites:'+account)??'[]');}catch{return [];}};
function clearApproval(){draft=null;quote=null;$('approval-box').hidden=true;$('approval-digest').textContent='';$('approval-terms').textContent='';setEstimate([['예상 수령','—'],['최대 차감','—'],['수수료','—'],['견적 유효성','—']]);controls();}
async function invalidate(){const old=draft;++revision;clearApproval();if(old){try{await api('account/cancel',{id:old.binding.id});}catch{}}}
function chart(){
    const canvas=$('price-chart'),ctx=canvas.getContext('2d'),rect=canvas.getBoundingClientRect(),width=Math.max(10,Math.floor(rect.width)),height=Math.max(10,Math.floor(rect.height));
    const scale=devicePixelRatio||1;canvas.width=width*scale;canvas.height=height*scale;ctx.scale(scale,scale);
    if(!selected?.chart?.length)return;
    const css=getComputedStyle(document.documentElement),line=css.getPropertyValue('--line2').trim()||'#cfded8',accent=css.getPropertyValue('--accent').trim()||'#008675';
    const vals=selected.chart.map(Number),lo=Math.min(...vals),hi=Math.max(...vals),span=Math.max(1,hi-lo);
    ctx.strokeStyle=line;ctx.lineWidth=1;for(let i=0;i<4;i++){ctx.beginPath();ctx.moveTo(0,12+(height-24)*i/3);ctx.lineTo(width,12+(height-24)*i/3);ctx.stroke();}
    ctx.beginPath();ctx.strokeStyle=accent;ctx.lineWidth=2;vals.forEach((v,i)=>{const x=8+(width-16)*i/(vals.length-1),y=height-12-(height-24)*(v-lo)/span;i?ctx.lineTo(x,y):ctx.moveTo(x,y);});ctx.stroke();
}
function select(item){
    void invalidate();selected=item;renderList();
    $('asset-title').textContent=item.underlying??item.underlyingTicker;
    $('asset-provider').textContent=item.status==='MOCK_ONLY'?'모의 공급자: '+item.provider:'연구 후보: '+(item.providerCandidate??'미확인');
    $('price').textContent=item.price?format(item.price,item.priceScale)+' USD':'확인 대기';
    if(item.chart){const first=Number(item.chart[0]),last=Number(item.chart.at(-1));$('change').textContent='+ '+((last-first)*100/first).toFixed(2)+'% (모의 샘플)';}
    else $('change').textContent='';$('chart-label').textContent=item.chart?'모의 가격 · 합성 차트 샘플':'연구 후보 · 가격 미확인';
    $('market-state').textContent=item.market?JSON.stringify(item.market).includes('POST_MARKET')?'모의 장후 거래 세션':'모의 시장 상태 확인':'운영 조회 HOLD';
    $('favorite').textContent=favorites().includes(item.id)?'★':'☆';
    const info=$('asset-info');info.replaceChildren();
    if(item.status==='MOCK_ONLY'){
        add(info,'모의 공급자',item.provider);add(info,'모의 계약 유형',item.rights??'미확인');
        add(info,'모의 수탁 조건',item.custody??'미확인');add(info,'모의 상환 조건',item.redemption??'미확인');add(info,'모의 거래 자격',item.region??'미확인');
    }else{
        add(info,'연구 공급자 후보',item.providerCandidate??'미확인');
        add(info,'실제 권리 및 거래 자격','미확인');
    }
    add(info,'실제 거래 승인','HOLD');
    if(item.status==='MOCK_ONLY'&&!item.canExecute)add(info,'실행 범위','모의 견적 조회');
    chart();controls();
}
function renderList(){
    const target=$('asset-list');target.replaceChildren();if(!catalog)return;
    const filter=$('category').value,search=$('search').value.trim().toLowerCase();
    const research=catalog.research.map(r=>({id:r.researchId,underlying:r.underlyingTicker,provider:r.providerCandidate,providerCandidate:r.providerCandidate,type:r.underlyingClass,name:r.underlyingName,status:'RESEARCH_ONLY',canExecute:false}));
    let items=filter==='mock'?catalog.assets:filter==='research'?research:[...catalog.assets,...research];
    if(filter==='favorite')items=items.filter(a=>favorites().includes(a.id));
    else if(!['mock','all','research'].includes(filter))items=items.filter(a=>a.type===filter);
    if(search)items=items.filter(a=>[a.underlying,a.name,a.provider,a.id].some(v=>String(v??'').toLowerCase().includes(search)));
    $('catalog-count').textContent='모의 '+catalog.assets.length+'개 · 연구 '+catalog.research.length+'개 · 표시 '+items.length+'개';
    for(const item of items){
        const button=document.createElement('button');button.className='asset-row';button.type='button';button.dataset.id=item.id;button.setAttribute('role','listitem');button.setAttribute('aria-selected',String(item.id===selected?.id));
        const detail=document.createElement('span'),strong=document.createElement('strong'),sub=document.createElement('small');
        strong.textContent=(favorites().includes(item.id)?'★ ':'')+item.underlying;sub.textContent=(item.provider??'')+' · '+(item.status==='MOCK_ONLY'?'모의':'연구 HOLD');detail.append(strong,sub);
        const val=document.createElement('span');val.className='asset-price';val.textContent=item.price?format(item.price,item.priceScale):'—';
        button.append(detail,val);button.addEventListener('click',()=>select(item));target.append(button);
    }
}
async function refresh(){
    if(!account)return;
    const token=version,who=account;
    const [list,view,orders,rights]=await Promise.all([api('rwa/catalog'),api('account/portfolio'),api('rwa/orders'),api('rwa/rights')]);
    if(token!==version||account!==who)return;
    try{requireMockCatalog(list);}catch(error){catalog=null;selected=null;void invalidate();renderList();throw error;}
    catalog=list;$('operating-count').textContent='0';$('account-state').textContent='FINALITY_HOLD';
    $('quota').textContent=view.quota?view.quota.count+' / 5':'— / 5';
    const p=$('portfolio-positions');p.replaceChildren();
    for(const row of view.portfolio.positions)add(p,row.symbol+' · '+row.chain,format(row.amount,18)+' · 독립 증명 확인');
    $('position-note').textContent=view.portfolio.positions.length?'격리 자산 · 운영 가용 0':'독립 상태 증명 대기';
    const mock=$('mock-positions');mock.replaceChildren();
    for(const r of (view.portfolio.mockProjection?.positions??[]))add(mock,(r.underlyingId?.split(':').at(-1)??'결제 자산')+' · '+(r.providerId??'MOCK')+' · '+r.bucket,format(r.amountAtoms,r.decimals)+' (모의)');
    const out=$('orders');out.replaceChildren();
    for(const order of orders.orders){
        const line=document.createElement('div');line.className='order-line';line.dataset.order=order.id;
        const title=document.createElement('strong');title.textContent=order.side+' · '+order.chain+' · '+order.id;
        const body=document.createElement('div');body.textContent='체결 '+format(order.filled,6)+' / 미체결 '+format(order.remaining,6)+' · 예약 '+order.reservation;
        const provider=document.createElement('small');provider.textContent='공급자 '+order.providerStatus;
        const chain=document.createElement('small');chain.textContent='체인 '+order.chainState+' · 정산 '+order.settlement;
        const tx=document.createElement('small');tx.textContent=order.tx??'송신 전';line.append(title,body,provider,chain,tx);out.append(line);
    }
    $('rights').textContent=rights.state+'\n배당 · 분할 · 역분할 · 합병 · 상환\n미확정 권리는 운영 가용 잔액에 반영되지 않습니다.\n등록 이벤트 '+(rights.events??[]).reduce((n,x)=>n+(x.events?.length??0),0);
    if(!selected&&catalog.assets.length)select(catalog.assets[0]);else renderList();controls();
}
async function connect(){
    const pin=session();
    await invalidate();
    if(!wallet())throw Error('LOCAL_WALLET_REQUIRED');
    const who=await currentWallet();
    if(!who||!sameSession(pin))throw Error('ACCOUNT_CHANGED');
    const challenge=await api('challenge',{account:who});
    const signature=await wallet().request({method:'personal_sign',params:[hexText(challenge.message),who]});
    if(await currentWallet()!==who||!sameSession(pin))return;
    await api('login',{account:who,nonce:challenge.nonce,signature});
    if(await currentWallet()!==who||!sameSession(pin))return;
    account=who;selected=null;
    await refresh();
    if(sameSession({account:who,version:pin.version}))status('READY','격리 견적을 조회하세요.');
}
async function run(fn){
    if(busy)return;
    const started=session();busy=true;controls();
    try{await fn();}
    catch(error){if(version===started.version)status(codeOr(error?.message));}
    finally{busy=false;controls();}
}
$('connect-account').addEventListener('click',()=>run(connect));$('search').addEventListener('input',renderList);$('category').addEventListener('change',renderList);
$('favorite').addEventListener('click',()=>{if(!selected||!account)return;const f=favorites(),next=f.includes(selected.id)?f.filter(x=>x!==selected.id):[...f,selected.id];localStorage.setItem('rwa-favorites:'+account,JSON.stringify(next));$('favorite').textContent=next.includes(selected.id)?'★':'☆';renderList();});
for(const mode of ['buy','sell'])$(mode).addEventListener('click',()=>{side=mode.toUpperCase();$('buy').setAttribute('aria-pressed',String(side==='BUY'));$('sell').setAttribute('aria-pressed',String(side==='SELL'));void invalidate();});
for(const id of ['payment','execution-mode','quantity'])$(id).addEventListener('change',()=>void invalidate());
$('request-quote').addEventListener('click',()=>run(async()=>{
    const pin=session();
    await invalidate();
    if(!sameSession(pin)||!pin.account||selected?.status!=='MOCK_ONLY')return;
    const terms=quoteTerms(),chain=modeChain(terms.mode);
    await wallet().request({method:'wallet_switchEthereumChain',params:[{chainId:chain}]});
    if(!sameSession(pin)||JSON.stringify(terms)!==JSON.stringify(quoteTerms()))return;
    const requestedRevision=revision;
    const received=await api('rwa/quote',terms);
    if(await currentWallet()!==pin.account||!sameSession(pin)||revision!==requestedRevision)return;
    quote=received;
    const q=quote.quote,bd=q.side==='BUY'?q.paymentDecimals:q.stockDecimals,cd=q.side==='BUY'?q.stockDecimals:q.paymentDecimals;
    setEstimate([['가격',format(q.priceAtoms,q.priceScale)+' '+q.payment],['예상 수령',format(q.creditAtoms,cd)],['최대 차감',format(q.debitAtoms,bd)],['공급자 수수료',format(q.feeAtoms,q.paymentDecimals)+' '+q.payment],['견적 TTL',(q.expiresAt-q.issuedAt)/1000+'초'],['운영 승인','HOLD']]);
    status(quote.executable?'QUOTE_READY':codeOr(quote.reason,'QUOTE_ONLY'));await refresh();
}));
$('prepare').addEventListener('click',()=>run(async()=>{
    if(!quote?.executable)return;
    const pin=session(),requestedRevision=revision;
    const prepared=await api('account/prepare',{id:quote.id});
    if(await currentWallet()!==pin.account||!sameSession(pin)||revision!==requestedRevision)return;
    draft=prepared;$('approval-box').hidden=false;$('approval-digest').textContent=draft.binding.digest;
    $('approval-terms').textContent=draft.binding.terms.policy+' · '+draft.binding.nonce+' · '+draft.binding.terms.deadline+' · 최대 대납 '+draft.binding.terms.costCap+' wei';
    status('PREPARED','ECDSA 및 ML-DSA-65 승인 대기');
}));
$('confirm').addEventListener('click',()=>run(async()=>{
    const current=draft,pin=session(),who=pin.account,approvalRevision=revision;
    if(!current||!who)return;
    const check=async()=>{
        const [address,chain]=await Promise.all([currentWallet(),wallet().request({method:'eth_chainId'})]);
        if(address!==who||!sameSession(pin)||draft!==current||revision!==approvalRevision)throw Error('ACCOUNT_CHANGED');
        if(BigInt(chain)!==BigInt(current.binding.chain))throw Error('CHAIN_CHANGED');
    };
    await check();
    const hybrid=await wallet().request({method:'lqc_signHybrid',params:[current.binding]});
    const ticketHybrid=current.binding.ticketDigest?await wallet().request({method:'lqc_signHybrid',params:[current.binding,current.binding.ticketDigest]}):undefined;
    const signature=await wallet().request({method:'personal_sign',params:[hexText(current.challenge.message),who]});
    await check();
    let accepted;
    try{accepted=await api('account/submit',{id:current.binding.id,hybrid,ticketHybrid,proof:{nonce:current.challenge.nonce,signature}});}
    catch(error){
        if(!sameSession(pin)||revision!==approvalRevision)return;
        clearApproval();
        if(['PRODUCT_NETWORK_HOLD','PRODUCT_RESPONSE_HOLD'].includes(error?.message))throw Error('UNKNOWN_SUBMISSION_HOLD');
        throw error;
    }
    if(await currentWallet()!==who||!sameSession(pin)||revision!==approvalRevision)return;
    clearApproval();$('transaction-hash').textContent=accepted.hash;status(codeOr(accepted.state,'UNKNOWN_SUBMISSION_HOLD'));await refresh();
}));
$('cancel-review').addEventListener('click',()=>run(async()=>{const pin=session();await invalidate();if(sameSession(pin))status('CANCELLED','미송신 승인 취소');}));
wallet()?.on('accountsChanged',()=>{account=null;version++;catalog=null;selected=null;clearApproval();$('asset-list').replaceChildren();$('portfolio-positions').replaceChildren();$('mock-positions').replaceChildren();$('orders').replaceChildren();$('rights').textContent='계정 인증 필요';$('account-state').textContent='지갑 인증 필요';$('quota').textContent='— / 5';$('transaction-hash').textContent='';status('ACCOUNT_CHANGED');});
wallet()?.on('chainChanged',()=>{void invalidate();$('transaction-hash').textContent='';status('CHAIN_CHANGED');});
new ResizeObserver(chart).observe($('price-chart'));new MutationObserver(chart).observe(document.documentElement,{attributes:true,attributeFilter:['data-spot-theme']});
controls();
