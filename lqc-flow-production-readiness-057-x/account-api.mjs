import {createServer} from 'node:http';
import {once} from 'node:events';
import {randomBytes} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {verifyMessage} from '../dex/node_modules/ethers/lib.esm/index.js';
import {createHub} from '../lqc-system-e2e-32-stage107-candidate/app/creator-hub.mjs';
import {walletStepUp} from '../lqc-system-e2e-32-stage107-candidate/app/step-up.mjs';
import {readStatus} from '../lqc-flow-production-readiness-057-c/status.mjs';

const fail=(status,code)=>{throw Object.assign(Error(code),{status});};
const read=p=>readFileSync(new URL(p,import.meta.url));
const screen=read('../lqc-flow-production-readiness-052-c/product/one-account-ui-001/index.html').toString()
    .match(/<section[^>]+id="local-recovery"[\s\S]*?<\/section>/)?.[0];
if(!screen)throw Error('RECOVERY_PANEL_SOURCE_CHANGED');
const html=`<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>One LQC Account</title><link rel="icon" href="/api/account/icon"><link rel="stylesheet" href="/api/account/layout.css"><main>${screen}
<section id="common-account"><h2>One LQC Account</h2><p id="account-state"></p><dl id="wallet-positions"></dl></section></main>
<script type="module" src="/api/account/view.mjs"></script></html>`;
const assets=new Map([
    ['/api/account/screen',['text/html; charset=utf-8',html]],
    ['/api/account/icon',['image/x-icon',read('../lqc-flow-production-readiness-038-e3/candidate/lqc-flow-production-readiness-038-a/fixtures/favicon.ico')]],
    ['/api/account/layout.css',['text/css',read('../one-account-ui-001/account.css')]],
    ['/api/account/view.mjs',['text/javascript',read('./account-view.mjs')]],
    ['/api/account/status.mjs',['text/javascript',read('../lqc-flow-production-readiness-057-c/status.mjs').toString().replace('../lqc-flow-production-readiness-054-p/recovery-panel.mjs','./panel.mjs')]],
    ['/api/account/panel.mjs',['text/javascript',read('../lqc-flow-production-readiness-054-p/recovery-panel.mjs')]]
]);
async function body(req){
    if(req.headers['content-type']!=='application/json')fail(415,'JSON_REQUIRED');
    let n=0;const chunks=[];
    for await(const c of req){n+=c.length;if(n>8192)fail(413,'INPUT_TOO_LARGE');chunks.push(c);}
    return JSON.parse(Buffer.concat(chunks));
}

export async function openAccountApi({owner,other,monitor,journal,plans,inspect,submit,observe}){
    const roles=new Map([[owner.toLowerCase(),'USER'],[other.toLowerCase(),'USER']]);
    let origin,hub,stepUp;
    const tokenOf=req=>req.headers.cookie?.match(/(?:^|;\s*)lqc_local_session=([a-f0-9]{64})(?:;|$)/)?.[1];
    const checkPlan=async(id,account)=>{
        const item=plans.get(id);
        if(!item||item.binding.owner!==account)fail(403,'ACCOUNT_SCOPE_DENIED');
        const binding=await inspect(item);
        if(JSON.stringify(binding)!==JSON.stringify(item.binding))fail(409,'STALE_EXECUTION_BINDING');
        const gate=monitor.admission({chain:binding.chain,service:binding.service,action:'SUBMIT'});
        if(gate.monitor!=='NO_MONITOR_BLOCK')fail(409,'RISK_HOLD');
        return item;
    };
    const server=createServer(async(req,res)=>{
        const reply=(status,value,headers={})=>res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',...headers}).end(JSON.stringify(value));
        try{
            if(req.headers.host!==new URL(origin).host)fail(403,'LOCAL_ORIGIN_REQUIRED');
            const url=new URL(req.url,origin),token=tokenOf(req);
            if(req.method==='GET'&&assets.has(url.pathname)){
                const [type,content]=assets.get(url.pathname);
                return res.writeHead(200,{'Content-Type':type,'Content-Security-Policy':"default-src 'self'; object-src 'none'; frame-ancestors 'none'",'Cache-Control':'no-store'}).end(content);
            }
            if(req.method==='GET'){
                const account=hub.session(token);
                if(url.pathname==='/api/account/portfolio'){
                    const p=await observe(account);
                    return reply(200,{portfolio:p,requests:journal.rows(account),risk:readStatus({monitor,session:{authenticated:true,role:roles.get(account)},method:'GET',chain:97}).body});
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
                const p=await checkPlan(input.id,account);
                journal.prepare(p.binding);
                return reply(200,{binding:p.binding,challenge:stepUp.issue(token,'common-protected-execution',p.binding)});
            }
            if(url.pathname==='/api/account/submit'){
                const p=await checkPlan(input.id,account);
                await stepUp.check(token,'common-protected-execution',p.binding,input.proof);
                await checkPlan(input.id,account);
                if(hub.session(token)!==account)fail(403,'ACCOUNT_CHANGED');
                journal.claim(p.binding);
                try{
                    const row=await submit(p,{
                        seal:tx=>journal.seal(p.binding,tx),
                        write:(tx,write)=>journal.writeOnce(p.binding,tx,()=>{
                            if(monitor.admission({chain:p.binding.chain,service:p.binding.service,action:'SUBMIT'}).monitor!=='NO_MONITOR_BLOCK')fail(409,'RISK_HOLD');
                            write();
                        })
                    });
                    return reply(202,{hash:row.hash,state:journal.result(p.binding,row.hash)});
                }catch(e){journal.hold(p.binding);throw e;}
            }
            fail(404,'NOT_FOUND');
        }catch(e){
            // Log the fixed outcome without request, wallet, signature or upstream data.
            const status=e.status??409;
            const error=status===403?'LOCAL_REQUEST_DENIED':'PROTECTED_EXECUTION_HOLD';
            console.log('Account API',error);
            return reply(status,{error});
        }
    });
    server.listen(0,'127.0.0.1');await once(server,'listening');
    origin='http://127.0.0.1:'+server.address().port;
    const verifyWallet=async(account,message,signature)=>roles.has(account)&&verifyMessage(message,signature).toLowerCase()===account;
    hub=createHub({scope:{origin,chainId:97,creator:other},verifyWallet,evidenceKey:randomBytes(32),
        roles:{revenue:other,finance:owner,content:other,appeal:owner}});
    stepUp=walletStepUp({origin,chainId:97,hub,verifyWallet});
    return {origin,close:()=>new Promise(resolve=>server.close(()=>{hub.close();resolve();}))};
}
