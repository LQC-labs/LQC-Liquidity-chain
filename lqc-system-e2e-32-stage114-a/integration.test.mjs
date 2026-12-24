import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import * as ethers from '../dex/node_modules/ethers/lib.esm/index.js';
import config from './app/service-config.mjs';
import {guardWallet} from './app/wallet-guard.mjs';
import {createIntentActions} from './app/intent-actions.mjs';
import {createCreatorPayoutGuard,protectCreatorHub} from './app/creator-payout.mjs';
const load=name=>JSON.parse(readFileSync(new URL('./app/'+name+'-deployment.json',import.meta.url)));
const mutate={method:'eth_sendTransaction',params:[{to:ethers.ZeroAddress,data:'0x'}]};

test('all three profiles pin reviewed addresses and the child contracts of the new Hub',()=>{
    const intent=load('signed-intent'),lending=load('lending'),staking=load('staking');
    assert.equal(intent.hub,config.services.intent.LQCCompetitiveIntentHub);
    for(const [role,name] of [['quoteBook','LQCSolverQuoteBook'],['verifier','LQCAtomicSettlementVerifier']]) {
        const child=config.internalCandidates.find(entry=>entry.contract===name);
        assert.equal(child.parent,intent.hub);
        assert.equal(child.address,intent[role]);
        assert.equal(child.runtimeHash,intent[role+'RuntimeKeccak256']);
    }
    assert.equal(lending.marketId,config.lendingMarketId);
    assert.equal(staking.vault,config.services.staking.LQCStakingVault);
});

test('Futures rejects both signing and sending before invoking the wallet',async()=>{
    const guarded=guardWallet({request:()=>assert.fail('wallet invoked')},'futures',()=>ethers);
    for(const request of [mutate,{method:'eth_signTypedData_v4'}]) {
        await assert.rejects(guarded.request(request),/OfficialDualOraclePending/);
    }
});

test('unregistered Lending market denies any write without forwarding it',async()=>{
    const registry=config.services.lending.LQCLendingMarketRegistry;
    const runtime=config.inventory.find(entry=>entry.address===registry).runtimeHash;
    const iface=new ethers.Interface(['function recoveryEpoch(bytes32) view returns(uint256)']);
    const guarded=guardWallet({request:({method,params})=>{
        if(method==='eth_chainId')return '0x61';
        if(method==='eth_getCode'){assert.equal(params[0],registry);return '0xab';}
        if(method==='eth_call')return iface.encodeFunctionResult('recoveryEpoch',[0n]);
        assert.fail('write forwarded');
    }},'lending',()=>({...ethers,keccak256:()=>runtime}));
    await assert.rejects(guarded.request(mutate),/ServiceUnavailable/);
});

test('legacy Intent destination and legacy typed data domain are rejected',async()=>{
    const profile=load('signed-intent');
    const legacy=config.inventory.find(entry=>entry.contract==='LQCCompetitiveIntentHub'&&entry.address!==profile.hub);
    const provider={request:()=>assert.fail('wallet invoked')};
    assert.throws(()=>createIntentActions(provider,{...profile,hub:legacy.address},ethers),/UnapprovedServiceAddress/);
    const guard=guardWallet(provider,'intent',()=>ethers);
    await assert.rejects(guard.request({method:'eth_sendTransaction',params:[{to:legacy.address}]}),/UnapprovedServiceAddress/);
    await assert.rejects(guard.request({method:'eth_signTypedData_v4',params:[ethers.ZeroAddress,
        JSON.stringify({domain:{chainId:97,verifyingContract:legacy.address}})]}),/UnapprovedIntentDomain/);
});

test('Creator rejects absent and held Gate before existing payout workflow',async()=>{
    const vault=config.services.creator.LQCCreatorRewardVault;
    const vaultHash=config.inventory.find(item=>item.address===vault).runtimeHash;
    const abi=new ethers.Interface(['function payoutGate() view returns(address)','function paymentsEnabled() view returns(bool)',
        'function held() view returns(bool)','function vault() view returns(address)','function guardian() view returns(address)']);
    for(const gate of [ethers.ZeroAddress,config.relayReservation.address]) {
        const results={payoutGate:gate,paymentsEnabled:false,held:true,vault,guardian:config.relayReservation.address};
        const rpc=async(method,params)=>{
            if(method==='eth_chainId')return '0x61';
            if(method==='eth_getBlockByNumber')return {hash:'0x'+'ab'.repeat(32)};
            if(method==='eth_getCode')return '0xab';
            const fragment=abi.parseTransaction({data:params[0].data}).fragment;
            return abi.encodeFunctionResult(fragment,[results[fragment.name]]);
        };
        const hub=protectCreatorHub({dispatch:()=>assert.fail('payout workflow invoked')},
            createCreatorPayoutGuard(rpc,{...ethers,keccak256:()=>vaultHash}));
        await assert.rejects(hub.dispatch('', 'payoutRequest',{}),gate===ethers.ZeroAddress?/CreatorGateMissing/:/CreatorPayoutHeld/);
    }
});
