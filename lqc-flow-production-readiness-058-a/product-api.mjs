import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {verifyMessage} from '../dex/node_modules/ethers/lib.esm/index.js';
import {createHub} from '../lqc-system-e2e-32-stage107-candidate/app/creator-hub.mjs';
import {walletStepUp} from '../lqc-system-e2e-32-stage107-candidate/app/step-up.mjs';
import {readStatus} from '../lqc-flow-production-readiness-057-c/status.mjs';
import {assets} from './screen-assets.mjs';

const fail=(status,code)=>{throw Object.assign(Error(code),{status});};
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
const errorCode=e=>publicErrors.has(e?.message)?e.message:'PROTECTED_EXECUTION_HOLD';
async function body(req){
    if(req.headers['content-type']!=='application/json')fail(415,'JSON_REQUIRED');
    let n=0;const chunks=[];
    for await(const c of req){n+=c.length;if(n>16384)fail(413,'INPUT_TOO_LARGE');chunks.push(c);}
    try{return JSON.parse(Buffer.concat(chunks));}catch{fail(400,'JSON_INVALID');}
}
export async function openProductApi({owner,other,monitor,journal,plans,inspect,submit,observe,catalog}){
    const roles=new Map([[owner.toLowerCase(),'USER'],[other.toLowerCase(),'USER']]);
    let origin,hub,stepUp;
    // The real native chain handles are single-writer. Serialize local reads
    // and submission preparation without relaxing the persistent send fence.
    let queue=Promise.resolve();
    const exclusive=fn=>{
        const next=queue.then(fn,fn);queue=next.catch(()=>{});return next;
    };
    const tokenOf=req=>req.headers.cookie?.match(/(?:^|;\s*)lqc_local_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    function checkRisk(binding){
        const gate=monitor.admission({chain:binding.chain,service:binding.service,action:'SUBMIT'});
        if(gate.monitor!=='NO_MONITOR_BLOCK')fail(409,'RISK_HOLD');
    }
    async function checkPlan(id,account){
        const item=plans.get(id);
        if(!item||item.binding.owner!==account)fail(403,'ACCOUNT_SCOPE_DENIED');
        const binding=await inspect(item);
        if(JSON.stringify(binding)!==JSON.stringify(item.binding))fail(409,'STALE_EXECUTION_BINDING');
        checkRisk(binding);return item;
    }
    async function sessionView(account){
        const view=await observe(account);
        const requests=journal.rows(account);
        const routes=[];
        const permitted=[];
        for(const base of catalog.latestServices){
            const entries=[...plans.values()].filter(x=>x.binding.owner===account&&x.binding.service===base.service);
            let state=entries.length?'LOCAL_EXECUTION_HOLD':'BINDING_HOLD',reason=entries.length?'PROTECTED_EXECUTION_HOLD':'LIVE_BINDING_REQUIRED';
            for(const item of entries){
                const existing=requests.find(x=>x.id===item.binding.id);
                let rowState=existing?.state;
                if(!rowState){
                    try{await checkPlan(item.binding.id,account);rowState='ADMISSION_OPEN';}
                    catch(e){rowState=errorCode(e);}
                }
                if(rowState==='ADMISSION_OPEN'){state='ADMISSION_OPEN';reason=null;}
                else if(state!=='ADMISSION_OPEN'){reason=rowState;}
                permitted.push({id:item.binding.id,service:base.service,chain:item.binding.chain,summary:item.binding.terms,state:rowState});
            }
            routes.push({service:base.service,chain:base.chain,state,reason,approvedSelectors:base.executionSelectors.map(x=>x.selector)});
        }
        return {...view,requests,routes,plans:permitted,risk:{
            97:readStatus({monitor,session:{authenticated:true,role:roles.get(account)},method:'GET',chain:97}).body,
            31337:readStatus({monitor,session:{authenticated:true,role:roles.get(account)},method:'GET',chain:31337}).body}};
    }
    const server=createServer(async(req,res)=>{
        const reply=(status,value,headers={})=>res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}).end(JSON.stringify(value));
        try{
            if(req.headers.host!==new URL(origin).host)fail(403,'LOCAL_ORIGIN_REQUIRED');
            const url=new URL(req.url,origin),token=tokenOf(req);
            if(req.method==='GET'&&assets.has(url.pathname)){
                const [type,content]=assets.get(url.pathname);
                return res.writeHead(200,{'Content-Type':type,'Content-Security-Policy':"default-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",'Cache-Control':'no-store'}).end(content);
            }
            if(req.method==='GET'){
                const account=hub.session(token);
                if(url.pathname==='/api/account/portfolio'){
                    const value=await exclusive(async()=>{const view=await sessionView(account);if(hub.session(token)!==account)fail(403,'SESSION_CHANGED');return view;});
                    return reply(200,value);
                }
                fail(404,'NOT_FOUND');
            }
            if(req.method!=='POST'||req.headers.origin!==origin)fail(403,'LOCAL_ORIGIN_REQUIRED');
            const input=await body(req);
            if(url.pathname==='/api/challenge')return reply(200,hub.challenge(input.account));
            if(url.pathname==='/api/login'){
                const issued=await hub.login(input.account,input.nonce,input.signature);
                hub.logout(token);
                return reply(200,{authenticated:true},{'Set-Cookie':`lqc_local_session=${issued}; Path=/api; HttpOnly; SameSite=Strict`});
            }
            const account=hub.session(token);
            if(url.pathname==='/api/account/prepare'){
                const result=await exclusive(async()=>{
                    if(hub.session(token)!==account)fail(403,'SESSION_CHANGED');
                    const p=await checkPlan(input.id,account);
                    journal.prepare(p.binding);
                    return {binding:p.binding,challenge:stepUp.issue(token,'common-protected-execution',p.binding)};
                });
                return reply(200,result);
            }
            if(url.pathname==='/api/account/cancel'){
                const result=await exclusive(()=>{
                    const p=plans.get(input.id);
                    if(hub.session(token)!==account||!p||p.binding.owner!==account)fail(403,'ACCOUNT_SCOPE_DENIED');
                    if(!journal.cancel(p.binding))fail(409,'CANCEL_HOLD');
                    return {state:'CANCELLED'};
                });
                return reply(200,result);
            }
            if(url.pathname==='/api/account/submit'){
                const result=await exclusive(async()=>{
                    if(hub.session(token)!==account)fail(403,'SESSION_CHANGED');
                    const p=await checkPlan(input.id,account);
                    if(typeof input.hybrid!=='string'||!/^0x[0-9a-fA-F]{10652}$/.test(input.hybrid))fail(400,'HYBRID_SIGNATURE_REQUIRED');
                    await stepUp.check(token,'common-protected-execution',p.binding,input.proof);
                    await checkPlan(input.id,account);
                    if(hub.session(token)!==account)fail(403,'SESSION_CHANGED');
                    journal.claim(p.binding);
                    try{
                        const row=await submit(p,input.hybrid,{
                            seal:tx=>journal.seal(p.binding,tx),
                            write:(tx,write)=>journal.writeOnce(p.binding,tx,()=>{
                                if(hub.session(token)!==account)fail(403,'SESSION_CHANGED');
                                return monitor.handoff({chain:p.binding.chain,service:p.binding.service,action:'SUBMIT'},write);
                            }),
                            recheck:async()=>{if(hub.session(token)!==account)fail(403,'SESSION_CHANGED');await checkPlan(input.id,account);}
                        });
                        return {hash:row.hash,state:journal.result(p.binding,row.hash)};
                    }catch(e){journal.hold(p.binding);throw e;}
                });
                return reply(202,result);
            }
            fail(404,'NOT_FOUND');
        }catch(e){
            // Never print or return signed approval data, keys or another wallet's record.
            return reply(e.status??409,{error:e.status===403?'LOCAL_REQUEST_DENIED':errorCode(e)});
        }
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    origin='http://127.0.0.1:'+server.address().port;
    const verifyWallet=async(account,message,signature)=>roles.has(account)&&verifyMessage(message,signature).toLowerCase()===account;
    hub=createHub({scope:{origin,chainId:97,creator:other},verifyWallet,evidenceKey:randomBytes(32),
        roles:{revenue:other,finance:owner,content:other,appeal:owner}});
    stepUp=walletStepUp({origin,chainId:97,hub,verifyWallet});
    return {origin,exclusive,close:()=>new Promise(resolve=>server.close(()=>{hub.close();resolve();}))};
}
