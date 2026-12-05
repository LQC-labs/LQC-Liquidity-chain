import {mountLaunchpadWallet} from '../app/launchpad-wallet.mjs';
import {createSolverJournal} from '../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs';
import config from '../../lqc-system-e2e-32-stage114-a/app/service-config.mjs';

const report=value=>fetch('/__114d_report',{method:'POST',body:JSON.stringify(value)});
try{
    const e=window.ethers, $=id=>document.getElementById(id), patterns={};
    const addr=x=>e.getAddress('0x'+x.toString(16).padStart(40,'0'));
    const hash=x=>e.toBeHex(BigInt(x),32);
    const wallet=addr(42),applicant=addr(43),payment=addr(44),asset=addr(45);
    const registry=config.services.launchpad.LQCLaunchProjectRegistry;
    const factories=[config.legacyLaunchFactory,config.services.launchpad.LQCRelayLaunchSaleFactory];
    const sales=[addr(46),addr(47)];
    const codes=new Map();
    const expect=(address,expected)=>{
        const code=e.toBeHex(codes.size+1);
        codes.set(address.toLowerCase(),{code,expected});
        return expected;
    };
    for(const address of [...factories,registry])expect(address,config.inventory.find(r=>r.address===address).runtimeHash);
    const paymentHash=expect(payment,hash(501)),saleTokenHash=expect(asset,hash(502));
    const projects={};
    for(let i=0;i<2;i++){
        const lineage=i?'new':'legacy',projectId=String(i+1);
        projects[lineage+':'+projectId]={lineage,projectId,sale:sales[i],termsHash:hash(503+i),
            saleHash:expect(sales[i],hash(505+i)),paymentToken:payment,saleToken:asset,paymentHash,saleTokenHash};
    }
    const ethers={...e,keccak256:data=>[...codes.values()].find(item=>item.code===data)?.expected??e.keccak256(data)};
    const specs=[
        'function sales(uint256) returns(address)','function projectRegistry() returns(address)',
        'function projectDisabled(uint256) returns(bool)','function allowedToken(address) returns(bool)',
        'function emergencyPaused() returns(bool)','function projects(uint256) returns(address,bytes32,bytes32,uint256,uint8)',
        'function isEligible(uint256,address) returns(bool)','function projectId() returns(uint256)',
        'function policy() returns(address)','function termsHash() returns(bytes32)',
        'function terms() returns(address,address,uint128,uint128,uint128,uint128,uint128,uint64,uint64)',
        'function claimStatus(address) returns(tuple(uint256,uint256,uint256,uint256,uint256,uint256,uint256,bool))',
        'function outcome() returns(uint256)','function applicant() returns(address)','function inventoryFunded() returns(bool)',
        'function cancelled() returns(bool)','function balanceOf(address) returns(uint256)','function decimals() returns(uint8)',
        'function allowance(address,address) returns(uint256)','function claim()','function refund()',
        'event Claimed(address indexed participant,uint256 amount)','event Refunded(address indexed participant,uint256 amount)',
        'event Transfer(address indexed from,address indexed to,uint256 value)',
    ];
    for(const name of ['vestingStart','vestingCliff','vestingDuration','vestingInterval','paymentBalanceRequired','saleBalanceRequired',
        'totalContributed','totalAllocated','totalClaimed','totalRefunded','proceedsPaid','bootstrapSpent','inventoryRequired','inventoryReturned'])
        specs.push('function '+name+'() returns(uint256)');
    const abi=new e.Interface(specs),anchor=16,moves=[];
    let connected=true,mode='reject',attempts=0;
    const blockHash=n=>hash(800+n);
    const head=()=>anchor+moves.length;
    function block(n,full){
        const move=moves.find(item=>item.n===n);
        return {number:e.toQuantity(n),hash:blockHash(n),parentHash:blockHash(n-1),timestamp:'0x100',
            transactions:move?[full?move.tx:move.tx.hash]:[]};
    }
    function height(tag){
        if(tag==='latest'||tag==='finalized')return head();
        if(typeof tag==='object')return Number(BigInt(tag.blockHash))-800;
        return Number(BigInt(tag));
    }
    function read(call,tag){
        const n=height(tag),{name,args}=abi.parseTransaction({data:call.data});
        const to=e.getAddress(call.to),i=sales.indexOf(to);
        const settled=index=>moves.some(move=>move.i===index&&move.n<=n);
        const paid=i===0&&settled(0),refunded=i===1&&settled(1);
        let vals={
            projectRegistry:[registry],projectDisabled:[true],allowedToken:[true],emergencyPaused:[true],
            projects:[applicant,hash(700),hash(701),0n,3],isEligible:[true],
            projectId:[i+1],policy:[factories[i]],termsHash:[hash(503+i)],
            terms:[asset,payment,1n,1n,1n,40n,40n,1n,200n],
            claimStatus:i===0?[[10n,10n,paid?10n:0n,paid?0n:10n,0n,0n,0n,false]]:
                [[10n,10n,0n,0n,0n,0n,refunded?0n:10n,refunded]],
            outcome:[i===0?1:2],applicant:[applicant],inventoryFunded:[true],cancelled:[false],
            decimals:[0],allowance:[0],vestingStart:[0],vestingCliff:[0],vestingDuration:[0],vestingInterval:[0],
            paymentBalanceRequired:[refunded?0n:10n],saleBalanceRequired:[paid?0n:10n],
            totalContributed:[10n],totalAllocated:[10n],totalClaimed:[paid?10n:0n],totalRefunded:[refunded?10n:0n],
            proceedsPaid:[0],bootstrapSpent:[0],inventoryRequired:[10n],inventoryReturned:[0]
        }[name];
        if(name==='sales')vals=[factories.indexOf(to)===Number(args[0])-1?sales[Number(args[0])-1]:e.ZeroAddress];
        if(name==='balanceOf'){
            const holder=e.getAddress(args[0]),index=sales.indexOf(holder);
            vals=[index>=0?(to===asset&&index===0&&settled(0)||to===payment&&index===1&&settled(1)?0n:10n)
                :holder===wallet&&(to===asset?settled(0):settled(1))?10n:0n];
        }
        if(name==='claim'||name==='refund'){
            if(i!==(name==='claim'?0:1)||settled(i))throw Error('Payout unavailable');
            return '0x';
        }
        if(!vals)throw Error('Unexpected call '+name);
        return abi.encodeFunctionResult(name,vals);
    }
    const provider={
        on(event,callback){patterns[event]=callback;},
        async request({method,params=[]}){
            switch(method){
                case 'eth_chainId':return '0x61';
                case 'eth_accounts':case 'eth_requestAccounts':return connected?[wallet]:[];
                case 'eth_getBlockByNumber':return block(height(params[0]),params[1]);
                case 'eth_getCode':return codes.get(params[0].toLowerCase())?.code||'0x';
                case 'eth_call':return read(...params);
                case 'eth_estimateGas':return '0x10000';
                case 'eth_gasPrice':return '0x1';
                case 'eth_getTransactionCount':return e.toQuantity(7+moves.length);
                case 'eth_getTransactionByHash':return moves.find(m=>m.tx.hash===params[0])?.tx??null;
                case 'eth_getTransactionReceipt':return moves.find(m=>m.tx.hash===params[0])?.receipt??null;
                case 'eth_sendTransaction':{
                    ++attempts;
                    if(mode==='reject')throw Object.assign(Error('cancelled'),{code:4001});
                    const tx=params[0],i=sales.indexOf(e.getAddress(tx.to)),n=head()+1;
                    const entry={...tx,input:tx.data,hash:hash(1000+n),blockHash:blockHash(n),blockNumber:e.toQuantity(n),chainId:'0x61'};
                    const log=(name,values,address)=>({...abi.encodeEventLog(name,values),address,blockHash:entry.blockHash,transactionHash:entry.hash});
                    moves.push({i,n,tx:entry,receipt:{transactionHash:entry.hash,blockHash:entry.blockHash,
                        blockNumber:entry.blockNumber,transactionIndex:'0x0',status:'0x1',
                        logs:[log(i?'Refunded':'Claimed',[wallet,10n],sales[i]),log('Transfer',[sales[i],wallet,10n],i?payment:asset)]}});
                    if(mode==='lost')throw Error('RPC response lost');
                    return entry.hash;
                }
                default:throw Error('Unexpected RPC '+method);
            }
        }
    };
    const journal=createSolverJournal(localStorage,navigator.locks,ethers);
    mountLaunchpadWallet(document,provider,ethers,journal,projects);
    let step='initial';
    const wait=async(predicate)=>{
        for(let i=0;i<200;i++){if(predicate())return;await new Promise(ok=>setTimeout(ok,15));}
        throw Error('Timeout at '+step+': '+$('walletStatus').textContent+' / '+$('transactionStatus').textContent);
    };
    const status=text=>wait(()=>$('walletStatus').textContent.includes(text));
    const assert=(ok,message)=>{if(!ok)throw Error(message);};
    const idle=()=>wait(()=>$('controls').getAttribute('aria-busy')!=='true');
    const connect=async key=>{
        step='connect '+key;
        await idle();
        $('project').value=key;
        $('project').dispatchEvent(new Event('change'));
        $('connect').click();
        await status('BSC97');
        await idle();
    };
    const review=async()=>{
        step='review';
        await idle();
        $('review').click();
        await wait(()=>!$('send').disabled);
        await idle();
    };
    await connect('legacy:1');
    assert($('position').textContent.includes('청구 가능 10'),'Legacy paused sale lost claim');
    await review();
    $('send').click();
    await status('취소');
    assert(attempts===1,'Wallet did not receive cancellation fixture');
    await review();
    mode='lost';
    $('send').click();
    await status('RPC response lost');
    $('review').click();
    await status('미확정 거래');
    assert(attempts===2,'Unknown transaction was resent');
    await idle();
    connected=false;
    patterns.disconnect();
    assert($('controls').disabled&&$('send').disabled,'Disconnect kept a write enabled');
    connected=true;
    await connect('legacy:1');
    step='recover';
    await idle();
    $('history').querySelector('button').click();
    await wait(()=>$('transactionStatus').textContent.includes('영수증과 장부 일치'));
    assert(!$('txHash').value&&attempts===2,'Automatic recovery required a hash or sent again');
    await connect('new:2');
    assert($('position').textContent.includes('환불 가능 10'),'New paused sale lost refund');
    await review();
    mode='ok';
    $('send').click();
    await status('제출됨');
    step='recover';
    await idle();
    $('history').querySelector('button').click();
    await wait(()=>$('transactionStatus').textContent.includes('영수증과 장부 일치'));
    assert(attempts===3&&!$('action').querySelector('[value="contribute"]'),'Unexpected participation path');
    await report({pass:['paused legacy claim','wallet rejection','duplicate suppression','disconnect and hashless recovery','paused new Factory refund','new participation locked']});
}catch(error){await report({error:error.message});}
