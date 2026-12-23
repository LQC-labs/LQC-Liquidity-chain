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
export async function runBrowser(origin,{owner,other,walletSign,spotId,cancelId,sourceId,afterSpot,afterSource,mockWallet=false}){
    const browser=await openWalletBrowser(origin);
    let ws,keepEvidence=false,seq=0,signer=owner,chain=97;
    const pending=new Map(),outgoing=[],errors=[],missing=[],approvals=[],views=[];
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
                    assert.equal(signer.address.toLowerCase(),owner.address.toLowerCase());
                    value=await walletSign(binding);
                    approvals.push({service:binding.service,chain,digest:binding.digest});
                }else throw Error('WALLET_METHOD_DENIED');
            }catch{ok=false;value='APPROVAL_REJECTED';}
            await call('Runtime.evaluate',{contextId:message.params.executionContextId,
                expression:'window.__walletReply('+JSON.stringify(id)+','+JSON.stringify(ok)+','+JSON.stringify(value)+')'}).catch(()=>{});
        }
        ws.onmessage=ev=>{
            const m=JSON.parse(ev.data);
            if(m.id&&pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);m.error?p.reject(Error('CDP_COMMAND_FAILED')):p.resolve(m.result);}
            if(m.method==='Runtime.bindingCalled'&&m.params.name==='lqcWallet')walletRequest(m).catch(()=>{});
            if(m.method==='Runtime.exceptionThrown')errors.push('BROWSER_EXCEPTION');
            if(m.method==='Network.requestWillBeSent'&&/^https?:/.test(m.params.request.url)&&!m.params.request.url.startsWith(origin+'/'))outgoing.push('OUTSIDE_PRODUCT_ORIGIN');
            if(m.method==='Network.responseReceived'&&m.params.response.status===404)missing.push('RESOURCE_NOT_FOUND');
        };
        await call('Network.enable');await call('Runtime.enable');await call('Page.enable');
        await call('Runtime.addBinding',{name:'lqcWallet'});
        await call('Page.addScriptToEvaluateOnNewDocument',{source:injected});
        const js=async expression=>{
            const r=await call('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
            if(r.exceptionDetails)throw Error('CDP_EVALUATION_FAILED');return r.result.value;
        };
        const until=async condition=>{
            for(let i=0;i<700;i++){if(await js(condition))return;await wait(80);}
            throw Error('Browser did not reach '+condition);
        };
        const click=selector=>js('document.querySelector('+JSON.stringify(selector)+').click()');
        const select=async(service,id)=>{
            await js('(()=>{const s=document.querySelector("#product-service");s.value='+JSON.stringify(service)+';s.dispatchEvent(new Event("change"));})()');
            await js('(()=>{const s=document.querySelector("#product-plan");s.value='+JSON.stringify(id)+';s.dispatchEvent(new Event("change"));})()');
            await until('!document.querySelector("#local-execution button").disabled');
        };
        const login=async()=>{
            await click('#connect-account');
            await until('document.querySelector("#account-state").textContent==="FINALITY_HOLD"');
        };
        const readView=()=>js('fetch("/api/account/portfolio").then(r=>r.json())');
        const status='document.querySelector("#local-execution [role=status]").dataset.state';
        async function execute(service,id){
            await select(service,id);await click('#local-execution button');
            await until(status+'==="AWAITING_HYBRID_APPROVAL"');
            const shown=await js('JSON.parse(document.querySelector("#local-execution pre").textContent)');
            assert.equal(shown.id,id);assert.equal(shown.chain,chain);
            if(chain===31337)assert.ok(shown.ticketId&&shown.reservationBlockHash);
            await click('#local-execution button:nth-of-type(2)');
            await until(status+'==="CONFIRMATION_PENDING"');
            const hash=await js('document.querySelector("#local-execution output").textContent');
            assert.match(hash,/^0x[0-9a-f]{64}$/);
            return hash;
        }
        const nav=()=>call('Page.navigate',{url:origin+'/api/account/screen'});
        if(mockWallet){
            const evidence=await runMockWalletChecks({call,js,nav,login,readView,owner,other,width:1280,
                changeSigner:async target=>{
                    signer=target;
                    await js('window.__walletEvent("accountsChanged",'+JSON.stringify([target.address])+')');
                },
            });
            assert.deepEqual([outgoing,missing,errors,approvals],[[],[],[],[]]);
            browser.save('W5-01-WALLET-SMOKE.json',JSON.stringify(evidence,null,2)+'\n');
            keepEvidence=true;
            return evidence;
        }
        await call('Emulation.setDeviceMetricsOverride',{width:1280,height:900,deviceScaleFactor:1,mobile:false});
        await nav();await until('document.readyState==="complete"&&document.querySelector("#account-state")?.textContent==="지갑 인증 필요"');
        await login();
        const base=await readView();
        assert.equal(base.routes.length,11);assert.equal(base.quota.count,'4');
        // Review/cancel through existing form. No hybrid signature or transport.
        await select('Spot',cancelId);await click('#local-execution button');await until(status+'==="AWAITING_HYBRID_APPROVAL"');
        await click('#cancel-review');await until(status+'==="CANCELLED"');
        await until('(document.querySelector("#transaction-state").textContent||"").includes("CANCELLED")');
        const spotHash=await execute('Spot',spotId);
        const pendingSpot=await readView();assert.equal(pendingSpot.quota.count,'5');
        assert.deepEqual(pendingSpot.portfolio.positions,base.portfolio.positions);
        await afterSpot(spotHash);
        await click('#local-execution button:nth-of-type(3)');await until('document.querySelector("#transaction-state").textContent.includes("LOCAL_EXECUTION_FINALIZED")');
        const confirmedSpot=await readView();assert.equal(confirmedSpot.quota.count,'5');
        assert.ok(confirmedSpot.plans.some(x=>x.id===sourceId&&x.state==='ADMISSION_OPEN'));
        assert.ok(confirmedSpot.plans.some(x=>x.service==='Spot'&&x.state==='COMMON_QUOTA_EXHAUSTED'));
        const light=await js('document.documentElement.dataset.spotTheme');
        if(light!=='light')await click('#spotTheme');
        await until('document.documentElement.dataset.spotTheme==="light"');
        const desktop=await call('Page.captureScreenshot',{format:'png'});
        browser.save('DESKTOP-LIGHT.png',Buffer.from(desktop.data,'base64'));
        views.push({width:1280,mode:'light',service:'Spot',hash:spotHash,hybrid:true,receiptPendingBeforeFinality:true,quotaCount:5});

        // Actual mobile execution uses the same wallet identity and reserved
        // source ticket. Full quota does not invalidate an allocated slot.
        chain=31337;
        await call('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
        await nav();await until('document.readyState==="complete"&&document.querySelector("#account-state")?.textContent==="지갑 인증 필요"');
        await login();const beforeSource=await readView();
        await click('#spotTheme');await until('document.documentElement.dataset.spotTheme==="dark"');
        const intentHash=await execute('Intent/Solver',sourceId);
        const pendingIntent=await readView();assert.equal(pendingIntent.quota.count,'5');
        assert.deepEqual(pendingIntent.portfolio.positions,beforeSource.portfolio.positions);
        await afterSource(intentHash);
        await click('#local-execution button:nth-of-type(3)');
        await until('document.querySelector("#transaction-state").textContent.includes("LOCAL_EXECUTION_FINALIZED")&&document.querySelector("#portfolio-positions").textContent.includes("RESERVATION")');
        const confirmedSource=await readView();
        assert.equal(confirmedSource.requests.find(x=>x.id===sourceId).state,'LOCAL_EXECUTION_FINALIZED');
        assert.equal(confirmedSource.costs.find(x=>x.id===sourceId).state,'FINALITY_HOLD');
        assert.equal(confirmedSource.quota.count,'5');
        assert.ok(confirmedSource.portfolio.positions.some(x=>x.chain===31337&&x.kind==='RESERVATION'&&!x.available));
        const mobile=await call('Page.captureScreenshot',{format:'png'});
        browser.save('MOBILE-DARK.png',Buffer.from(mobile.data,'base64'));
        views.push({width:390,mode:'dark',service:'Intent/Solver',hash:intentHash,hybrid:true,receiptPendingBeforeFinality:true,quotaCount:5});
        signer=other;await js('window.__walletEvent("accountsChanged",'+JSON.stringify([other.address])+')');
        await login();const isolated=await readView();
        assert.equal(isolated.portfolio.positions.length,0);assert.equal(isolated.requests.length,0);assert.equal(isolated.plans.length,0);assert.equal(isolated.quota,null);
        const denied=await js('fetch("/api/account/prepare",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id:'+JSON.stringify(sourceId)+'})}).then(r=>r.status)');
        assert.equal(denied,403);
        assert.deepEqual([outgoing,missing,errors],[[],[],[]]);
        assert.equal(approvals.length,2);
        keepEvidence=true;
        return {views,approvals,otherWalletHidden:true,oldReviewCancelled:true,outgoing,missing,errors};
    }finally{
        try{ws?.close();}
        finally{await browser.close({retain:keepEvidence});}
    }
}
