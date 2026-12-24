import {createServiceSdk} from './service-sdk.mjs';
import config from './service-config.mjs';

const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const privateMethods=/^(?:eth_send|eth_sign|personal_sign|wallet_send|wallet_sign)/;

export function guardWallet(provider,service,getEthers) {
    if (!provider) return provider;
    const rpc=(method,params)=>provider.request({method,params});
    return {
        on:provider.on?.bind(provider),
        removeListener:provider.removeListener?.bind(provider),
        async request(request) {
            if (!privateMethods.test(request.method)) return provider.request(request);
            const ethers=getEthers();
            const sdk=createServiceSdk(rpc,ethers);
            if(service==='futures') throw Error('OfficialDualOraclePending');
            const tx=request.params?.[0];
            if(service==='intent') {
                const hub=config.services.intent.LQCCompetitiveIntentHub;
                const book=config.internalCandidates.find(entry=>entry.contract==='LQCSolverQuoteBook').address;
                if(request.method==='eth_signTypedData_v4') {
                    const payload=JSON.parse(request.params[1]);
                    if(!same(payload.domain?.verifyingContract,hub)||BigInt(payload.domain.chainId)!==97n)
                        throw Error('UnapprovedIntentDomain');
                } else if(request.method!=='eth_sendTransaction'||!([hub,book].some(target=>same(tx?.to,target)))) {
                    throw Error('UnapprovedServiceAddress');
                }
                if(request.method==='eth_sendTransaction'&&same(tx.to,book)&&tx.data?.slice(0,10)===ethers.id('cancel(bytes32)').slice(0,10)) {
                    if(BigInt(await rpc('eth_chainId',[]))!==97n) throw Error('WrongChain');
                    const expected=config.inventory.find(entry=>same(entry.address,book)).runtimeHash;
                    if(ethers.keccak256(await rpc('eth_getCode',[book,'latest']))!==expected) throw Error('ServiceRuntimeMismatch');
                    return provider.request(request);
                }
            }
            if(service==='staking') {
                const vault=config.services.staking.LQCStakingVault;
                const exitSelectors=['requestUnstake(uint256)','completeUnstake(address)','cancelUnstake()']
                    .map(method=>ethers.id(method).slice(0,10));
                const safeExit=request.method==='eth_sendTransaction'&&same(tx?.to,vault)&&exitSelectors.includes(tx?.data?.slice(0,10));
                if(safeExit) {
                    if(BigInt(await rpc('eth_chainId',[]))!==97n) throw Error('WrongChain');
                    const expected=config.inventory.find(entry=>same(entry.address,vault)).runtimeHash;
                    if(ethers.keccak256(await rpc('eth_getCode',[vault,'latest']))!==expected) throw Error('ServiceRuntimeMismatch');
                    return provider.request(request);
                }
            }
            const state=await sdk.state(service);
            if (!state.ready) throw Error('ServiceUnavailable: '+service);
            if(service==='intent'&&request.method==='eth_signTypedData_v4') {
                const payload=JSON.parse(request.params[1]);
                const {EIP712Domain,...types}=payload.types;
                const digest=ethers.TypedDataEncoder.hash(payload.domain,types,payload.message);
                const abi=new ethers.Interface([
                    'function assignments(bytes32) view returns(address,bytes32,uint256,uint256,bool)',
                    'function settlements(bytes32) view returns(bytes32)',
                ]);
                const block=await rpc('eth_getBlockByNumber',['latest',false]);
                if(!ethers.isHexString(block?.hash,32)) throw Error('IntentReviewBlockUnavailable');
                const at={blockHash:block.hash,requireCanonical:true};
                const get=async (to,fn)=>abi.decodeFunctionResult(fn,await rpc('eth_call',[{to,data:abi.encodeFunctionData(fn,[digest])},at]));
                const [assignment,settlement]=await Promise.all([
                    get(config.services.solver.LQCSolverAssignment,'assignments'),
                    get(config.services.intent.LQCCompetitiveIntentHub,'settlements'),
                ]);
                if(same(assignment[0],ethers.ZeroAddress)||assignment[4]||assignment[3]<=BigInt(block.timestamp)||settlement[0]!==ethers.ZeroHash)
                    throw Error('IntentAssignmentUnavailable');
            }
            return provider.request(request);
        },
    };
}
