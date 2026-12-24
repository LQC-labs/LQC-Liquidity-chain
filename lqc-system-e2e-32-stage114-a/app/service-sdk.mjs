import config from './service-config.mjs';

const zero='0x0000000000000000000000000000000000000000';
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const address=(service,name)=>config.services[service]?.[name];
const inventory=new Map(config.inventory.map(item=>[item.address.toLowerCase(),item]));

export function createServiceSdk(rpc,ethers) {
    async function assertCode(target) {
        const item=inventory.get(target.toLowerCase());
        if (item?.selection!=='CANDIDATE') throw Error('UnapprovedServiceAddress');
        if (ethers.keccak256(await rpc('eth_getCode',[target,'latest']))!==item.runtimeHash) throw Error('ServiceRuntimeMismatch');
    }
    async function read(target,signature,args=[]) {
        await assertCode(target);
        const abi=new ethers.Interface(['function '+signature]);
        const fn=abi.fragments[0];
        return abi.decodeFunctionResult(fn,await rpc('eth_call',[{to:target,data:abi.encodeFunctionData(fn,args)},'latest']));
    }
    const one=async (...args)=>(await read(...args))[0];
    const contracts={
        router:address('dex','LQCExecutionRouter'), dex:address('dex','LQCDexRegistry'),
        risk:address('risk','LQCRiskRegistry'), adapter:address('dex','LQCPinnedFlowPoolAdapter'),
        futures:address('futures','LQCFuturesMarketRegistry'), lending:address('lending','LQCLendingMarketRegistry'),
        rate:address('lending','LQCInterestRateModel'),core:address('lending','LQCLendingCore'), index:address('lending','LQCLendingInterestIndex'),
        liquidation:address('lending','LQCLiquidationEngine'), staking:address('staking','LQCStakingVault'),
        rewards:address('staking','LQCStakingRewards'), launch:address('launchpad','LQCRelayLaunchSaleFactory'),
        hub:address('intent','LQCCompetitiveIntentHub'), receipt:address('settlement','LQCExecutionReceipt'),
        binding:address('intent','LQCIntentSolverBinding'), assignments:address('solver','LQCSolverAssignment'),
        bond:address('solver','LQCSolverBondVault'), registry:address('solver','LQCSolverRegistry'),
        creator:address('creator','LQCCreatorRewardVault'),
    };
    const quoteBook=config.internalCandidates.find(item=>item.contract==='LQCSolverQuoteBook')?.address;
    const available=(ready,paused=false)=>({ready:ready&&!paused,paused});
    async function state(service) {
        if (BigInt(await rpc('eth_chainId',[]))!==97n) throw Error('WrongChain');
        const c=contracts;
        switch(service) {
        case 'dex': {
            const [paused,executor,dex,risk]=await Promise.all([
                one(c.risk,'swapsPaused() view returns(bool)'),one(c.risk,'executor() view returns(address)'),
                one(c.router,'registry() view returns(address)'),one(c.router,'riskRegistry() view returns(address)'),
            ]);
            return available(same(executor,c.router)&&same(dex,c.dex)&&same(risk,c.risk),paused);
        }
        case 'futures': {
            const count=await one(c.futures,'marketCount() view returns(uint256)');
            const mode=count>=BigInt(config.futuresMarketId)?Number(await one(c.futures,'marketMode(uint256) view returns(uint8)',[config.futuresMarketId])):null;
            return {...available(false,mode===null||mode===2),mode,reason:'OfficialDualOraclePending'};
        }
        case 'lending': {
            const id=config.lendingMarketId;
            const registered=await one(c.lending,'recoveryEpoch(bytes32) view returns(uint256)',[id])>0n;
            const market=registered?await one(c.lending,'getMarket(bytes32) view returns(tuple(address,address,uint8,uint8,uint16,uint16,uint16,uint128,uint128,uint128,bool))',[id]):null;
            if(!market?.[10]) return available(false,true);
            const [core,index,liquidation,rate]=await Promise.all([
                one(c.index,'core() view returns(address)'),one(c.core,'interestIndex() view returns(address)'),
                one(c.core,'liquidationEngine() view returns(address)'),
                read(c.rate,'rateConfigs(bytes32) view returns(uint16,uint16,uint16,uint16,uint16,bool)',[id]),
            ]);
            return available(same(core,c.core)&&same(index,c.index)&&same(liquidation,c.liquidation)&&rate[5]);
        }
        case 'staking': {
            const [rewards,vault,paused]=await Promise.all([
                one(c.staking,'rewardAccounting() view returns(address)'),one(c.rewards,'stakingVault() view returns(address)'),
                one(c.staking,'stakingPaused() view returns(bool)'),
            ]);
            return available(same(rewards,c.rewards)&&same(vault,c.staking),paused);
        }
        case 'launchpad': {
            const [relay,paused]=await Promise.all([
                one(c.launch,'recoveryRelay() view returns(address)'),one(c.launch,'emergencyPaused() view returns(bool)'),
            ]);
            return {...available(false,paused),relay,reason:'ProjectHandoffAndRelayRequired'};
        }
        case 'intent': case 'solver': case 'settlement': {
            const [paused,recorder,executor,manager,assigner,intentHub,registryPaused,bondPaused,riskPaused]=await Promise.all([
                one(c.hub,'executionPaused() view returns(bool)'),one(c.receipt,'recorder() view returns(address)'),
                one(c.risk,'executor() view returns(address)'),one(c.registry,'exposureManager() view returns(address)'),
                one(c.assignments,'assigner() view returns(address)'),one(c.assignments,'intentHub() view returns(address)'),
                one(c.registry,'paused() view returns(bool)'),one(c.bond,'paused() view returns(bool)'),one(c.risk,'swapsPaused() view returns(bool)'),
            ]);
            return available(same(recorder,c.binding)&&same(executor,c.router)&&same(manager,c.assignments)&&same(assigner,quoteBook)&&same(intentHub,c.hub),paused||registryPaused||bondPaused||riskPaused);
        }
        case 'creator': {
            const [gate,enabled]=await Promise.all([
                one(c.creator,'payoutGate() view returns(address)'),one(c.creator,'paymentsEnabled() view returns(bool)'),
            ]);
            return {...available(false,!enabled||same(gate,zero)),gate,reason:'VerifiedPayoutGateRequired'};
        }
        case 'risk': {
            const [executor,paused]=await Promise.all([
                one(c.risk,'executor() view returns(address)'),one(c.risk,'swapsPaused() view returns(bool)'),
            ]);
            return available(same(executor,c.router),paused);
        }
        case 'governance':
            return {...available(false),reason:'SeparateSafeApprovalRequired'};
        default: throw Error('UnknownService');
        }
    }
    async function assertDexSwap(target,data) {
        if (!same(target,contracts.router)) throw Error('UnapprovedServiceAddress');
        const abi=new ethers.Interface(['function swapExactInput(bytes32,address,address,uint256,uint256,address,uint256,bytes)']);
        const parsed=abi.parseTransaction({data});
        if (!parsed) throw Error('UnapprovedSwapSelector');
        if (!(await state('dex')).ready) throw Error('ServiceUnavailable');
        const [dexId,input,output,amount,,,,route]=parsed.args;
        const [adapter,enabled]=await read(contracts.dex,'getDex(bytes32) view returns(address,bool,uint32)',[dexId]);
        const [token0,token1,inputLimits,outputLimits,cap]=await Promise.all([
            one(contracts.adapter,'token0() view returns(address)'),one(contracts.adapter,'token1() view returns(address)'),
            read(contracts.risk,'tokenLimits(address) view returns(bool,uint256,uint256)',[input]),
            read(contracts.risk,'tokenLimits(address) view returns(bool,uint256,uint256)',[output]),
            one(contracts.risk,'dexTokenCap(bytes32,address) view returns(uint256)',[dexId,input]),
        ]);
        const [path]=ethers.AbiCoder.defaultAbiCoder().decode(['address[]'],route);
        if(!enabled||!same(adapter,contracts.adapter)||path.length!==2||!same(path[0],input)||!same(path[1],output)||
            !((same(input,token0)&&same(output,token1))||(same(input,token1)&&same(output,token0)))||
            !inputLimits[0]||!outputLimits[0]||amount<=0n||amount>inputLimits[1]||amount>inputLimits[2]||amount>cap) {
            throw Error('UnapprovedSwapRoute');
        }
    }
    return {state,assertDexSwap};
}
