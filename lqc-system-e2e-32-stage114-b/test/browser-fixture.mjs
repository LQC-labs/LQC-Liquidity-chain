import {ORDER,ROUTE} from '../../lqc-system-e2e-32-stage107-candidate/app/signed-intent-order.mjs';
import {mountSolverTrade} from '../app/solver-trade-page.mjs';
import {createSolverJournal} from '../../lqc-system-e2e-32-stage107-candidate/app/solver-journal.mjs';
import config from '../../lqc-system-e2e-32-stage114-a/app/service-config.mjs';

const result=async(data)=>fetch(new URL('/__114b_report',location.href),{method:'POST',body:JSON.stringify(data)});
const assert=(ok,message)=>{if(!ok) throw Error(message);};
try {
    const e=window.ethers;
    const profile=await (await fetch('../../lqc-system-e2e-32-stage114-a/app/signed-intent-deployment.json')).json();
    const [tokenIn,tokenOut]=['0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd','0x84a30A66cFCbb15453C83204B7e6eC436a0718Fc'];
    const signer='0x0000000000000000000000000000000000000042';
    const id='0x'+'12'.repeat(32), blockHash='0x'+'34'.repeat(32), txHash='0x'+'56'.repeat(32);
    const abi=new e.Interface([
        'function executionPaused() returns(bool)','function paused() returns(bool)','function swapsPaused() returns(bool)',
        'function recorder() returns(address)','function executor() returns(address)','function exposureManager() returns(address)',
        'function assigner() returns(address)','function intentHub() returns(address)','function hub() returns(address)',
        'function quoteBook() returns(address)','function assignments() returns(address)','function phase(bytes32) returns(uint8)',
        'function requestDetails(bytes32) returns(tuple(address,address,address,address,uint256,uint256,uint256,uint256,uint256))',
        'function bidderCount(bytes32) returns(uint256)','function selectedIntent(bytes32) returns(bytes32)',
        'function retryFor(bytes32) returns(bytes32)','function decimals() returns(uint8)',
        'function submit(bytes32,tuple(bytes32,address,uint256,uint256,uint256,bytes))',
        'function select(bytes32) returns(bytes32)',`function execute(${ORDER},${ROUTE},bytes) returns(uint256,bytes32)`,
        `function selectedExecution(bytes32) returns(${ORDER},${ROUTE})`,
        'function assignments(bytes32) returns(address,bytes32,uint256,uint256,bool)',
        `function quoteHash(${ORDER},${ROUTE}) returns(bytes32)`,
        'function bidAt(bytes32,uint256) returns(address,tuple(bytes32,address,uint256,uint256,uint256,bytes))',
        'function getDex(bytes32) returns(address,bool,uint32)',
        'function quoteExactInput(address,address,uint256,bytes) returns(uint256)',

        'event BidSubmitted(bytes32 indexed requestId,address indexed solver,uint256 guaranteedOut,uint256 expiry)'
    ]);
    const values={executionPaused:[false],paused:[false],swapsPaused:[false],recorder:[profile.binding],executor:[profile.router],
        exposureManager:[profile.assignments],assigner:[profile.quoteBook],intentHub:[profile.hub],hub:[profile.hub],
        quoteBook:[profile.quoteBook],assignments:[profile.assignments],phase:[1],
        requestDetails:[[signer,tokenIn,tokenOut,signer,0n,1n,1n,150n,300n]],bidderCount:[0],
        selectedIntent:[e.ZeroHash],retryFor:[e.ZeroHash],decimals:[18]};
    const digest='0x'+'78'.repeat(32),quote='0x'+'9a'.repeat(32);
    const routeData=e.AbiCoder.defaultAbiCoder().encode(['address[]'],[[tokenIn,tokenOut]]);
    Object.assign(values,{
        select:[digest],selectedExecution:[[signer,0n,signer,profile.adapter,200n],
            [digest,profile.dexId,tokenIn,tokenOut,1n,10n,signer,300n,routeData]],
        quoteHash:[quote],bidAt:[signer,[profile.dexId,profile.adapter,10n,0n,200n,routeData]],
        getDex:[profile.adapter,true,1n],quoteExactInput:[10n],execute:[10n,'0x'+'bc'.repeat(32)],
    });
    const entries=config.inventory;
    const codes=new Map(entries.map((item,i)=>[e.toBeHex(i+1),item.runtimeHash]));
    const ethers={...e,keccak256:code=>codes.get(code)??e.keccak256(code)};
    let chain='0x61',wallet=[signer],attempts=0,mode='reject',sent,confirmed=false;
    const handlers={};
    const block={number:'0x10',hash:blockHash,timestamp:'0x64',transactions:[txHash]};
    const provider={
        on(event,callback){handlers[event]=callback;},
        async request({method,params}) {
            if(method==='eth_chainId')return chain;
            if(method==='eth_accounts')return wallet;
            if(method==='eth_getCode')return e.toBeHex(entries.findIndex(item=>item.address===params[0])+1);
            if(method==='eth_getBlockByNumber')return block;
            if(method==='eth_getTransactionCount')return '0x7';
            if(method==='eth_getTransactionByHash')return confirmed?{...sent,input:sent.data,hash:txHash,blockHash,blockNumber:block.number}:null;
            if(method==='eth_getTransactionReceipt') {
                if(!confirmed)return null;
                const event=abi.encodeEventLog('BidSubmitted',[id,signer,e.parseUnits('1',18),200n]);
                return {transactionHash:txHash,blockHash,blockNumber:block.number,transactionIndex:'0x0',status:'0x1',
                    logs:[{...event,address:profile.quoteBook}]};
            }
            if(method==='eth_call'){
                const parsed=abi.parseTransaction({data:params[0].data});
                if(parsed.name==='submit')return '0x';
                const decoded=parsed.name==='assignments'&&parsed.fragment.inputs.length?[signer,quote,10n,200n,false]:values[parsed.name];
                return abi.encodeFunctionResult(parsed.fragment,decoded);
            }
            if(method==='eth_sendTransaction'){
                ++attempts;
                if(mode==='reject') throw Object.assign(Error('reject'),{code:4001});
                sent=params[0];
                if(mode==='send')return txHash;
                throw Error('RPC response lost');
            }
            throw Error('Unexpected RPC '+method);
        }
    };
    const journal=createSolverJournal(localStorage,navigator.locks,ethers);
    const panel=mountSolverTrade(document,provider,profile,journal,ethers);
    const $=id=>document.getElementById(id);
    const listing={phase:'OPEN',request:{tokenIn,tokenOut},outDecimals:18};
    $('requestId').value=id;
    $('solverAmount').value='1';
    $('solverExpiry').value='200';
    const wait=async(predicate)=>{
        for(let i=0;i<100;i++){if(predicate())return;await new Promise(ok=>setTimeout(ok,15));}
        throw Error('Timed out: '+$('solverStatus').textContent);
    };
    const status=(value)=>wait(()=>$('solverStatus').textContent.includes(value));
    panel.refresh(listing);
    $('solverReview').click();
    await status('거래 조건');
    assert(!$('solverSubmit').disabled,'Submit unavailable after review');
    $('solverSubmit').click();
    await status('취소');
    assert(attempts===1,'Rejection did not reach simulated wallet once');
    chain='0x38';
    handlers.chainChanged();
    panel.refresh(listing);
    $('solverReview').click();
    await status('BSC97');
    assert(attempts===1,'Wrong network reached wallet write');
    chain='0x61';
    values.executor=[e.ZeroAddress];
    panel.refresh(listing);
    $('solverReview').click();
    await status('ServiceUnavailable');
    assert(attempts===1,'Unconnected executor reached wallet write');
    values.executor=[profile.router];
    mode='timeout';
    $('solverReview').click();
    await status('거래 조건');
    $('solverSubmit').click();
    await status('RPC response lost');
    assert(attempts===2&&sent.nonce==='0x7','Nonce not bound before wallet dispatch');
    $('solverReview').click();
    await status('재송신 없이');
    assert(attempts===2,'Unknown submission was resent');
    wallet=[];
    handlers.disconnect();
    await wait(()=>$('solverWallet').textContent.includes('지갑을 연결'));
    assert($('solverSubmit').disabled,'Disconnect left submission enabled');
    wallet=[signer];
    handlers.accountsChanged();
    panel.refresh(listing);
    confirmed=true;
    $('solverRecoveryHash').value=txHash;
    $('solverRecover').click();
    await status('확정 영수증이 일치');
    assert(attempts===2,'Recovery submitted another transaction');
    mode='send';
    values.phase=[2];
    $('solverAction').value='select';
    panel.refresh({...listing,phase:'AWAITING_SELECTION'});
    $('solverReview').click();
    await wait(()=>$('solverReviewDetails').textContent.includes(digest));
    $('solverSubmit').click();
    await status('제출됨');
    assert(abi.parseTransaction({data:sent.data}).name==='select'&&attempts===3,'Selection did not reach wallet');
    values.phase=[3];
    values.selectedIntent=[digest];
    values.bidderCount=[1];
    $('solverAction').value='settle';
    $('solverSignature').value='0x1234';
    panel.refresh({...listing,phase:'SELECTED'});
    $('solverReview').click();
    await wait(()=>$('solverReviewDetails').textContent.includes(digest));
    $('solverSubmit').click();
    await wait(()=>attempts===4);
    assert(abi.parseTransaction({data:sent.data}).name==='execute','Settlement did not reach wallet');
    await result({pass:['review','rejection','wrong chain','missing role','duplicate suppression','disconnect recovery',
        'selection submission','settlement submission']});
} catch(error) {
    await result({error:error.message});
}
