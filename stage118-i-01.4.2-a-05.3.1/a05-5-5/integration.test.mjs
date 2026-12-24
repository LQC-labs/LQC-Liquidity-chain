// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import * as e from '../../dex/node_modules/ethers/lib.esm/index.js';
import {encodeHeader,encodeReceipt} from '../../lqc-system-e2e-32-stage118-e-01/indexed-trie.mjs';
import {proofAt} from '../../lqc-system-e2e-32-stage118-e-04/proof-nodes.mjs';

import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openLocalSpacePayouts} from './payout-service.mjs';
import {localWitness} from './witnesses.mjs';
import {startLocalApp} from './local-app.mjs';
import {snapshot as legacySnapshot} from './original/migrate-recovery.mjs';
import {DatabaseSync} from 'node:sqlite';
import {walletVerifier} from '../../lqc-creator-core-04-continuity-isolated.xxvvr0/app/wallet-auth.mjs';
import {openLedger} from '../../lqc-creator-space-04/app/ledger.mjs';
import {spawn,spawnSync} from 'node:child_process';
import {createInterface} from 'node:readline';

const endpoint=process.argv[2];
const temp=mkdtempSync(join(tmpdir(),'lqc-a05-5-1-'));
let app, server, browser;
assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/);
const node=new e.JsonRpcProvider(endpoint,31337,{staticNetwork:true,batchMaxCount:1,cacheTimeout:-1});
const rpc=(method,params=[])=>node.send(method,params);
const artifact=(name,file=name)=>{
    const root=file==='ServiceRevenueProof.t'||file==='CreatorIntegration.t'?
        '../candidate/stage118-g-02/out-regression/':'../a05-4-3/out/';
    return JSON.parse(readFileSync(new URL(root+file+'.sol/'+name+'.json',import.meta.url)));
};
const wait=async tx=>{const receipt=await (await tx).wait();assert.equal(receipt.status,1);return receipt;};
try {
    assert.equal(await rpc('eth_chainId'),'0x7a69');
    assert.match(await rpc('web3_clientVersion'),/anvil/i);
    const signer=await node.getSigner(0);
    async function deploy(name,args=[],file=name) {
        const a=artifact(name,file);
        const c=await new e.ContractFactory(a.abi,a.bytecode.object,signer).deploy(...args);
        await wait(c.deploymentTransaction());return c;
    }
    const emitter=await deploy('RevenueEmitterFixture',[],'ServiceRevenueProof.t');
    const token=await deploy('MockERC20',['Fixture','FIX']);
    const verifier=await deploy('LQCServiceRevenueProof',[emitter.target,e.keccak256(await node.getCode(emitter.target)),31337,e.id('local fixture only'),2]);
    const tx=await wait(emitter.emitRevenue(7,token.target,100,{type:0}));
    const receipt=await rpc('eth_getTransactionReceipt',[tx.hash]);
    const block=await rpc('eth_getBlockByNumber',[receipt.blockNumber,false]);
    assert.deepEqual(block.transactions,[tx.hash]);
    const rawTx=await rpc('eth_getRawTransactionByHash',[tx.hash]);
    const rawReceipt=encodeReceipt(receipt);
    const logIndex=receipt.logs.findIndex(l=>l.topics[0]===emitter.interface.getEvent('ServiceRevenueReceived').topicHash);
    assert.equal(logIndex,0);
    const proof={height:receipt.blockNumber,txIndex:0,logIndex,header:encodeHeader(block),transaction:rawTx,receipt:rawReceipt,
        transactionNodes:proofAt([rawTx],0),receiptNodes:proofAt([rawReceipt],0)};
    await rpc('anvil_mine',['0x2']);
    const finance=await node.getSigner(1), gov=await node.getSigner(2), reviewer=await node.getSigner(3);
    const treasury=await node.getSigner(4), attestor=await node.getSigner(5), risk=await node.getSigner(8);
    const executor=await node.getSigner(9);
    const deployBy=async (name,file,args,owner)=>{
        const a=artifact(name,file);
        const contract=await new e.ContractFactory(a.abi,a.bytecode.object,owner).deploy(...args);
        await wait(contract.deploymentTransaction());
        return contract;
    };
    const doc=e.id('local certificate'), hash=address=>node.getCode(address).then(e.keccak256);
    const ledger=await deploy('LQCServiceRevenueLedger',[signer.address,finance.address]);
    const verifierHash=await hash(verifier.target);
    await wait(ledger.proposeVerifier(verifier.target,verifierHash));
    await wait(ledger.connect(finance).bindVerifier(verifier.target,verifierHash));
    const legacy=await deploy('LQCCreatorRewardVault',[treasury.address,finance.address,gov.address]);
    const vault=await deployBy('CreatorSpaceVault','CreatorSpaceVault',
        [treasury.address,finance.address,gov.address,legacy.target,attestor.address],gov);
    const campaigns=await deploy('CampaignFixture',[vault.target],'CreatorIntegration.t');
    const registry=new e.Contract(await vault.obligationRegistry(),artifact('CreatorObligationRegistry').abi,gov);
    const cutover=await rpc('eth_getBlockByNumber',['0x1',false]);
    await wait(registry.connect(attestor).proposeCertificate(await registry.certificate(doc,1,cutover.hash)));
    await wait(registry.acceptCertificate(doc,1,cutover.hash));
    const ledgerHash=await hash(ledger.target);
    const allocation=await deploy('LQCCreatorRevenueAllocation',[ledger.target,gov.address,reviewer.address,ledgerHash]);
    const allocationHash=await hash(allocation.target);
    await wait(ledger.proposeAllocator(allocation.target,allocationHash));
    await wait(ledger.connect(finance).bindAllocator(allocation.target,allocationHash));
    const creator=new e.Wallet(e.id('local creator')), space=new e.Wallet(e.id('local space'));
    const policy=[creator.address,space.address,treasury.address,await campaigns.campaign(1),3000,2000,doc];
    await wait(allocation.connect(reviewer).propose(7,policy));
    await wait(allocation.connect(gov).activate(7,policy));
    await wait(ledger.reportVerified(proof,0,doc));
    const eventId=await ledger.eventId(31337,tx.hash,0);
    await wait(ledger.connect(finance).review(eventId,true,doc));
    await wait(allocation.allocate(eventId));
    const alias=e.id('local legacy alias');
    const origin=[31337,tx.hash,0,emitter.target,block.hash];
    await wait(registry.connect(attestor).publish(origin,[token.target,creator.address,space.address,30,20],
        receipt.blockNumber,1,alias,e.id('local legacy space alias')));
    await wait(vault.bindSpaceRegistry(campaigns.target));
    await wait(vault.setAsset(token.target,true));
    await wait(vault.connect(attestor).setLegacyClearance(doc));
    await wait(vault.bindAuthenticatedRevenue(allocation.target,allocationHash,ledger.target,ledgerHash,
        verifier.target,verifierHash));
    await wait(token.mint(treasury.address,100));
    await wait(token.connect(treasury).approve(vault.target,50));
    await wait(vault.connect(treasury).fundRevenue(eventId));
    await wait(vault.connect(finance).confirmRevenue(eventId));
    const recovery=await deployBy('RecoveryFixture','CreatorIntegration.t',[],gov);
    await wait(vault.configurePayoutGate(risk.address,recovery.target));
    const gate=new e.Contract(await vault.payoutGate(),artifact('LQCPayoutGate').abi,risk);
    await wait(recovery.resume(gate.target));
    await wait(vault.bindPayoutExecutor(executor.address));
    await wait(vault.setPaymentsEnabled(true));
    const config={vault:vault.target,legacyVault:legacy.target,ledger:ledger.target,registry:registry.target,
        certificate:doc,runtimeHash:await hash(vault.target),roles:{treasury:treasury.address,approver:finance.address,
            activationAuthority:gov.address,payoutExecutor:executor.address,payoutGate:gate.target}};
    const dbPath=join(temp,'payout.sqlite');
    // A distinct original-V2 liability stays in its own contract and journal scope.
    const legacyRecipient=space.address,legacySource=e.id('separate V2 liability');
    await wait(legacy.connect(gov).setAsset(token.target,true));
    await wait(token.connect(treasury).approve(legacy.target,5));
    await wait(legacy.connect(treasury).fund(doc,2,token.target,5));
    await wait(legacy.connect(finance).confirm(legacySource,doc,2,token.target,legacyRecipient,5));
    const legacyRewardId=await legacy.rewardAt(legacyRecipient,0);
    config.legacyRuntimeHash=await hash(legacy.target);
    config.genesisHash=(await rpc('eth_getBlockByNumber',['0x0',false])).hash;
    const reviewers=[new e.Wallet(e.id('local UI reviewer one')),new e.Wallet(e.id('local UI reviewer two'))];
    config.recoveryAuthorities=reviewers.map(wallet=>wallet.address);
    async function openBrowser(){
        const windowsNode='/mnt/c/Program Files/nodejs/node.exe';
        const executable=process.env.LQC_BROWSER_NODE||windowsNode;
        const native=executable.endsWith('.exe'), file=new URL('../a05-5-3/chromium-worker.cjs',import.meta.url).pathname;
        const browserFile=native?await new Promise((resolve,reject)=>{
            const child=spawn('wslpath',['-w',file]);
            let output=''; child.stdout.on('data',chunk=>output+=chunk);
            child.once('error',reject);
            child.once('exit',code=>code===0?resolve(output.trim()):reject(Error('Cannot map browser runner path')));
        }):file;
        browser=spawn(executable,[browserFile],{stdio:['pipe','pipe','inherit']});
        browser.stdin.on('error',()=>{});
        const ended=new Promise((_,reject)=>{
            browser.once('error',reject);
            browser.once('exit',code=>reject(Error('Browser worker exited: '+code)));
        });
        const lines=createInterface({input:browser.stdout})[Symbol.asyncIterator]();
        const read=async()=>{
            const next=await Promise.race([lines.next(),ended,new Promise((_,reject)=>{
                    const timer=setTimeout(()=>reject(Error('Browser response timed out')),18000);timer.unref();
                })]);
            if(next.done)throw Error('Browser closed');
            const data=JSON.parse(next.value);
            if(data.error)throw Error(data.error);
            return data;
        };
        assert.equal((await read()).ready,true);
        return async(method,params)=>{
            browser.stdin.write(JSON.stringify({method,params})+'\n');
            return (await read()).result;
        };
    }
    let send;
    async function evaluate(expression,awaitPromise=false){
        const value=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise});
        if(value.exceptionDetails)throw Error(value.exceptionDetails.text);
        return value.result.value;
    }
    async function until(expression,awaitPromise=false){
        for(let attempt=0;attempt<60;attempt++){
            if(await evaluate(expression,awaitPromise))return;
            await new Promise(resolve=>setTimeout(resolve,75));
        }
        throw Error('Browser condition not reached: '+expression);
    }
    const real=localWitness(endpoint);
    const connect=(path=dbPath,restoredSha256)=>openLocalSpacePayouts({endpoint,dbPath:path,config:{...config,restoredSha256},witnessTransport:real});
    await rpc('anvil_mine',['0x42']);
    app=await connect();
    const id=await vault.rewardAt(creator.address,0);
    const {context}=await app.inspect(id);
    const deadline=BigInt((await node.getBlock('latest')).timestamp)+95n;
    await app.requestApproval(context,deadline,async()=>{});
    const plan=await app.prepareApproval({id,deadline});
    await wait(finance.sendTransaction(plan.unsigned));
    await wait(gate.permitWithEvidence(plan.digest,await gate.policyVersion(),await gate.epoch(),doc,deadline));
    const execution={id,deadline,expectedDigest:plan.digest,signature:creator.signingKey.sign(plan.digest).serialized};
    const {key,unsigned}=await app.reserveExecution(execution);
    await assert.rejects(app.reserveExecution(execution),/Duplicate/);
    const sent=await wait(executor.sendTransaction(unsigned));
    // Mine enough for Anvil finality, then keep the resulting timestamps within finalized-head policy.
    await rpc('anvil_mine',['0x42']);
    const challenge=await app.recover(key);
    const signatures=await Promise.all(reviewers.map(w=>w.signMessage(challenge.message)));
    assert.equal(await app.recover(key,signatures),'PAID');
    assert.equal(await token.balanceOf(creator.address),30n);
    console.log('PASS Space reservation and approval consumption with original A-04.11 and actual Anvil receipt');
    app.close();
    app=undefined;
    const scope=`31337:${vault.target.toLowerCase()}:${config.genesisHash}`;
    assert.throws(()=>legacySnapshot(dbPath),/no such table/);
    const journal=openLedger(dbPath);
    const source=journal.load();
    assert.equal(source.state.spaceApprovalRequests.size,1);
    assert.equal(source.state.spacePayouts.size,1);
    assert.equal(source.state.spacePayouts.get(key).hash,sent.hash);
    journal.close();
    // A malformed journal with a repeated consumption must fail validation before signing.
    const badPath=join(temp,'bad.sqlite');
    const bad=openLedger(badPath);
    const old=bad.load();
    const row=source.state.spacePayouts.get(key);
    const duplicate=e.id('duplicate reward');
    source.state.spacePayouts.set(`31337:${vault.target.toLowerCase()}:${duplicate}`,
        {...row,request:{...row.request,id:duplicate}});
    assert.ok(bad.commit(old.revision,source.state));
    bad.close();
    const snapshot=spawnSync('python3',['-B','-c','from space_restore import snapshot; import sys; snapshot(*sys.argv[1:])',
        badPath,join(temp,'bad-backup.sqlite'),scope],{encoding:'utf8',env:{...process.env,PYTHONPATH:'original'}});
    assert.equal(snapshot.status,1);
    assert.match(snapshot.stderr,/consumption mismatch/);
    console.log('PASS A-04.16 incompatible legacy schema and duplicate settlement rejected without migration');
    const result=spawnSync('python3',['-B','restore-e2e.py',temp,dbPath,scope],{encoding:'utf8',
        env:{...process.env,PYTHONPATH:'original'},timeout:30000});
    process.stdout.write(result.stdout);
    assert.equal(result.status,0,result.stderr);
    const restoredPath=join(temp,'restored.sqlite');
    await assert.rejects(connect(),/requires authenticated restore/);
    await assert.rejects(connect(restoredPath,'0'.repeat(64)),/digest mismatch/);
    const approvedDigest=result.stdout.match(/^RESTORED_SHA256 ([a-f0-9]{64})$/m)[1];
    app=await connect(restoredPath,approvedDigest);
    assert.equal(app.reviewOnly,true);
    assert.equal(await app.recover(key,signatures),'PAID');
    await assert.rejects(app.reserveExecution(execution),/review-only/);
    await assert.rejects(app.prepareApproval({id,deadline}),/review-only/);
    await assert.rejects(app.requestApproval(context,deadline,async()=>{}),/review-only/);
    await assert.rejects(node.call(plan.unsigned));
    const check=new DatabaseSync(restoredPath,{readOnly:true});
    try {assert.equal(check.prepare('SELECT revision FROM ledger').get().revision,source.revision);}
    finally {check.close();}
    console.log('PASS restored approvals cannot execute or mutate consumption and old Vault approval reverts');

    const unpaid=await vault.rewardAt(space.address,0);
    server=await startLocalApp({sdk:app,rewardId:unpaid,legacyRewardId,
        vaults:{space:vault.target,legacy:legacy.target},verifyWallet:walletVerifier(node,31337),
        membership:async()=>[]});
    const appOrigin=server.url;
    const route=async(path,body,cookie)=>fetch(appOrigin+path,{...(body&&{method:'POST',body:JSON.stringify(body)}),
        headers:{...(cookie&&{cookie}),...(body&&{origin:appOrigin,'content-type':'application/json'})}});
    const loginProof=await (await route('/wallet/space/challenge',{account:finance.address})).json();
    const login=await route('/wallet/space/login',{account:finance.address,nonce:loginProof.nonce,
        signature:await finance.signMessage(loginProof.message)});
    assert.equal(login.status,200);
    const cookie=login.headers.get('set-cookie').split(';')[0];
    const view=await (await route('/payout-api/space',null,cookie)).json();
    assert.equal(view.space.status,'UNPAID');
    assert.equal(view.canRequest,false);
    assert.equal((await route('/wallet/space/approve',{context:view.space.context},cookie)).status,401);
    assert.equal((await route('/send',{},cookie)).status,404);
    send=await openBrowser();
    await send('Page.addScriptToEvaluateOnNewDocument',{source:`
      window.ethereum={on(){},request({method,params}){
        if(method==='eth_chainId')return '0x7a69';
        if(method==='eth_accounts'||method==='eth_requestAccounts')return [${JSON.stringify(finance.address)}];
        if(method==='personal_sign')return new Promise(resolve=>{window.pendingWalletSignature={params,resolve};});
      }};`});
    await send('Page.navigate',{url:appOrigin+'/space.html'});
    await until('document.querySelectorAll("[data-space]").length===10');
    await evaluate('document.querySelector("[data-connect]").click()');
    await until('Boolean(window.pendingWalletSignature)');
    const [message]=await evaluate('window.pendingWalletSignature.params');
    const signed=await finance.signMessage(e.toUtf8String(message));
    await evaluate(`window.pendingWalletSignature.resolve(${JSON.stringify(signed)});`);
    await until('document.querySelector("[data-fields]").textContent.includes("미지급 보상")');
    assert.equal(await evaluate('document.querySelector("[data-review]").disabled'),true);
    assert.equal(await legacy.migrationSealed(),false);
    assert.equal(await legacy.outstandingRewards(),1n);
    assert.equal((await vault.rewards(unpaid))[6],false);
    console.log('PASS authenticated Chromium review of restored pending liability, no approval or payout authority');
} finally {
    browser?.stdin.end();
    await server?.close();
    app?.close();
    node.destroy();
    rmSync(temp,{recursive:true,force:true});
}
