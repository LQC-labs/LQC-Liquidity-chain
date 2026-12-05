import {createServiceSdk} from './service-sdk.mjs';
const sdk=createServiceSdk(async(method,params)=>{
    const response=await fetch('https://bsc-testnet-rpc.publicnode.com',{
        method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify({jsonrpc:'2.0',id:1,method,params}),signal:AbortSignal.timeout(12000)
    });
    if(!response.ok) throw Error('RpcUnavailable');
    const data=await response.json();
    if(data.error||!Object.hasOwn(data,'result')) throw Error('RpcUnavailable');
    return data.result;
},window.ethers);
const rows=[...document.querySelectorAll('[data-service]')];
await Promise.all(rows.map(async row=>{
    const output=row.querySelector('td');
    try {
        const result=await sdk.state(row.dataset.service);
        output.textContent=result.paused?'중지 또는 비활성':result.ready?'연결 확인':'선행 조건 미충족';
    } catch {
        output.textContent='확인 불가';
    }
}));
