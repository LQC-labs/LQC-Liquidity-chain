import {showWallet} from './wallet-status.mjs';
const provider=window.ethereum;
const refresh=()=>showWallet(document.getElementById('wallet'),provider,window.ethers);
for(const event of ['accountsChanged','chainChanged','disconnect']) provider?.on?.(event,refresh);
void refresh();
