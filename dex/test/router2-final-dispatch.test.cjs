const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');
const root=process.env.LQC_REVIEW_REPO||path.resolve(__dirname,'../..');
const ethers=require(root+'/lqc-system-e2e-32-stage107-candidate/app/vendor/ethers.umd.min.js');
const app=fs.readFileSync(path.join(__dirname,'../app/app.js'),'utf8');
const sdkSrc=fs.readFileSync(root+'/dex/app/router-sdk.js','utf8');
const addr=n=>ethers.getAddress('0x'+n.toString(16).padStart(40,'0'));
const hash=n=>'0x'+n.toString(16).padStart(64,'0');
const owner=addr(1),router=addr(2),token=addr(3),output=addr(4),other=addr(5);
const dexId=hash(7);
function harness(){
 const calls=[],state={account:owner,chain:'0x61',nonce:4,gate:null,denied:false,now:1_000_000,status:[]};
 const addresses=[router,...Array.from({length:7},(_,i)=>addr(10+i)),token,output];
 const keys=['executionRouter','riskRegistry','registry','quoteRouter','adapter','flowRouter','factory','pool','token0','token1'];
 const policy={...Object.fromEntries(keys.map((k,i)=>[k,addresses[i]])),enabled:true,approvalHash:hash(20),dexId,
  expiresAt:1100,priceScale:'1',maxGasPriceWei:'10',maxGasCostWei:'1000',gasUnits:100,protectedVaults:[],
  runtimeHashes:Object.fromEntries(addresses.map(a=>[a.toLowerCase(),hash(21)])),
  tokens:Object.fromEntries([token,output].map(a=>[a,{decimals:18,perTransaction:'20',perDay:'100',routeCap:'20',minPrice:'1',maxPrice:'3'}]))};
 const cfg={tokens:[],deploymentMode:'router2-erc20-single',chainId:97,chainIdHex:'0x61',router2Single:policy};
 const elements=new Map();
 const context=vm.createContext({window:{LQC_FLOW_CONFIG:cfg,ethers,LQCI18N:{t:k=>k}},document:{documentElement:{lang:'en'},
  getElementById:id=>{if(!elements.has(id))elements.set(id,{value:id==='amountIn'?'7':'1',append:(...parts)=>state.status.push(...parts)});return elements.get(id);}},
  Date:{now:()=>state.now}});
 vm.runInContext(sdkSrc,context);
 const sdk=context.window.LQCRouterSDK;
 const proof=sdk.buildBestExecutionProof({chainId:97,quoteBlock:25,expiresAt:1060,tokenIn:token,tokenOut:output,amountIn:7n,slippageBps:100,
  candidates:[{dexId,name:'Flow',amountOut:14n,cost:0n,priceImpactBps:0,routeDataHash:hash(6)}],
  plan:{kind:'single',legs:[{dexId,amountIn:7n,expectedOut:14n,minimumOut:13n}],cost:0n}},ethers);
 context.fixture={state,calls,proof,owner,router,token,hash};
 vm.runInContext(app.slice(0,app.indexOf("  window.addEventListener('eip6963:announceProvider'"))+`
  const f=globalThis.fixture;
  account=f.owner;displayedProof=f.proof;deploymentReady=true;
  tokenIn={address:f.token};tokenOut={address:'${output}'};quoteSnapshot={quotedAt:1000000};
  provider={call:async()=>ethers.AbiCoder.defaultAbiCoder().encode(['uint256'],[9n])};
  walletProvider={request:async ({method,params})=>{
   if(method==='eth_accounts'){f.state.walletCheck?.();return [f.state.account];}
   if(method==='eth_chainId')return f.state.chain;
   if(method!=='eth_sendTransaction')throw Error('Unexpected method');
   f.calls.push(params[0]);
   if(f.state.denied)throw Error('Synthetic wallet denial');
   return f.hash(8);
  }};
  canonicalRpc=async()=>{const n=f.state.nonce;f.state.gate?.();return n;};
  bsc97Recovery=async()=>f.state.beforeLockedSend?{async submit(_params,send){await f.state.beforeLockedSend();return {hash:await send()}}}:null;
  validateFunds=async()=>100n;
  simulateExecution=async()=>{};
  waitForReceipt=async()=>({hash:f.hash(8),status:1,blockNumber:25,blockHash:f.hash(9)});
  const signerStub={getAddress:async()=>f.owner};
  globalThis.api={
   submit(t,g=async()=>{}){const trade=captureSpotTrade();return submitExecution(t,signerStub,{trade,recheck:g,assertRequest(){}})},
   prime(t){pendingExecutionIntent=executionIntentFor(t)},
   approve(a,v,g){const t={target:f.token,runner:signerStub,approve:{populateTransaction:async (s,n)=>({to:f.token,data:new ethers.Interface(['function approve(address,uint256)']).encodeFunctionData('approve',[s,n])})}};return approveExact(t,f.router,a,v,f.owner,g)},
   invalidate(){displayedProof=null;pendingExecutionIntent=null},
   changeAmount(){ui.amountIn.value='8'},
   changeToken(){tokenOut={address:'${other}'}},
   allowance(){return reportSpotAllowance(captureSpotTrade(),f.router)}
  };
 })();`,context);
 const abi=new ethers.Interface(['function swapExactInput(bytes32,address,address,uint256,uint256,address,uint256,bytes)']);
 const tx={to:router,data:abi.encodeFunctionData('swapExactInput',[dexId,token,output,7n,13n,owner,1060,'0x01']),nonce:4};
 context.api.prime(tx);
 return {api:context.api,tx,state,calls,sdk,proof};
}
test('account / chain drift before the final session read stops at the wallet boundary',async()=>{
 for(const change of [{account:other},{chain:'0x1'}]){
  const f=harness();Object.assign(f.state,change);
  await assert.rejects(f.api.submit(f.tx));assert.equal(f.calls.length,0);
 }
});
test('modified calldata, missing proof and pending nonce drift stop before submission',async()=>{
 let f=harness();await assert.rejects(f.api.submit({...f.tx,data:'0x01'}),/ExecutionIntentChanged/);assert.equal(f.calls.length,0);
 f=harness();f.api.invalidate();await assert.rejects(f.api.submit(f.tx));assert.equal(f.calls.length,0);
 f=harness();f.state.nonce++;await assert.rejects(f.api.submit(f.tx));assert.equal(f.calls.length,0);
});
test('approval targets ERC20 and approved spender; wallet denial prevents subsequent approval',async()=>{
 const f=harness();f.state.denied=true;
 await assert.rejects(f.api.approve(3n,7n,async()=>{}),/Synthetic wallet denial/);
 assert.equal(f.calls.length,1);assert.equal(f.calls[0].to,token);
 const abi=new ethers.Interface(['function approve(address,uint256)']);
 const args=abi.parseTransaction({data:f.calls[0].data}).args;
 assert.equal(args[0],router);assert.equal(args[1],0n);
});
test('exact allowance sequence and already sufficient allowance behavior (observations)',async()=>{
 const f=harness();
 await f.api.approve(3n,7n,async()=>{});
 const abi=new ethers.Interface(['function approve(address,uint256)']);
 assert.deepEqual(f.calls.map(call=>abi.parseTransaction({data:call.data}).args[1]),[0n,7n]);
 assert.equal(f.sdk.requiresTokenApproval(9n,7n),false);
});
test('F02: proof invalidation in pending window blocks dispatch',async()=>{
 const f=harness();f.state.gate=()=>f.api.invalidate();
 await assert.rejects(f.api.submit(f.tx),/SpotSubmissionChanged/);
 assert.equal(f.calls.length,0);
});
test('F01: account or chain drift in pending window blocks dispatch',async()=>{
 for(const changed of [{account:other},{chain:'0x1'}]){
  const f=harness();f.state.gate=()=>Object.assign(f.state,changed);
  await assert.rejects(f.api.submit(f.tx));assert.equal(f.calls.length,0);
 }
});
test('F03: approval Risk change after last precheck prevents wallet request',async()=>{
 const f=harness();let valid=true,reads=0;
 f.state.gate=()=>{if(++reads===3)valid=false};
 await assert.rejects(f.api.approve(0n,7n,async()=>{if(!valid)throw Error('Synthetic stale Risk state')}),/Synthetic stale Risk state/);
 assert.equal(f.calls.length,0);
});
test('amount changed during final session read or deadline elapsed prevents dispatch',async()=>{
 for(const change of [f=>f.api.changeAmount(),f=>{f.state.now=1060000}]){
  const f=harness();f.state.walletCheck=()=>change(f);
  await assert.rejects(f.api.submit(f.tx),/SpotSubmissionChanged/);assert.equal(f.calls.length,0);
 }
});
test('after approval, changed Risk blocks swap and observed allowance is clearly separate from expiry',async()=>{
 const f=harness();await f.api.approve(0n,7n,async()=>{});
 f.state.nonce=5;
 const tx={...f.tx,nonce:5};f.api.prime(tx);
 await assert.rejects(f.api.submit(tx,async()=>{throw Error('Synthetic changed Risk after approval')}),/changed Risk/);
 assert.equal(f.calls.length,1);
 await f.api.allowance();
 assert.match(f.state.status.join(' '),/9 base units.*does not expire/);
});
test('real BSC97 recovery journal serializes two duplicate submissions and calls mocked wallet once',async()=>{
 const {createDexRecovery}=await import(root+'/lqc-system-e2e-32-stage114-c/app/dex-recovery.mjs');
 const memory=new Map();
 const storage={getItem:key=>memory.get(key),setItem:(key,value)=>memory.set(key,value)};
 let queue=Promise.resolve();
 const locks={request(_key,work){const next=queue.then(work);queue=next.catch(()=>{});return next}};
 const rpc=async method=>{
  if(method==='eth_chainId')return '0x61';
  assert.equal(method,'eth_getBlockByNumber');return {number:'0x19',hash:hash(9)};
 };
 const journal=createDexRecovery(rpc,storage,locks,ethers);
 const f=harness();let sends=0;
 const tx={...f.tx,from:owner,nonce:'0x4'};
 const send=async()=>{sends++;return hash(8);};
 const results=await Promise.allSettled([journal.submit(tx,send),journal.submit(tx,send)]);
 assert.equal(sends,1);
 assert.equal(results[0].status,'fulfilled');
 assert.match(results[1].reason.message,/earlier submission is unresolved/);
});
test('SDK proof and receipt validation reject changed proof, wrong receipt hash and failed receipt',()=>{
 const {sdk,proof}=harness();
 assert.equal(sdk.verifyBestExecutionProof(proof,ethers),true);
 assert.equal(sdk.verifyBestExecutionProof({...proof,quoteBlock:26},ethers),false);
 const good={hash:hash(8),status:1,blockNumber:25,blockHash:hash(9)};
 assert.equal(sdk.validateSwapReceipt(good,hash(8),ethers).confirmed,true);
 assert.throws(()=>sdk.validateSwapReceipt(good,hash(3),ethers),/hash mismatch/);
 assert.throws(()=>sdk.validateSwapReceipt({...good,status:0},hash(8),ethers),/transaction failed/);
});

test('normal guarded swap reaches the mocked wallet exactly once',async()=>{
 const f=harness();
 await f.api.submit(f.tx);
 assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].to,router);
});
test('queued request cannot dispatch after token changes before the journal callback',async()=>{
 const f=harness();
 f.state.beforeLockedSend=async()=>f.api.changeToken();
 await assert.rejects(f.api.submit(f.tx),/SpotSubmissionChanged/);
 assert.equal(f.calls.length,0);
});
