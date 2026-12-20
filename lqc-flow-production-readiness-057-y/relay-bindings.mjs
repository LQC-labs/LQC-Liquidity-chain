import assert from 'node:assert/strict';
import {ethers} from '../dex/node_modules/ethers/lib.esm/index.js';
export const profiles=[
    {name:'spot',services:['Spot']},{name:'lending',services:['Lending']},{name:'futures',services:['Futures']},
    {name:'dollar',services:['LQUSD']},{name:'ecosystem',services:['Launchpad','Creator','Space']}
];

/// The archived relay has an immutable policy. A separate candidate relay and
/// policy are therefore needed. Existing paused endpoints cannot send until
/// their actual account and adapter bindings have been installed and verified.
export async function bindProfiles(env,quota,finality,maximum,selection=profiles){
    const {at,deploy,send,read,hash}=env;
    await deploy('accountFactory',[]);await deploy('notional',[]);
    await send('notional','setPrice',[ethers.parseEther('120')]);
    const rows=[];
    for(const p of selection){
        const policy=p.name+'Policy',proof=p.name+'Proof',relay=p.name+'Relay';
        await deploy(policy,[at.owner,at.incident,97,ethers.parseEther('1'),maximum,maximum*8n,5,quota],'gasPolicy');
        const predicted=ethers.getCreateAddress({from:at.owner,nonce:BigInt(await env.ownerNonce())+1n});
        await deploy(proof,[finality?.address??ethers.ZeroAddress,finality?.hash??ethers.ZeroHash,97,predicted],'gasProof');
        await deploy(relay,[at.owner,at.incident,at.accountFactory,at[policy],at.notional,at[proof],await hash(proof)],'gasRelay');
        assert.equal(at[relay].toLowerCase(),predicted.toLowerCase());
        await send(policy,'beginOwnershipTransfer',[at[relay]]);await send(relay,'acceptPolicy',[]);
        await send('quota','enroll',[at[policy],at[relay],await hash(policy),await hash(relay)]);
        assert.equal((await read(relay,'policy')).toLowerCase(),at[policy].toLowerCase());
        assert.equal((await read(policy,'commonQuota')).toLowerCase(),quota.toLowerCase());
        assert.equal(await read(policy,'commonQuotaHash'),await hash('quota'));
        assert.equal((await read(policy,'owner')).toLowerCase(),at[relay].toLowerCase());
        assert.equal((await read(policy,'executor')).toLowerCase(),at[relay].toLowerCase());
        assert.equal(await read(policy,'maxTransactionsPerWalletPerDay'),5n);
        assert.equal(await read(relay,'paused'),true);
        const binding=await read('quota','bindings',[at[policy]]);
        assert.equal(binding[0],await hash(policy));assert.equal(binding[1].toLowerCase(),at[relay].toLowerCase());
        assert.equal(binding[2],await hash(relay));
        rows.push({...p,policy:at[policy],policyHash:await hash(policy),relay:at[relay],relayHash:await hash(relay),
            proof:at[proof],proofHash:await hash(proof),state:'POLICY_BOUND_ROUTE_PAUSED'});
    }
    assert.equal(await read('quota','memberCount'),BigInt(selection.length));
    return rows;
}
