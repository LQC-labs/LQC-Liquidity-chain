// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import * as e from '../../dex/node_modules/ethers/lib.esm/index.js';
import {encodeHeader,encodeReceipt} from '../../lqc-system-e2e-32-stage118-e-01/indexed-trie.mjs';
import {proofAt} from '../../lqc-system-e2e-32-stage118-e-04/proof-nodes.mjs';

import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createCoordinator,loopbackEtcd} from '../a06-6-5/etcd-coordinator.mjs';
import {createCoordinatedSigner} from '../a06-6-5/coordinated-signing.mjs';
import {operationGate,reviewSpace} from '../a06-6/readiness.mjs';
import {observeAuthority} from '../a06-2/authority-observation.mjs';
import {openLocalSpacePayouts} from '../a06-6-4/payout-service.mjs';
import {localWitness} from '../a05-5-5/witnesses.mjs';
import {initializeFencedLedger,openFencedLedger,captureInitializedJournal} from '../a06-6-4/fenced-ledger.mjs';
import {requestWitnessBundle} from '../a06-6-1/witness-client.mjs';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {prepareLocalFinanceBatch} from '../a06-6-2/finance-batch-sdk.mjs';

import {createLocalFinanceSigner} from '../a06-6-3/finance-signing.mjs';
import {createLocalFinanceCutover} from '../a06-6-4/finance-cutover.mjs';

const endpoint=process.argv[2];
const temp=mkdtempSync(join(tmpdir(),'lqc-a05-5-1-'));
let app,control,witnessWorker;
assert.match(endpoint,/^http:\/\/127\.0\.0\.1:\d+$/);
const node=new e.JsonRpcProvider(endpoint,31337,{staticNetwork:true,batchMaxCount:1,cacheTimeout:-1});
const rpc=(method,params=[])=>node.send(method,params);
const artifact=(name,file=name)=>{
    const root=file==='ServiceRevenueProof.t'||file==='CreatorIntegration.t'?
        '../build/.generated/fixtures/':'../build/.generated/vault/';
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
    const finance=new e.Wallet(e.id('local A-06.6.3 only Finance signer'),node);
    await rpc('anvil_setBalance',[finance.address,'0x56bc75e2d63100000']);
    const gov=await node.getSigner(2), reviewer=await node.getSigner(3);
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
    const batchArtifact=JSON.parse(readFileSync(new URL('./out/SpaceFinanceBatchV3.sol/SpaceFinanceBatchV3.json',import.meta.url)));
    const batch=await new e.ContractFactory(batchArtifact.abi,batchArtifact.bytecode.object,finance).deploy(finance.address);
    await wait(batch.deploymentTransaction());
    const vault=await deployBy('CreatorSpaceVault','CreatorSpaceVault',
        [treasury.address,batch.target,gov.address,legacy.target,attestor.address],gov);
    await wait(batch.bindVault(vault.target,await hash(vault.target)));
    const spaceArtifact=JSON.parse(readFileSync(new URL('./out/LQCCreatorSpaces.sol/LQCCreatorSpaces.json',import.meta.url)));
    const campaigns=await new e.ContractFactory(spaceArtifact.abi,spaceArtifact.bytecode.object,gov)
        .deploy(gov.address,treasury.address,vault.target,attestor.address);
    await wait(campaigns.deploymentTransaction());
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
    await wait(batch.confirmRevenue(vault.target,await vault.payoutEpoch(),eventId));
    const recovery=await deployBy('RecoveryFixture','CreatorIntegration.t',[],gov);
    await wait(vault.configurePayoutGate(risk.address,recovery.target));
    const gate=new e.Contract(await vault.payoutGate(),artifact('LQCPayoutGate').abi,risk);
    await wait(recovery.resume(gate.target));
    await wait(vault.bindPayoutExecutor(executor.address));
    await wait(vault.setPaymentsEnabled(true));
    const config={vault:vault.target,legacyVault:legacy.target,ledger:ledger.target,registry:registry.target,
        certificate:doc,runtimeHash:await hash(vault.target),roles:{treasury:treasury.address,approver:batch.target,
            activationAuthority:gov.address,payoutExecutor:executor.address,payoutGate:gate.target}};
    const recipients=[creator,space];
    const epoch=await vault.payoutEpoch();
    const deadline=BigInt((await node.getBlock('latest')).timestamp)+110n;
    const items=await Promise.all(recipients.map(async wallet=>{
        const id=await vault.rewardAt(wallet.address,0);
        const reward=await vault.rewards(id);
        const payout={id,asset:reward.asset,recipient:wallet.address,amount:reward.amount,nonce:0n,deadline};
        return {payout,digest:await vault.payoutDigest(payout)};
    }));
    items.sort((a,b)=>a.payout.id<b.payout.id?-1:1);
    const [first,last]=items;
    config.genesisHash=(await rpc('eth_getBlockByNumber',['0x0',false])).hash;
    config.authority={mode:'LOCAL_ONLY',registry:campaigns.target,registryHash:await hash(campaigns.target),
        gate:gate.target,gateHash:await hash(gate.target),space:1};
    let dbPath=join(temp,'batch.sqlite');
    await rpc('anvil_mine',['0x42']);
    witnessWorker=spawn('python3',['-B',resolve('../a06-6-1/witness-fixture.py')],{stdio:['pipe','pipe','inherit']});
    const lines=createInterface({input:witnessWorker.stdout})[Symbol.asyncIterator]();
    const setup=JSON.parse((await lines.next()).value);
    const fencePolicy={scope:`31337:${vault.target.toLowerCase()}:${config.genesisHash}`,
        deployment:'space-local',keys:setup.keys};
    initializeFencedLedger(dbPath,fencePolicy,await requestWitnessBundle(setup.endpoints));
    const journalPin=captureInitializedJournal(dbPath);
    control=openFencedLedger(dbPath,fencePolicy,journalPin);
    let lease=control.acquire('batch',55000);
    const witnessTransport=localWitness(endpoint);
    const open=lease=>openLocalSpacePayouts({endpoint,dbPath,config,witnessTransport,fencePolicy,lease,journalPin});
    app=await open(lease);
    const input={sdk:app,store:control,lease,rpc,vault:vault.target,batch:batch.target,
        operator:finance.address,batchRuntimeHash:await hash(batch.target),epoch,
        requests:items.map(({payout,digest})=>({id:payout.id,deadline:payout.deadline,digest}))};
    const reviewerKeys=[new e.Wallet(e.id('local conflict witness A')),new e.Wallet(e.id('local conflict witness B'))];
    const readWitness=(method,params)=>['eth_gasPrice','eth_estimateGas'].includes(method)
        ? node.send(method,params) : witnessTransport(method,params);
    const boundary=(witness=readWitness)=>createLocalFinanceSigner({sdk:app,store:control,lease,rpc,witness,
        policy:fencePolicy,witnessEndpoints:setup.endpoints,wallet:finance,vault:vault.target,batch:batch.target,
        batchRuntimeHash:input.batchRuntimeHash,recoveryAuthorities:reviewerKeys.map(key=>key.address)});


    const draft=await prepareLocalFinanceBatch(input);
    const firstNonce=BigInt(await rpc('eth_getTransactionCount',[finance.address,'latest']));
    const identity=await app.resolveSpaceAuthority(batch.target,first.payout.id);
    assert.deepEqual(identity.roles,['finance']);
    const observed=await observeAuthority({providers:[{operator:'primary',rpc},{operator:'local-http',rpc:witnessTransport}],
        chainId:31337,genesis:config.genesisHash,
        readState:async(read,pin)=>({runtime:e.keccak256(await read('eth_getCode',[vault.target,pin]))})});
    assert.equal(observed.state.runtime,config.runtimeHash);
    const attest=()=>requestWitnessBundle(setup.endpoints);
    const authority=createCoordinator(loopbackEtcd(process.env.LQC_A067_ETCD),fencePolicy);
    await authority.initialize(await attest(),String(firstNonce));
    const lock=await authority.acquire(30);
    let attempts=0;
    const signing=createCoordinatedSigner({authority,lock,attest,store:control,signer:{sign(...args){
        attempts++;
        return boundary().sign(...args);
    }}});
    const signed=await signing.sign(draft,firstNonce);
    const reconciliation=await signing.recover();
    assert.equal(reconciliation.reservation.status,'ISSUED');
    assert.equal(reconciliation.journalHash,signed.hash);
    await assert.rejects(signing.sign(draft,firstNonce),/Unresolved local Finance journal/);
    assert.equal(attempts,1);
    assert.equal(await vault.payoutApproval(first.payout.id),e.ZeroHash);
    assert.equal(BigInt(await rpc('eth_getTransactionCount',[finance.address,'pending'])),firstNonce);
    console.log('PASS authority and paired RPC bind real Space SDK, FinanceBatch, signer, SQLite and etcd without broadcast or retry');

    const transition=createLocalFinanceCutover({store:control,lease,rpc,witness:witnessTransport,
        policy:fencePolicy,endpoints:setup.endpoints,pins:{...config,finance:finance.address,batch:batch.target,
        firstNonce,vaultRuntimeHash:config.runtimeHash}});
    await transition.freeze(epoch);
    const restoredPath=join(temp,'restored.sqlite');
    witnessWorker.stdin.write(JSON.stringify({action:'restore',source:dbPath,
        destination:restoredPath,scope:fencePolicy.scope})+'\n');
    const restoredEvidence=JSON.parse((await lines.next()).value);
    assert.equal(restoredEvidence.activationAllowed,false);
    const restored=await openLocalSpacePayouts({endpoint,dbPath:restoredPath,witnessTransport,
        config:{...config,restoredSha256:restoredEvidence.sha256}});
    try{
        assert.equal(restored.reviewOnly,true);
        assert.equal(reviewSpace(restored,{}).status().operatingPayout,'BLOCKED');
        assert.equal(operationGate('broadcast',{}).allowed,false);
        await assert.rejects(restored.prepareApproval({id:first.payout.id,deadline}),/review-only/);
        await assert.rejects(authority.advance(lock,await attest()),/Unresolved reservation/);
    }finally{restored.close();}
    console.log('PASS authenticated restored SDK is review-only and pending nonce keeps cutover and operating payout locked');
} finally {
    app?.close();
    control?.close();
    witnessWorker?.stdin.end();
    node.destroy();
    rmSync(temp,{recursive:true,force:true});
}
