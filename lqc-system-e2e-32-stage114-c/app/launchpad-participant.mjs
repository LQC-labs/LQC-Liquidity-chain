import {withRecoveryAnchor,reconcileJournalEntry} from './transaction-recovery.mjs';
import config from '../../lqc-system-e2e-32-stage114-a/app/service-config.mjs';
import {createServiceSdk} from '../../lqc-system-e2e-32-stage114-a/app/service-sdk.mjs';
import {readParticipation,reviewLaunchAction,submitLaunchAction,verifyLaunchReceipt}
    from '../../lqc-system-e2e-32-stage107-candidate/app/launchpad-participation.mjs';

export function createLaunchpadParticipant(provider,ethers,factory,projects) {
    const {LQCLaunchProjectRegistry:registry,LQCRelayLaunchSaleFactory:newFactory}=config.services.launchpad;
    if(![newFactory,config.legacyLaunchFactory].includes(factory)) throw Error('UnapprovedServiceAddress');
    const hash=target=>config.inventory.find(entry=>entry.address===target).runtimeHash;
    const profile={chainId:97,enabled:true,factory,registry,projects,factoryHash:hash(factory),registryHash:hash(registry)};
    const sdk=createServiceSdk((method,params)=>provider.request({method,params}),ethers);
    const check=async action=>{
        if(['approve','contribute'].includes(action)&&
            (factory!==newFactory||!(await sdk.state('launchpad')).ready)) throw Error('LaunchpadParticipationPending');
    };
    const rpc=(method,params)=>provider.request({method,params});
    return {
        read:(id)=>readParticipation(provider,profile,id,ethers),
        async review(id,action,input) {
            await check(action);
            return reviewLaunchAction(provider,profile,id,action,input,ethers);
        },
        async submit(review,journal) {
            await check(review.action);
            return submitLaunchAction(provider,profile,review,withRecoveryAnchor(journal,rpc),ethers);
        },
        recover:(id,journal,scope,row,providedHash)=>reconcileJournalEntry({rpc,journal,scope,row,providedHash,
            verify:hash=>verifyLaunchReceipt(provider,profile,id,row,ethers,hash)}),
        verify:(id,row,hash)=>verifyLaunchReceipt(provider,profile,id,row,ethers,hash),
    };
}
