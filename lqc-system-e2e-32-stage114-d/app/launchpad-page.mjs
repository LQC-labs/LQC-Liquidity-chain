import {createSolverJournal} from '../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs';
import {mountLaunchpadWallet} from './launchpad-wallet.mjs';
import {mountCopy} from './launchpad-copy.mjs';
import {mountDirectory} from './launchpad-directory.mjs';
import {readPublication} from './launchpad-publication.mjs';

const t = mountCopy(document);
let walletMessage;
const renderWalletMessage = () => {
    if (walletMessage) document.getElementById('walletStatus').textContent = t(walletMessage);
};
window.addEventListener('lqc:localechange', renderWalletMessage);

const profile = await readPublication();
mountDirectory(document, profile?.directory, t, !profile);

try {
    if (!profile) walletMessage = 'configError';
    else if (!Object.keys(profile.projects).length) walletMessage = 'salesEmpty';
    else if (!window.ethereum || !window.ethers) walletMessage = 'walletRequired';
    else {
        const journal = createSolverJournal(localStorage, navigator.locks, window.ethers);
        mountLaunchpadWallet(document, window.ethereum, window.ethers, journal, profile.projects, t);
    }
} catch {
    walletMessage = 'configError';
}
renderWalletMessage();
