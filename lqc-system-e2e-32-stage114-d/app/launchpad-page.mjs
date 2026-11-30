import {createSolverJournal} from '../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs';
import {mountLaunchpadWallet} from './launchpad-wallet.mjs';

try {
    const response=await fetch('./launchpad-sales.json',{cache:'no-store'});
    if(!response.ok)throw Error('판매 설정을 읽을 수 없습니다.');
    const {chainId,projects}=await response.json();
    if(chainId!==97)throw Error('BSC97 판매 설정이 필요합니다.');
    if(!window.ethereum||!window.ethers)throw Error('BSC97에 연결할 수 있는 지갑을 열어 주세요.');
    const journal=createSolverJournal(localStorage,navigator.locks,window.ethers);
    mountLaunchpadWallet(document,window.ethereum,window.ethers,journal,projects);
} catch(error) {
    document.getElementById('walletStatus').textContent=error.message;
}
