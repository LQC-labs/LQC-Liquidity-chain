import config from './service-config.mjs';
import {createServiceSdk} from './service-sdk.mjs';
import {readOperations,reviewOperation,submitOperation} from '../lqc-system-e2e-32-stage113-l/app/launchpad-operations.mjs';

const {LQCLaunchProjectRegistry:registry,LQCRelayLaunchSaleFactory:factory}=config.services.launchpad;
const {legacyLaunchFactory:legacyFactory}=config;
const hash=address=>config.inventory.find(entry=>entry.address===address).runtimeHash;

export function createLaunchpadService(provider,ethers,tokens) {
    const reviewed={enabled:true,chainId:97,registry,factory,legacyFactory,tokens,
        registryHash:hash(registry),factoryHash:hash(factory),legacyFactoryHash:hash(legacyFactory)};
    const sdk=createServiceSdk((method,params)=>provider.request({method,params}),ethers);
    async function check(action) {
        if (action==='create'&&!(await sdk.state('launchpad')).ready) throw Error('LaunchpadRelayPending');
    }
    return {
        state:()=>sdk.state('launchpad'),
        read:id=>readOperations(provider,reviewed,id,ethers),
        async review(id,action,input) {
            await check(action);
            return reviewOperation(provider,reviewed,id,action,input,ethers);
        },
        async submit(review,journal) {
            await check(review.action);
            return submitOperation(provider,reviewed,review,journal,ethers);
        }
    };
}
