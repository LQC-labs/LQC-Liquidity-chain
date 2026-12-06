import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const test=it;

const app=fs.readFileSync(new URL('../app/app.js',import.meta.url),'utf8');
const config=fs.readFileSync(new URL('../app/config.js',import.meta.url),'utf8');
const addr=n=>'0x'+n.toString(16).padStart(40,'0');
const hash=n=>'0x'+n.toString(16).padStart(64,'0');
const keys=['executionRouter','riskRegistry','registry','quoteRouter','adapter','flowRouter','factory','pool','token0','token1'];
const pair=Object.fromEntries(keys.map((k,i)=>[k,addr(i+1)]));
const owner=addr(20), vault=addr(21), day=10n;

function fixture(overrides={}) {
  let release;
  const hold=overrides.delayed?new Promise(resolve=>{release=resolve}):null;
  const calls=[], elements=new Map();
  const tokenRule={decimals:18,perTransaction:'20',perDay:'100',routeCap:'15',minPrice:'1',maxPrice:'3'};
  const policy={...pair,enabled:true,approvalHash:hash(100),expiresAt:1100,dexId:hash(101),priceScale:'1',
    maxGasPriceWei:'10',maxGasCostWei:'1000',gasUnits:100,protectedVaults:[vault],
    runtimeHashes:Object.fromEntries(Object.values(pair).map((a,i)=>[a,hash(i+1)])),
    tokens:{[pair.token0]:tokenRule,[pair.token1]:tokenRule}};
  Object.assign(policy,overrides.policy);
  const anchor={hash:hash(400),number:25,timestamp:Number(day)*86400};
  const responses={
    [pair.executionRouter]:{riskRegistry:pair.riskRegistry,registry:pair.registry},
    [pair.quoteRouter]:{registry:pair.registry,quoteBest:{dexId:policy.dexId,adapter:pair.adapter,amountOut:14n}},
    [pair.riskRegistry]:{executor:pair.executionRouter,swapsPaused:false,tokenLimits:[true,20n,100n],dailyUsage:[day,90n],dexTokenCap:15n},
    [pair.registry]:{getDex:[pair.adapter,true,1]},
    [pair.adapter]:{flowRouter:pair.flowRouter,factory:pair.factory,pool:pair.pool,token0:pair.token0,token1:pair.token1},
    [pair.factory]:{getPair:pair.pool},
    [pair.pool]:{factory:pair.factory,token0:pair.token0,token1:pair.token1},
    [pair.flowRouter]:{factory:pair.factory},
    [pair.token0]:{decimals:18n},[pair.token1]:{decimals:18n}
  };
  for(const [key,value] of Object.entries(overrides.reads??{}))Object.assign(responses[pair[key]],value);
  const reader={
    send:async(method)=>{assert.equal(method,'eth_chainId');return '0x61'},
    getBlock:async()=>anchor,
    getCode:async(address,blockTag)=>{assert.equal(blockTag,25);return '0x'+Number(BigInt(address)).toString(16).padStart(2,'0')},
    getFeeData:async()=>({gasPrice:2n})
  };
  const sdk={encodeRoute:()=> '0x01',minimumAmountOut:()=>12n};
  const el=id=>{
    if(!elements.has(id))elements.set(id,{value:'0.5',dataset:{},classList:{remove(){}},setAttribute(){}});
    return elements.get(id);
  };
  const cfg={router2Single:policy,deploymentMode:'router2-erc20-single',chainId:97,chainIdHex:'0x61',
    tokens:[{address:pair.token0,decimals:18},{address:pair.token1,decimals:18}]};
  const ctx=vm.createContext({window:{LQC_FLOW_CONFIG:cfg,LQCRouterSDK:sdk,LQCI18N:{t:k=>k},
    ethers:{isAddress:a=>typeof a==='string'&&/^0x[0-9a-f]{40}$/i.test(a),keccak256:a=>hash(Number(BigInt(a))),
      Interface:function(){
        this.parseTransaction=()=>({name:'swapExactInput',args:[policy.dexId,pair.token0,pair.token1,7n,13n,owner]});
        this.parseLog=log=>log.name?{name:log.name,args:log.args}:null;
      },
      Contract:function(address){return new Proxy({}, {get:(_,method)=>async(...args)=>{
        assert.notEqual(address,vault);
        assert.equal(args.at(-1).blockTag,25);
        if(method==='quoteBest'&&hold)await hold;
        calls.push([address,method]);return responses[address][method];
      }})}}
    },document:{getElementById:el},Date:{now:()=>1_000_000},clearTimeout(){},setTimeout(){}});
  const end=app.indexOf("  window.addEventListener('eip6963:announceProvider'");
  vm.runInContext(app.slice(0,end)+`
    globalThis.api={verifySpotRoute,verifySpotAmounts,executionPlan,buildExecutionTransaction,executionSpender,clearWalletQuote,validateSpotSwapEvent,
      prime(reader,owner) {
        provider=reader; account=owner; deploymentReady=true;
        [tokenIn,tokenOut]=cfg.tokens;
        router=new Proxy({}, {get(){throw new Error('direct fallback')}});
        executionRouter={swapExactInput:{populateTransaction(...args){return globalThis.populate(...args)}}};
        quoteRouter=new ethers.Contract(spotPolicy.quoteRouter,[],provider);
        quoteSnapshot={minimumOut:13n}; displayedProof={expiresAt:1100};
      },
      expire(){displayedProof.expiresAt=1000},
      changeAccount(){account='${addr(22)}';++connectionVersion;clearWalletQuote('quoteMissing')}
    };
  })();`,ctx);
  ctx.populate=(...args)=>{if(overrides.rejectExecution)throw new Error('Router failed');return args};
  ctx.api.prime(reader,owner);
  return {api:ctx.api,reader,policy,calls,release,el};
}

const route=[pair.token0,pair.token1];
test('candidate defaults to disabled Router 2.0 without synthetic deployment data',()=>{
  const c=vm.createContext({window:{}});vm.runInContext(config,c);
  assert.equal(c.window.LQC_FLOW_CONFIG.deploymentMode,'router2-erc20-single');
  assert.equal(c.window.LQC_FLOW_CONFIG.router2Single.enabled,false);
  assert.equal(c.window.LQC_FLOW_CONFIG.executionRouterAddress,null);
});
test('approved synthetic profile selects one pinned leg, approved spender and preserves displayed minimum',async()=>{
  const f=fixture(), plan=await f.api.executionPlan(7n,route);
  assert.equal(plan.kind,'single');assert.equal(f.api.executionSpender(plan),pair.executionRouter);
  const args=await f.api.buildExecutionTransaction(plan,7n,route,1100,50,owner);
  assert.equal(args[4],13n);assert.equal(args[5],owner);assert.equal(args[6],1100);
  assert.ok(f.calls.length>10);
});
for(const [name,reads,amount] of [
  ['zero RiskRegistry',{executionRouter:{riskRegistry:addr(0)}}],
  ['executor mismatch',{riskRegistry:{executor:addr(42)}}],
  ['unapproved adapter',{registry:{getDex:[addr(42),true,1]}}],
  ['inactive adapter',{registry:{getDex:[pair.adapter,false,1]}}],
  ['pool mismatch',{adapter:{pool:addr(42)}}],
  ['factory mismatch',{pool:{factory:addr(42)}}],
  ['token mismatch',{pool:{token0:addr(42)}}],
  ['disallowed token',{riskRegistry:{tokenLimits:[false,20n,100n]}}],
  ['trade cap',{},21n],
  ['daily cap',{},11n],
  ['route cap',{riskRegistry:{dailyUsage:[day,0n]}},16n],
  ['emergency pause',{riskRegistry:{swapsPaused:true}}]
])test(`${name} blocks the candidate before transaction building`,async()=>{
  const f=fixture({reads});
  await assert.rejects(f.api.verifySpotRoute(f.reader,f.policy,route,amount??7n,owner),/Spot(?:BindingMismatch|RiskUnavailable)/);
});
test('out-of-policy price or missing cost fails closed',()=>{
  const {api,policy}=fixture();
  assert.throws(()=>api.verifySpotAmounts(policy,pair.token0,7n,1n,2n,100n),/SpotPriceOrCostUnavailable/);
  assert.throws(()=>api.verifySpotAmounts(policy,pair.token0,7n,14n,0n,100n),/SpotPriceOrCostUnavailable/);
});
test('expired proof and account change block transaction building',async()=>{
  const f=fixture(),plan=await f.api.executionPlan(7n,route);
  f.api.expire();
  await assert.rejects(f.api.buildExecutionTransaction(plan,7n,route,1100,50,owner),/SpotExecutionBlocked/);
  f.api.changeAccount();
  assert.equal(f.el('executeButton').disabled,true);
  await assert.rejects(f.api.buildExecutionTransaction(plan,7n,route,1100,50,owner),/SpotExecutionBlocked/);
});
test('execution failure propagates without direct fallback',async()=>{
  const f=fixture({rejectExecution:true}),plan=await f.api.executionPlan(7n,route);
  await assert.rejects(f.api.buildExecutionTransaction(plan,7n,route,1100,50,owner),/Router failed/);
});
test('late quote cannot cross an account generation',async()=>{
  const f=fixture({delayed:true});
  const p=f.api.executionPlan(7n,route);
  f.api.changeAccount();f.release();
  await assert.rejects(p,/SpotQuoteChanged/);
});
test('protected Vault is neither a caller, spender, token nor target in the isolated path',async()=>{
  const f=fixture();
  await assert.rejects(f.api.verifySpotRoute(f.reader,f.policy,route,7n,vault),/SpotPolicyUnavailable/);
  const overlap=fixture({policy:{protectedVaults:[pair.executionRouter]}});
  await assert.rejects(overlap.api.verifySpotRoute(overlap.reader,overlap.policy,route,7n,owner),/SpotPolicyUnavailable/);
  const plan=await f.api.executionPlan(7n,route);
  assert.notEqual(f.api.executionSpender(plan),vault);
  assert.ok(f.calls.every(([address])=>address!==vault));
});

test('validates one matching SwapExecuted event from the configured router',()=>{
  const {api,policy}=fixture();
  const tx={to:pair.executionRouter,data:'0x01'};
  const event={address:pair.executionRouter,name:'SwapExecuted',args:[owner,policy.dexId,owner,pair.token0,pair.token1,7n,14n]};
  api.validateSpotSwapEvent({logs:[event]},tx,owner);
  assert.throws(()=>api.validateSpotSwapEvent({logs:[event,event]},tx,owner),/SpotReceiptMismatch/);
  assert.throws(()=>api.validateSpotSwapEvent({logs:[{...event,address:pair.flowRouter}]},tx,owner),/SpotReceiptMismatch/);
  assert.throws(()=>api.validateSpotSwapEvent({logs:[{...event,args:[...event.args.slice(0,6),12n]}]},tx,owner),/SpotReceiptMismatch/);
});
test('unknown policy and changed runtime code block before quote approval',async()=>{
  const missing=fixture({policy:{approvalHash:null}});
  await assert.rejects(missing.api.verifySpotRoute(missing.reader,missing.policy,route,7n,owner),/SpotPolicyUnavailable/);
  const drift=fixture();
  drift.reader.getCode=async()=> '0x42';
  await assert.rejects(drift.api.verifySpotRoute(drift.reader,drift.policy,route,7n,owner),/SpotRuntimeMismatch/);
});
