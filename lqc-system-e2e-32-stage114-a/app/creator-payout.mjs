import config from './service-config.mjs';
const vault=config.services.creator.LQCCreatorRewardVault;
const hash=config.inventory.find(entry=>entry.address===vault).runtimeHash;
const same=(a,b)=>typeof a==='string'&&a.toLowerCase()===b.toLowerCase();

export function createCreatorPayoutGuard(rpc,ethers,approvedGate=null) {
    const abi=new ethers.Interface(['function payoutGate() view returns(address)','function paymentsEnabled() view returns(bool)',
        'function held() view returns(bool)','function vault() view returns(address)','function guardian() view returns(address)']);
    const get=async(to,fn,at)=>abi.decodeFunctionResult(fn,await rpc('eth_call',[{to,data:abi.encodeFunctionData(fn)},at]))[0];
    return async function assertPayoutReady() {
        if(BigInt(await rpc('eth_chainId',[]))!==97n) throw Error('WrongChain');
        const block=await rpc('eth_getBlockByNumber',['finalized',false]);
        if(!ethers.isHexString(block?.hash,32)) throw Error('FinalizedBlockUnavailable');
        const at={blockHash:block.hash,requireCanonical:true};
        if(ethers.keccak256(await rpc('eth_getCode',[vault,at]))!==hash) throw Error('ServiceRuntimeMismatch');
        const gate=await get(vault,'payoutGate',at);
        if (same(gate,ethers.ZeroAddress)) throw Error('CreatorGateMissing');
        const [held,bound,guardian,enabled]=await Promise.all([
            get(gate,'held',at),get(gate,'vault',at),get(gate,'guardian',at),get(vault,'paymentsEnabled',at)
        ]);
        if (held) throw Error('CreatorPayoutHeld');
        if (!approvedGate||!same(gate,approvedGate.address)||!same(bound,vault)||
            !same(guardian,config.relayReservation.address)||
            ethers.keccak256(await rpc('eth_getCode',[gate,at]))!==approvedGate.runtimeHash) throw Error('CreatorGateUnverified');
        if (!enabled) throw Error('CreatorPaymentsDisabled');
        return gate;
    };
}

// Keep the existing hub's finance approval, signature, replay and trace checks.
export function protectCreatorHub(hub,assertPayoutReady) {
    return {...hub,async dispatch(who,action,input,checkSession) {
        if (['payoutApproval','payoutRequest','payoutReview','prepareExecution'].includes(action)) await assertPayoutReady();
        return hub.dispatch(who,action,input,checkSession);
    }};
}
