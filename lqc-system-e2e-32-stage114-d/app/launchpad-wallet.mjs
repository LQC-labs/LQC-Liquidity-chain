import config from '../../lqc-system-e2e-32-stage114-a/app/service-config.mjs';
import {createLaunchpadParticipant} from '../../lqc-system-e2e-32-stage114-c/app/launchpad-participant.mjs';
import {recoveryMessage} from '../../lqc-system-e2e-32-stage114-c/app/transaction-recovery.mjs';
import {walletError} from '../../lqc-system-e2e-32-stage114-b/app/wallet-status.mjs';

export function mountLaunchpadWallet(doc,provider,ethers,journal,projects) {
    const $=id=>doc.getElementById(id);
    const factories={legacy:config.legacyLaunchFactory,new:config.services.launchpad.LQCRelayLaunchSaleFactory};
    const routes=new Map();
    for(const [key,record] of Object.entries(projects)) {
        const {lineage,projectId,sale}=record;
        if(!factories[lineage]||typeof projectId!=='string'||!(/^[1-9]\d*$/).test(projectId)||
            key!==lineage+':'+projectId||!ethers.isAddress(sale)) throw Error('검토된 판매 설정이 올바르지 않습니다.');
        routes.set(key,{projectId,service:createLaunchpadParticipant(provider,ethers,factories[lineage],{[projectId]:record})});
        const option=doc.createElement('option');
        option.value=key;
        option.textContent=(lineage==='legacy'?'기존 Factory':'신규 Factory')+' · 프로젝트 '+projectId;
        $('project').append(option);
    }
    if(!routes.size) {
        $('walletStatus').textContent='검토된 BSC97 판매가 등록되면 청구와 환불을 확인할 수 있습니다.';
        return;
    }
    let revision=0, busy=false, view, review;
    const selected=()=>routes.get($('project').value);
    const clear=()=>{review=undefined;$('send').disabled=true;$('preview').textContent='';};
    function reset() {
        ++revision;
        clear();
        view=undefined;
        $('controls').disabled=true;
        $('position').textContent='';
        $('history').replaceChildren();
        $('transactionStatus').textContent='';
        $('txHash').value='';
        $('walletStatus').textContent='지갑 연결 및 판매 상태를 다시 확인하세요.';
    }
    async function run(work) {
        if(busy)return;
        busy=true;
        const version=revision;
        $('controls').setAttribute('aria-busy','true');
        try {await work(version);}
        catch(error) {if(version===revision)$('walletStatus').textContent=walletError(error);}
        finally {busy=false;$('controls').setAttribute('aria-busy','false');}
    }
    function render(route,next,version) {
        view=next;
        const payable=next.status;
        $('position').textContent=[
            '판매 '+next.saleAddress,
            '청구 가능 '+ethers.formatUnits(payable.available,next.saleDecimals),
            '환불 가능 '+ethers.formatUnits(payable.refundable,next.paymentDecimals)
        ].join('\n');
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
            line.textContent=row.action+' · nonce '+row.nonce+' · '+(row.hash??'거래 해시 미확인')+' ';
            button.type='button';
            button.textContent='확정 거래 확인';
            button.addEventListener('click',()=>run(async current=>{
                if(current!==version)return;
                const result=await route.service.recover(route.projectId,journal,owner,row,$('txHash').value.trim()||undefined);
                if(current!==revision)return;
                const labels={CONFIRMED:'거래 완료 · 영수증과 장부 일치',FAILED:'확정 거래 실패',REJECTED:'지갑 요청 거부'};
                $('transactionStatus').textContent=labels[result.status]||recoveryMessage[result.status]||result.status;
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
        await provider.request({method:'eth_requestAccounts'});
        if(version!==revision)return;
        const next=await route.service.read(route.projectId);
        if(version!==revision)return;
        render(route,next,version);
        $('walletStatus').textContent='BSC97 · '+next.owner.wallet;
    }));
    $('review').addEventListener('click',()=>run(async version=>{
        clear();
        if(!view)return;
        const route=selected(),action=$('action').value;
        if(!['claim','refund'].includes(action))throw Error('신규 판매 참여는 보류 중입니다.');
        if(journal.read(view.owner).some(row=>!row.finalized&&!row.rejected))
            throw Error('미확정 거래가 있습니다. 먼저 거래 기록을 확인하세요.');
        const next=await route.service.review(route.projectId,action,'');
        if(version!==revision||action!==$('action').value)return;
        review=next;
        const amount=action==='claim'?ethers.formatUnits(next.reviewed.status.available,next.reviewed.saleDecimals):
            ethers.formatUnits(next.reviewed.status.refundable,next.reviewed.paymentDecimals);
        $('preview').textContent=(action==='claim'?'청구 ':'환불 ')+amount+' · 예상 가스 비용 '+ethers.formatEther(next.networkFee)+' tBNB';
        $('send').disabled=false;
    }));
    $('send').addEventListener('click',()=>run(async version=>{
        if(!review)return;
        const next=review,route=selected();
        clear();
        try{
            const row=await route.service.submit(next,journal);
            if(version===revision)$('walletStatus').textContent='제출됨 · 확정 대기 · '+row.hash;
        }finally{
            if(version===revision)renderHistory(route,next.reviewed.owner,version);
        }
    }));
    $('connect').disabled=false;
    reset();
}
