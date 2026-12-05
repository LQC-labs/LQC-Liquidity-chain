// SPDX-License-Identifier: MIT
import {Interface,ZeroAddress,ZeroHash,getAddress,id,isHexString,keccak256}
  from '../../dex/node_modules/ethers/lib.esm/index.js';

const registryAbi=new Interface([
  'function vault() view returns(address)','function campaign(uint8) view returns(bytes32)',
  'function managerSpace(address) view returns(uint8)','function managers(uint256) view returns(address)',
  'function members(address) view returns(uint8,uint8)','function registrationNonce(address) view returns(uint256)',
]);
const gateAbi=new Interface([
  'function vault() view returns(address)','function risk() view returns(address)',
  'function guardian() view returns(address)','function policyVersion() view returns(uint256)',
  'function epoch() view returns(uint256)','function recoveryNonce() view returns(uint256)',
  'function held() view returns(bool)',
]);

export function spaceAuthority({policy,vault,rpc,read,call,verifyVault,finalized,latest}) {
  async function codeAt(address,expected,block) {
    const code=await rpc('eth_getCode',[address,{blockHash:block.hash,requireCanonical:true}]);
    if(code==='0x'||keccak256(code)!==expected)throw Error('Authority code mismatch');
  }
  return async function resolve(account,rewardId) {
    if(!policy||policy.mode!=='LOCAL_ONLY')throw Error('Creator authority unavailable');
    const subject=getAddress(account);
    const registry=getAddress(policy.registry), gate=getAddress(policy.gate);
    const space=policy.space;
    if(!Number.isInteger(space)||space<1||space>10||!isHexString(rewardId,32)||rewardId===ZeroHash) {
      throw Error('Invalid authority scope');
    }
    async function at(block) {
      const reg=(name,args=[])=>call(registryAbi,registry,name,args,block);
      const pg=(name,args=[])=>call(gateAbi,gate,name,args,block);
      await Promise.all([verifyVault(block),codeAt(registry,policy.registryHash,block),codeAt(gate,policy.gateHash,block)]);
      const [[boundRegistry],[boundGate],[registryVault],[gateVault],[campaign],reward,[payoutEpoch],
        [finance],[executor],[risk],[guardian],[policyVersion],[gateEpoch],[recoveryNonce],[held],
        [enabled],[revenueEvent]]=await Promise.all([
        read('spaceRegistry',[],block),read('payoutGate',[],block),reg('vault'),pg('vault'),reg('campaign',[space]),
        read('rewards',[rewardId],block),read('payoutEpoch',[],block),read('approver',[],block),
        read('payoutExecutor',[],block),pg('risk'),pg('guardian'),pg('policyVersion'),pg('epoch'),
        pg('recoveryNonce'),pg('held'),read('paymentsEnabled',[],block),read('rewardRevenueEvent',[rewardId],block),
      ]);
      const [,book,,asset,recipient,amount,paid]=reward;
      if(boundRegistry!==registry||boundGate!==gate||registryVault!==vault||gateVault!==vault||
          campaign===ZeroHash||book!==campaign||amount===0n||revenueEvent===ZeroHash) throw Error('Authority binding mismatch');
      const roleOwners={finance,risk,guardian,executor};
      const owners=Object.values(roleOwners);
      if(owners.includes(ZeroAddress)||new Set(owners).size!==owners.length)throw Error('Privileged roles overlap');

      async function membership(wallet) {
        const [[memberSpace,status],[managerSpace],[manager],[round]]=await Promise.all([
          reg('members',[wallet]),reg('managerSpace',[wallet]),reg('managers',[space]),reg('registrationNonce',[wallet]),
        ]);
        return {creator:memberSpace===BigInt(space)&&status===2n,
          exiting:memberSpace===BigInt(space)&&status===3n,operator:managerSpace===BigInt(space)&&manager===wallet,
          status:String(status),round:String(round)};
      }
      const [member,recipientMember]=await Promise.all([membership(subject),membership(recipient)]);
      const roles=Object.keys(roleOwners).filter(role=>roleOwners[role]===subject);
      const membershipRole=member.operator?'operator':
        subject===recipient&&(member.creator||member.exiting)?'creator':null;
      if(membershipRole&&roles.length)throw Error('Membership conflicts with a privileged role');
      if(membershipRole)roles.push(membershipRole);
      const fingerprint=id(JSON.stringify({
        vault,registry,gate,space,rewardId,revenueEvent,subject,roles,enabled,held,
        recipient,asset,amount:String(amount),paid,member,recipientMember,roleOwners,
        payoutEpoch:String(payoutEpoch),gateEpoch:String(gateEpoch),policyVersion:String(policyVersion),
        recoveryNonce:String(recoveryNonce),
      }));
      return {roles,fingerprint,held,enabled};
    }
    const stable=await finalized(),tip=await latest();
    const [approved,current]=await Promise.all([at(stable),at(tip)]);
    if(approved.fingerprint!==current.fingerprint)throw Error('Authority change requires finality');
    for(const block of [stable,tip]){
      const canonical=await rpc('eth_getBlockByNumber',[block.number,false]);
      if(canonical?.hash!==block.hash)throw Error('Authority block changed');
    }
    if((await latest()).hash!==tip.hash)throw Error('Authority latest block changed');
    return {...approved,block:stable};
  };
}
