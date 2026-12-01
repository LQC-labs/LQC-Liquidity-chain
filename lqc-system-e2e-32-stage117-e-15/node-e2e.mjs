import assert from 'node:assert/strict';
import {readFileSync,writeFileSync,renameSync} from 'node:fs';
import {spawn,spawnSync} from 'node:child_process';
import * as ethers from '../dex/node_modules/ethers/lib.esm/index.js';
import {createDirectGasClient} from './app/direct-gas-review.mjs';
import {createGaslessExecution} from './app/gasless-execution.mjs';
import {createSponsoredRelayClient,sponsorshipSigningPayload} from './app/sponsored-relay.mjs';

const port=18551, url='http://127.0.0.1:'+port;
const node=new ethers.JsonRpcProvider(url,97,{staticNetwork:true,batchMaxCount:1});
const rpc=(method,params=[])=>node.send(method,params);
const E=ethers.parseEther,Q=ethers.toQuantity,zero=ethers.ZeroAddress;
const owner=new ethers.Wallet(ethers.id('LQC 15 local-only participant'));
const GAS=2_500_000n, PRICE=2_000_000_000n, COST=GAS*PRICE;
const artifact=(name,file=name)=>JSON.parse(readFileSync(`out/${file}.sol/${name}.json`));
const read=path=>JSON.parse(readFileSync(path));
const save=(path,data)=>{writeFileSync(path+'.tmp',JSON.stringify(data,null,2));renameSync(path+'.tmp',path);};
const journal='local-journal.json', config='local-config.json';
const storage={getItem:k=>read(journal)[k]??null,setItem:(k,v)=>save(journal,{...read(journal),[k]:v})};
const locks={request:(_key,fn)=>fn()};
const now=async()=>Number((await node.getBlock('latest')).timestamp);
const receipt=async(hash)=>{
    for(let i=0;i<20;i++){
        const r=await rpc('eth_getTransactionReceipt',[hash]);
        if(r)return r;
        await new Promise(r=>setTimeout(r,50));
    }
    throw Error('Local transaction has no receipt');
};
const success=async tx=>{const r=await receipt((await tx).hash);assert.equal(r.status,'0x1');return r;};
const hashCode=async a=>ethers.keccak256(await node.getCode(a));
const use=(name,addr,signer=node)=>new ethers.Contract(addr,artifact(name).abi,signer);
const finalize=async r=>{
    let final=await rpc('eth_getBlockByNumber',['finalized',false]);
    if(BigInt(final.number)<BigInt(r.blockNumber))await rpc('anvil_mine',['0x46']);
    final=await rpc('eth_getBlockByNumber',['finalized',false]);
    assert.ok(BigInt(final.number)>=BigInt(r.blockNumber));
    assert.equal((await rpc('eth_getBlockByNumber',[r.blockNumber,false])).hash,r.blockHash);
};
function client(c){
    const profile=c.profile;
    const provider={request:({method,params=[]})=>method==='eth_accounts'?[c.payer]:rpc(method,params)};
    return createSponsoredRelayClient(provider,profile,storage,locks,ethers);
}
function signer(digest){return owner.signingKey.sign(digest).serialized;}
async function envelope(c,calls,token){
    const account=use('LQCSmartAccount',c.profile.account), relay=use('LQCSponsoredRelay',c.profile.relay);
    const auth={callsHash:await account.callsHash(calls),executor:relay.target,nonce:await account.nonce(),
        epoch:await account.epoch(),deadline:(await now())+120,maxGasPrice:String(PRICE)};
    const digest=await account.executionDigest(auth), sig=signer(digest);
    const sponsorship={account:account.target,payer:c.payer,token,maxTokenAmount:String(E('1000')),
        executionDigest:digest,executionSignatureHash:ethers.keccak256(sig),maxExecutionGas:'1500000',
        maxGas:String(GAS),maxGasPrice:String(PRICE),maxCost:String(COST),policyVersion:String(await relay.policyVersion())};
    const signed=sponsorshipSigningPayload(ethers,97,relay.target,sponsorship,auth.epoch);
    return {calls,auth,executionSignature:sig,sponsorship,
        sponsorshipSignature:signer(await account.signatureDigest(signed.digest))};
}
const recovery=(id,kind)=>{
    const res=spawnSync(process.execPath,['node-e2e.mjs','recover',id,kind],{encoding:'utf8'});
    if(res.status!==0)throw Error(res.stderr+res.stdout);
    return JSON.parse(res.stdout);
};
const one=(target,data)=>[{to:target,value:'0',data}];
async function setup(){
    const [gov,payer,guard,attestor]=await rpc('eth_accounts');
    const g=await node.getSigner(gov);
    const deployments=[];
    const deploy=async(name,args=[])=>{
        const a=artifact(name);
        const x=await new ethers.ContractFactory(a.abi,a.bytecode.object,g).deploy(...args);
        const r=await success(x.deploymentTransaction());
        deployments.push({contract:name,gasUsed:String(BigInt(r.gasUsed))});
        return x;
    };
    const token=await deploy('MockERC20',['Payment','PAY']);
    const f=await deploy('LQCAccountFactory');
    await success(f.create(owner.address,zero,zero,ethers.ZeroHash));
    const account=await f.predict(owner.address,zero,zero,ethers.ZeroHash);
    await success(token.mint(account,E('500')));
    const primary=await deploy('LocalQuote'),witness=await deploy('LocalQuote');
    const quote=await deploy('LQCGaslessNativePriceGuard',[primary.target,witness.target,500]);
    const policy=await deploy('LQCGaslessPolicy',[gov,guard,97,E('1'),COST,COST*20n,5]);
    const relay=await deploy('LQCSponsoredRelay',[gov,guard,f.target,policy.target,primary.target]);
    await success(policy.beginOwnershipTransfer(relay.target));await success(relay.acceptPolicy());
    await success(relay.setToken(token.target,true));await success(relay.setSponsor(payer,COST*20n));
    await success(relay.setSettlementAuthority(attestor));await success(relay.setMonthlyPolicy(quote.target,E('1000'),E('100'),E('50')));
    await success(relay.resume());
    const profile={chainId:97,account,relay:relay.target,runtimeHash:await hashCode(relay.target),
        factory:f.target,factoryRuntimeHash:await hashCode(f.target),accountRuntimeHash:await hashCode(account),
        maxGas:String(GAS),maxGasLimit:String(GAS),maxGasPrice:String(PRICE)};
    const c={profile,payer,gov,attestor,token:token.target};
    save(config,c);save(journal,{});
    save('local-deployment-gas.json',deployments);
    return c;
}
function direct(c){
    const provider={async request({method,params=[]}){
        if(method==='eth_accounts'||method==='eth_requestAccounts')return [owner.address];
        if(method==='eth_signTypedData_v4'){
            const data=JSON.parse(params[1]);const {EIP712Domain,...types}=data.types;
            return owner.signTypedData(data.domain,types,data.message);
        }
        if(method==='eth_sendTransaction'){
            const tx=params[0];
            return (await owner.connect(node).sendTransaction({to:tx.to,data:tx.data,value:BigInt(tx.value),
                nonce:Number(BigInt(tx.nonce)),gasPrice:BigInt(tx.gasPrice),gasLimit:BigInt(tx.gas),type:0})).hash;
        }
        return rpc(method,params);
    }};
    return createDirectGasClient(provider,c.profile,storage,locks,ethers);
}
async function run(){
    const c=await setup(), sponsor=client(c), ownerPay=direct(c);
    const flow=createGaslessExecution({sponsor,direct:ownerPay,profile:c.profile,locks,ethers});
    const token=use('MockERC20',c.token),relay=use('LQCSponsoredRelay',c.profile.relay);
    const manager=use('LQCGaslessBudgetManager',await relay.budgetManager()),acct=use('LQCSmartAccount',c.profile.account);
    const transfer=n=>one(c.token,token.interface.encodeFunctionData('transfer',[c.gov,E(n)]));
    const make=async n=>{
        const calls=transfer(n),signed=await envelope(c,calls,c.token);
        return {signed,input:{calls,deadline:signed.auth.deadline,gasLimit:String(GAS),maxGasPrice:String(PRICE)}};
    };
    const a=await make('60');
    await rpc('evm_setAutomine',[false]);
    const reviewed=await flow.review(a.signed,a.input);
    assert.equal(reviewed.mode,'SPONSORED');
    const submitted=await flow.submit(reviewed,true);
    await assert.rejects(flow.review(a.signed,a.input),/PaymentSubmissionUnresolved/);
    await rpc('anvil_mine',['0x1']);await rpc('evm_setAutomine',[true]);
    const r=await receipt(submitted.hash);await finalize(r);
    const journaled=(await sponsor.history()).at(-1);
    assert.deepEqual(recovery(journaled.id,'sponsor'),{status:'CONFIRMED',hash:submitted.hash});
    assert.equal(await relay.pendingUsdE18(),E('600'));
    assert.equal(await manager.pendingEmergencyUsdE18(),0n);
    assert.equal(await manager.monthlyBudgetStatusFor(E('0.0005'),true),true);
    console.log('PASS actual ordinary reservation, inactive emergency lane and pending cross-payment lock');

    await rpc('anvil_setBalance',[owner.address,Q(E('1'))]);
    const b=await make('70');
    const own=await flow.review(b.signed,b.input);
    assert.equal(own.mode,'DIRECT');
    assert.equal(own.reason,'MonthlySponsorshipUnavailable');
    assert.ok(BigInt(own.expectedGasWei)>0n&&BigInt(own.maximumGasWei)===COST);
    await assert.rejects(flow.submit(own,false),/SeparatePaymentApprovalRequired/);
    const paid=await flow.submit(own,true);
    await rpc('anvil_mine',['0x1']);await finalize(await receipt(paid.hash));
    const final=(await ownerPay.history()).at(-1);
    assert.deepEqual(recovery(final.id,'direct'),{status:'CONFIRMED',hash:paid.hash});
    assert.equal(await token.balanceOf(c.gov),E('130'));
    assert.equal(await acct.nonce(),2n);
    assert.equal(await relay.pendingUsdE18(),E('600'));
    await assert.rejects(flow.submit(own,true),/SeparatePaymentApprovalRequired/);
    console.log('PASS actual Anvil sponsorship-to-own-gas transition, separate fee consent, nonce and restart recovery');

    const tx=await rpc('eth_getTransactionByHash',[submitted.hash]),block=await rpc('eth_getBlockByNumber',[r.blockNumber,false]);
    const gas=BigInt(r.gasUsed)*BigInt(r.effectiveGasPrice);
    const settleRelay=relay.connect(await node.getSigner(c.attestor));
    const proof=[journaled.requestId,submitted.hash,r.blockHash,c.payer,r.blockNumber,block.timestamp,
        tx.nonce,r.gasUsed,r.effectiveGasPrice,COST,0,E('120000')];
    await success(settleRelay.settleCost(proof));
    await assert.rejects(settleRelay.settleCost.staticCall(proof));
    assert.equal(await relay.pendingUsdE18(),0n);
    const month=await manager.monthAt(block.timestamp);
    assert.equal(await manager.monthlySpentUsdE18(month),gas*120000n);
    assert.equal(await manager.emergencySpentUsdE18(month),0n);
    console.log('PASS actual finalized receipt costs settle once in the correct lane; direct gas excluded');
}
let child;
try{
    if(process.argv[2]==='recover'){
        const c=read(config),app=process.argv[4]==='direct'?direct(c):client(c);
        const r=await app.recover(process.argv[3]);
        console.log(JSON.stringify({status:r.status,hash:r.hash}));
    }else{
        child=spawn('/home/user/.foundry/bin/anvil',['--host','127.0.0.1','--port',String(port),
            '--chain-id','97','--timestamp','1000','--silent'],{stdio:'ignore'});
        for(let i=0;i<30;i++){
            try{await rpc('eth_chainId');break;}catch{await new Promise(r=>setTimeout(r,100));}
        }
        await run();
    }
} finally{node.destroy();if(child)child.kill();}
