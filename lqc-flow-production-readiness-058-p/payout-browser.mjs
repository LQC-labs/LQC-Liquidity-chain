import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';
import {openWalletBrowser,runMockWalletChecks} from '../support/chromium-wallet-boundary.mjs';

const injected=`(()=>{
 const listeners={};const pending=new Map();let seq=0;
 window.LQCLocalWallet={request(input){return new Promise((resolve,reject)=>{const id=++seq;pending.set(id,{resolve,reject});lqcWallet(JSON.stringify({id,...input}));});},
 on(name,cb){(listeners[name]??=[]).push(cb);}};
 window.__walletReply=(id,ok,value)=>{const p=pending.get(id);if(p){pending.delete(id);ok?p.resolve(value):p.reject(Error(value));}};
 window.__walletEvent=(name,value)=>{for(const cb of listeners[name]??[])cb(value);};
})();`;
export async function runBrowser(origin,{owner,other,manager,finance,walletSign,walletSignFinance,steps,beforeStep,afterStep,recovered,startMobile=false,deniedId,checkpointFile="BROWSER-CHECKPOINT.json",mockWallet=false}){
    const browser=await openWalletBrowser(origin);
    let ws,keepEvidence=false,seq=0,signer=owner,chain=97,layoutCapture=0,prepareCapture=0;
    const pending=new Map(),outgoing=[],errors=[],missing=[],approvals=[],views=[],layouts=[];
    try{
        const {ethers}=browser;
        ws=new WebSocket(browser.endpoint);
        await new Promise((res,rej)=>{ws.onopen=res;ws.onerror=rej;});
        const call=(method,params={})=>new Promise((resolve,reject)=>{
            const id=++seq;pending.set(id,{resolve,reject});ws.send(JSON.stringify({id,method,params}));
        });
        async function walletRequest(message){
            const {id,method,params}=JSON.parse(message.params.payload);
            let value,ok=true;
            try{
                if(method==='eth_accounts')value=[signer.address];
                else if(method==='eth_chainId')value=ethers.toQuantity(chain);
                else if(mockWallet)throw Error('WALLET_METHOD_DENIED');
                else if(method==='personal_sign'){
                    assert.equal(params[1].toLowerCase(),signer.address.toLowerCase());
                    value=await signer.signMessage(ethers.getBytes(params[0]));
                }else if(method==='lqc_signHybrid'){
                    const binding=params[0];
                    assert.equal(binding.owner.toLowerCase(),signer.address.toLowerCase());assert.equal(binding.chain,chain);
                    assert.ok([owner,manager,finance].some(w=>w.address.toLowerCase()===signer.address.toLowerCase()));
                    value=await walletSign(binding);
                    approvals.push({service:binding.service,chain,digest:binding.digest,mode:binding.admissionMode});
                }else if(method==='lqc_signNative'){
                    const binding=params[0];assert.equal(signer.address.toLowerCase(),finance.address.toLowerCase());assert.equal(binding.owner,signer.address.toLowerCase());
                    value=await signer.signTransaction(binding.nativeTx);
                    approvals.push({service:binding.service,chain,digest:binding.digest,mode:binding.admissionMode});
                }else if(method==='lqc_signFinanceVoteTx'){
                    const binding=params[0];assert.equal(signer.address.toLowerCase(),finance.address.toLowerCase());
                    value=await walletSignFinance(binding,params[1],signer);
                }else throw Error('WALLET_METHOD_DENIED');
            }catch{ok=false;value='APPROVAL_REJECTED';}
            await call('Runtime.evaluate',{contextId:message.params.executionContextId,
                expression:'window.__walletReply('+JSON.stringify(id)+','+JSON.stringify(ok)+','+JSON.stringify(value)+')'}).catch(()=>{});
        }
        ws.onmessage=ev=>{
            const m=JSON.parse(ev.data);
            if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error("CDP_COMMAND_FAILED")):p.resolve(m.result);}
            if(m.method==='Runtime.bindingCalled'&&m.params.name==='lqcWallet')walletRequest(m).catch(()=>{});
            if(m.method==='Runtime.exceptionThrown')errors.push("BROWSER_EXCEPTION");
            if(m.method==='Network.requestWillBeSent'&&/^https?:/.test(m.params.request.url)&&!m.params.request.url.startsWith(origin+'/'))outgoing.push("OUTSIDE_PRODUCT_ORIGIN");
            if(m.method==='Network.responseReceived'&&m.params.response.status===404)missing.push("RESOURCE_NOT_FOUND");
        };
        await call('Network.enable');await call('Runtime.enable');await call('Page.enable');
        await call('Runtime.addBinding',{name:'lqcWallet'});
        await call('Page.addScriptToEvaluateOnNewDocument',{source:injected});
        const js=async expression=>{
            const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
            if(r.exceptionDetails)throw Error("CDP_EVALUATION_FAILED");return r.result.value;
        };
        const until=async condition=>{
            for(let i=0;i<900;i++){if(await js(condition))return;await wait(80);}
            throw Error('Browser did not reach '+condition+'; current state '+await js('document.querySelector("#local-execution [role=status]")?.dataset.state'));
        };
        const click=selector=>js('document.querySelector('+JSON.stringify(selector)+').click()');
        const select=async(service,id)=>{
            await js('(()=>{const s=document.querySelector("#product-service");s.value='+JSON.stringify(service)+';s.dispatchEvent(new Event("change"));})()');
            await js('(()=>{const s=document.querySelector("#product-plan");s.value='+JSON.stringify(id)+';s.dispatchEvent(new Event("change"));})()');
            await until('![...document.querySelectorAll("#local-execution button")].filter(b=>b.id!=="create-draft")[0].disabled');
        };
        const login=async()=>{
            await click('#connect-account');
            await until('document.querySelector("#account-state").textContent==="FINALITY_HOLD"');
        };
        const readView=()=>js('fetch("/api/account/portfolio").then(r=>r.json())');
        const status='document.querySelector("#local-execution [role=status]").dataset.state';
        async function mobileLayout(shown){
            assert.equal(shown.admissionMode,'DIRECT_HYBRID_PAYOUT');assert.equal(shown.terms.amount,'15000000000000000000');assert.equal(shown.terms.maximumCost,'0');
            const capture=++layoutCapture;
            const suffix=capture===1?'':'-'+capture;
            for(const theme of ['dark','light']){
                if(await js('document.documentElement.dataset.spotTheme')!==theme)await click('#spotTheme');
                await until('document.documentElement.dataset.spotTheme==='+JSON.stringify(theme));
                const geometry=await js('({window:innerWidth,client:document.documentElement.clientWidth,visual:visualViewport.width,scroll:document.documentElement.scrollWidth})');
                assert.deepEqual(geometry,{window:390,client:390,visual:390,scroll:390});
                assert.deepEqual(await js('JSON.parse(document.querySelector("#local-execution pre").textContent)'),shown);
                const controls=[];
                for(const label of ['amount','review','confirm','cancel','fees','risk']){
                    const detail=await js(`(()=>{const label=${JSON.stringify(label)};const buttons=[...document.querySelectorAll('#local-execution button')].filter(b=>b.id!=='create-draft');const target={amount:document.querySelector('#product-amount'),review:buttons[0],confirm:buttons[1],cancel:document.querySelector('#cancel-review'),fees:document.querySelector('#local-execution pre'),risk:document.querySelector('#local-recovery')}[label];target.scrollIntoView({block:'center'});const r=target.getBoundingClientRect();const center=document.elementFromPoint((r.left+r.right)/2,(r.top+r.bottom)/2);const control=['amount','review','confirm','cancel'].includes(label);return {label,left:r.left,right:r.right,width:r.width,scroll:target.scrollWidth,client:target.clientWidth,horizontal:r.left>=-1&&r.right<=391&&target.scrollWidth<=target.clientWidth+2,reachable:!control||target.contains(center)};})()`);
                    assert.ok(detail.horizontal&&detail.reachable,label);controls.push(detail);
                }
                await js('[...document.querySelectorAll("#local-execution button")].filter(b=>b.id!=="create-draft")[1].scrollIntoView({block:"center"})');
                const screenshot=await call('Page.captureScreenshot',{format:'png'});
                browser.save('MOBILE-Space-cap-direct-'+theme+suffix+'.png',Buffer.from(screenshot.data,'base64'));
                layouts.push({theme,geometry,controls,bindingUnchanged:true,amount:shown.terms.amount,maximumGaslessCost:shown.terms.maximumCost});
            }
            if(await js('document.documentElement.dataset.spotTheme')!=='dark')await click('#spotTheme');
        }
        async function execute(service,id){
            await select(service,id);await js('[...document.querySelectorAll("#local-execution button")].filter(b=>b.id!=="create-draft")[0].click()');
            await until(status+'==="AWAITING_HYBRID_APPROVAL"');
            const shown=await js('JSON.parse(document.querySelector("#local-execution pre").textContent)');
            assert.equal(shown.id,id);assert.equal(shown.chain,chain);
            if(chain===31337)assert.ok(shown.ticketId&&shown.reservationBlockHash);
            if(await js('screen.width')===390)await mobileLayout(shown);
            await js('[...document.querySelectorAll("#local-execution button")].filter(b=>b.id!=="create-draft")[1].click()');
            await until(status+'==="CONFIRMATION_PENDING"||'+status+'==="PROTECTED_EXECUTION_HOLD"||'+status+'==="STALE_EXECUTION_BINDING"');assert.equal(await js(status),'CONFIRMATION_PENDING');
            const hash=await js('document.querySelector("#local-execution output").textContent');
            assert.match(hash,/^0x[0-9a-f]{64}$/);
            return hash;
        }

        const nav=()=>call('Page.navigate',{url:origin+'/api/account/screen'});
        if(mockWallet){
            const evidence=await runMockWalletChecks({call,js,nav,login,readView,owner,other,width:390,
                changeSigner:async target=>{
                    signer=target;
                    await js('window.__walletEvent("accountsChanged",'+JSON.stringify([target.address])+')');
                },
            });
            assert.deepEqual([outgoing,missing,errors,approvals],[[],[],[],[]]);
            browser.save('W5-09-WALLET-SMOKE.json',JSON.stringify(evidence,null,2)+'\n');
            keepEvidence=true;
            return evidence;
        }
        const completed=[];
        let currentWidth=0;
        async function switchAccount(target){
            signer=target;await js('window.__walletEvent("accountsChanged",'+JSON.stringify([target.address])+')');
            await until('document.querySelector("#account-state")?.textContent==="지갑 인증 필요"');
            await until('fetch("/api/account/portfolio").then(r=>[401,403].includes(r.status))');
            await login();
        }
        for(const [index,step] of steps.entries()){
            await beforeStep(step);
            const target=step.role==='finance'?finance:step.role==='manager'?manager:owner;
            const width=step.mobile?390:1280,mode=step.mobile?'dark':'light',chainId=step.chain??97;
            if(currentWidth!==width){
                currentWidth=width;chain=chainId;signer=target;
                await call('Emulation.setDeviceMetricsOverride',{width,height:step.mobile?844:900,deviceScaleFactor:1,mobile:!!step.mobile,screenWidth:width,screenHeight:step.mobile?844:900});
                await nav();await until('document.readyState==="complete"&&document.querySelector("#account-state")?.textContent==="지갑 인증 필요"');await login();
                if(await js('document.documentElement.dataset.spotTheme')!==mode)await click('#spotTheme');
                await until('document.documentElement.dataset.spotTheme==='+JSON.stringify(mode));
            }else{
                if(signer.address!==target.address)await switchAccount(target);
                if(chain!==chainId){chain=chainId;await js('window.__walletEvent("chainChanged",'+JSON.stringify(ethers.toQuantity(chain))+')');}
            }
            if(target===owner||target===manager){
                const scoped=await readView();
                assert.equal(scoped.finance?.[target===owner?'Space':'Creator'],undefined);
            }
            if(target===owner||target===manager){const separate=await readView();assert.equal(separate.legacyRewards.length,1);assert.equal(separate.legacyRewards[0].state,'HOLD');assert.equal(separate.legacyRewards[0].available,false);assert.ok(await js('document.querySelector(\"#portfolio-positions [data-kind=LEGACY_REWARD_HOLD]\")!==null'));}
            if(step.refresh)await js('[...document.querySelectorAll("#local-execution button")].filter(b=>b.id!=="create-draft")[2].click()');
            await js('(()=>{const s=document.querySelector("#product-service");s.value='+JSON.stringify(step.service)+';s.dispatchEvent(new Event("change"));document.querySelector("#product-operation").value='+JSON.stringify(step.operation)+';document.querySelector("#product-amount").value='+JSON.stringify(step.amount)+';})()');
            await until('!document.querySelector("#create-draft").disabled');await click('#create-draft');
            if(step.reject){await until(status+'==='+JSON.stringify(step.reject));completed.push({service:step.service,operation:step.operation,width,mode,rejected:step.reject,quota:(await readView()).quota?.count});continue;}
            await until(status+'==="TERMS_READY"||'+status+'==="PROTECTED_EXECUTION_HOLD"');assert.equal(await js(status),'TERMS_READY');
            const id=await js('document.querySelector("#product-plan").value'),base=await readView();
            if(step.prepareOnly){
                await select(step.service,id);await js('[...document.querySelectorAll("#local-execution button")].filter(b=>b.id!=="create-draft")[0].click()');await until(status+'==="AWAITING_HYBRID_APPROVAL"');
                const shown=await js('JSON.parse(document.querySelector("#local-execution pre").textContent)');assert.equal(shown.id,id);assert.equal(shown.admissionMode,'DIRECT_HYBRID_PAYOUT');assert.equal(base.quota.count,'5');
                const screen=await call('Page.captureScreenshot',{format:'png'});
                const capture=++prepareCapture;
                browser.save('DESKTOP-Space-cap-direct-prepare'+(capture===1?'':'-'+capture)+'.png',Buffer.from(screen.data,'base64'));
                keepEvidence=true;
                await click('#cancel-review');await until('fetch("/api/account/portfolio").then(r=>r.json()).then(v=>v.requests.some(x=>x.id==='+JSON.stringify(id)+'&&x.state==="CANCELLED"))');
                const after=await readView();assert.deepEqual(after.portfolio.positions,base.portfolio.positions);assert.equal(after.quota.count,'5');completed.push({service:step.service,operation:step.operation,width,mode,prepared:true,cancelled:true,quota:after.quota.count,admissionMode:shown.admissionMode});continue;
            }
            const hash=await execute(step.service,id),pending=await readView();
            assert.deepEqual(pending.portfolio.positions,base.portfolio.positions);
            assert.equal(pending.requests.find(x=>x.id===id).state,'CONFIRMATION_PENDING');
            await afterStep(step,id,hash);
            await js('[...document.querySelectorAll("#local-execution button")].filter(b=>b.id!=="create-draft")[2].click()');
            await until('Array.from(document.querySelectorAll("#transaction-state dd")).some(x=>x.textContent.includes('+JSON.stringify(hash)+')&&x.textContent.includes("LOCAL_EXECUTION_FINALIZED"))');
            const confirmed=await readView();assert.equal(confirmed.requests.find(x=>x.id===id).state,'LOCAL_EXECUTION_FINALIZED');if(step.requireCap){assert.equal(base.quota.count,'5');assert.equal(pending.quota.count,'5');assert.deepEqual(confirmed.quota,base.quota);}
            views.push({width,mode,service:step.service,operation:step.operation,chain:chainId,hash,approvalMode:approvals.at(-1).mode,pendingBeforeFinality:true,quota:confirmed.quota?.count??null,confirmedHeight:confirmed.confirmedSnapshots.find(x=>x.chain===chainId)?.height});
            completed.push(views.at(-1));
            browser.save('progress-'+index+'.json',JSON.stringify({views,approvals,completed,outgoing,missing,errors},null,2)+'\n');
            keepEvidence=true;
            const shot=await call('Page.captureScreenshot',{format:'png'});
            browser.save((step.mobile?'MOBILE-':'DESKTOP-')+index+'-'+step.service.replaceAll('/','-')+'-'+step.operation+'.png',Buffer.from(shot.data,'base64'));
        }
        if(currentWidth){
            await switchAccount(other);const view=await readView();assert.equal(view.portfolio.positions.length,0);assert.equal(view.requests.length,0);assert.equal(view.quota,null);
            if(deniedId){
                const rejected=await js('fetch("/api/account/prepare",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:'+JSON.stringify(deniedId)+'})}).then(r=>r.status)');
                assert.equal(rejected,403);
            }
        }
        assert.deepEqual([outgoing,missing,errors],[[],[],[]]);
        browser.save(checkpointFile,JSON.stringify({views,approvals,completed,outgoing,missing,errors},null,2)+'\n');
        keepEvidence=true;
        return {views,approvals,completed,layouts,otherWalletHidden:true,outgoing,missing,errors};
    }finally{
        try{ws?.close();}
        finally{await browser.close({retain:keepEvidence});}
    }
}
