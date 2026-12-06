import {createHub} from '../lqc-system-e2e-32-stage107-candidate/app/creator-hub.mjs';
import {createCreatorPayoutGuard,protectCreatorHub} from './app/creator-payout.mjs';

export function createBsc97CreatorHub({rpc,ethers,approvedGate},options) {
    if(options.scope.chainId!==97) throw Error('WrongChain');
    return protectCreatorHub(createHub(options),createCreatorPayoutGuard(rpc,ethers,approvedGate));
}
