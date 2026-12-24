import config from '../../lqc-system-e2e-32-stage114-a/app/service-config.mjs';
import {createLaunchpadParticipant} from '../../lqc-system-e2e-32-stage114-c/app/launchpad-participant.mjs';
import {recoveryMessage} from '../../lqc-system-e2e-32-stage114-c/app/transaction-recovery.mjs';
import {walletError} from '../../lqc-system-e2e-32-stage114-b/app/wallet-status.mjs';

import {koreanCopy} from './launchpad-copy.mjs';

export function mountLaunchpadWallet(doc,provider,ethers,journal,projects,t=koreanCopy) {
    const $=id=>doc.getElementById(id);
    const factories={legacy:config.legacyLaunchFactory,new:config.services.launchpad.LQCRelayLaunchSaleFactory};
    const routes=new Map();
    const displays=new Map();
    function display(id, format) {
        displays.set(id, format);
        $(id).textContent=format();
    }
    doc.defaultView?.addEventListener('lqc:localechange',()=>{
        for(const [id,format] of displays) $(id).textContent=format();
        for(const option of $('project').options) option.textContent=optionLabel(routes.get(option.value));
        for(const button of $('history').querySelectorAll('button')) button.textContent=t('checkTx');
    });
    const optionLabel=({lineage,projectId})=>t(lineage==='legacy'?'legacyFactory':'newFactory')+' · '+t('projectName')+' '+projectId;
    function showParticipation(next) {
        if(!$('eligibility')) return;
        for(const [id,key] of [
            ['eligibility',next?.open?'eligible':'unknown'],
            ['sale-readiness',!next?'unknown':!next.open?'conditionsUnmet':next.purchaseLimit>0n?'conditionsMet':'noCapacity']
        ]) {
            delete $(id).dataset.copy;
            display(id,()=>t(key));
        }
    }
    for(const [key,record] of Object.entries(projects)) {
        const {lineage,projectId,sale}=record;
        if(!factories[lineage]||typeof projectId!=='string'||!(/^[1-9]\d*$/).test(projectId)||
            key!==lineage+':'+projectId||!ethers.isAddress(sale)) throw Error('검토된 판매 설정이 올바르지 않습니다.');
        routes.set(key,{lineage,projectId,service:createLaunchpadParticipant(provider,ethers,factories[lineage],{[projectId]:record})});
        const option=doc.createElement('option');
        option.value=key;
        option.textContent=optionLabel(routes.get(key));
        $('project').append(option);
    }
    if(!routes.size) {
        display('walletStatus',()=>t('salesEmpty'));
        return;
    }
    let revision=0, busy=false, view, review;
    const selected=()=>routes.get($('project').value);
    const clear=()=>{review=undefined;$('send').disabled=true;display('preview',()=> '');};
    function reset() {
        ++revision;
        clear();
        view=undefined;
        $('controls').disabled=true;
        display('position',()=> '');
        showParticipation();
        $('history').replaceChildren();
        display('transactionStatus',()=> '');
        $('txHash').value='';
        display('walletStatus',()=>t('refreshWallet'));
    }
    async function run(work) {
        if(busy)return;
        busy=true;
        const version=revision;
        $('controls').setAttribute('aria-busy','true');
        try {await work(version);}
        catch(error) {
            if(version===revision) display('walletStatus',()=>{
                const key={4001:'rejectedWallet',4900:'disconnectedWallet',4901:'wrongChain'}[Number(error?.code)];
                return key?t(key):doc.documentElement.lang==='en'?t('walletError'):walletError(error);
            });
        }
        finally {busy=false;$('controls').setAttribute('aria-busy','false');}
    }
    function render(route,next,version) {
        view=next;
        const payable=next.status;
        display('position',()=>[
            t('sale')+' '+next.saleAddress,
            t('claimable')+' '+ethers.formatUnits(payable.available,next.saleDecimals),
            t('refundable')+' '+ethers.formatUnits(payable.refundable,next.paymentDecimals)
        ].join('\n'));
        showParticipation(next);
        $('action').querySelector('[value="claim"]').disabled=payable.available===0n;
        $('action').querySelector('[value="refund"]').disabled=payable.refundable===0n;
        $('action').value=payable.available>0n?'claim':'refund';
        $('controls').disabled=false;
        renderHistory(route,next.owner,version);
    }
    function renderHistory(route,owner,version) {
        $('history').replaceChildren();
        for(const row of [...journal.read(owner)].reverse()) {
            const line=doc.createElement('li'),button=doc.createElement('button');
            const details=doc.createElement('span');
            details.textContent=row.action+' · nonce '+row.nonce+' · ';
            const hash=doc.createElement('span');
            if(row.hash) hash.textContent=row.hash;
            else {hash.dataset.copy='hashUnknown';hash.textContent=t('hashUnknown');}
            line.append(details,hash,' ');
            button.type='button';
            button.textContent=t('checkTx');
            button.addEventListener('click',()=>run(async current=>{
                if(current!==version)return;
                const result=await route.service.recover(route.projectId,journal,owner,row,$('txHash').value.trim()||undefined);
                if(current!==revision)return;
                const labels={CONFIRMED:'confirmed',FAILED:'failed',REJECTED:'rejectedTx'};
                display('transactionStatus',()=>Object.hasOwn(labels,result.status)?t(labels[result.status]):
                    doc.documentElement.lang==='en'?t('recoveryPending')+' · '+result.status:recoveryMessage[result.status]||result.status);
                if(result.status==='CONFIRMED'){
                    const next=await route.service.read(route.projectId);
                    if(current===revision)render(route,next,current);
                }
            }));
            line.append(button);
            $('history').append(line);
        }
    }
    $('project').addEventListener('change',reset);
    $('action').addEventListener('change',clear);
    for(const event of ['accountsChanged','chainChanged','disconnect'])provider.on?.(event,reset);
    $('connect').addEventListener('click',()=>run(async version=>{
        const route=selected();
        showParticipation();
        await provider.request({method:'eth_requestAccounts'});
        if(version!==revision)return;
        const next=await route.service.read(route.projectId);
        if(version!==revision)return;
        render(route,next,version);
        display('walletStatus',()=> 'BSC97 · '+next.owner.wallet);
    }));
    $('review').addEventListener('click',()=>run(async version=>{
        clear();
        if(!view)return;
        const route=selected(),action=$('action').value;
        if(!['claim','refund'].includes(action))throw Error('신규 판매 참여는 보류 중입니다.');
        if(journal.read(view.owner).some(row=>!row.finalized&&!row.rejected))
            throw Error(t('pendingTx'));
        const next=await route.service.review(route.projectId,action,'');
        if(version!==revision||action!==$('action').value)return;
        review=next;
        const amount=action==='claim'?ethers.formatUnits(next.reviewed.status.available,next.reviewed.saleDecimals):
            ethers.formatUnits(next.reviewed.status.refundable,next.reviewed.paymentDecimals);
        display('preview',()=>t(action)+' '+amount+' · '+t('gas')+' '+ethers.formatEther(next.networkFee)+' tBNB');
        $('send').disabled=false;
    }));
    $('send').addEventListener('click',()=>run(async version=>{
        if(!review)return;
        const next=review,route=selected();
        clear();
        try{
            const row=await route.service.submit(next,journal);
            if(version===revision)display('walletStatus',()=>t('submittedTx')+' · '+row.hash);
        }finally{
            if(version===revision)renderHistory(route,next.reviewed.owner,version);
        }
    }));
    $('project').disabled=false;
    $('txHash').disabled=false;
    $('connect').disabled=false;
    reset();
}
