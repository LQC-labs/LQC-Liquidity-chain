// SPDX-License-Identifier: MIT
export const capacity = 25;
const wallet = (index) => '0x' + index.toString(16).padStart(40,'0');
export function previewState() {
  return {
    spaces: Array.from({length:10}, (_,i) => ({ id:i+1, manager:i<8?wallet(100+i):null })),
    members: [
      { wallet:wallet(1), space:1, status:'active', round:1, scores:[80,60,70,90], amount:3400, paid:true },
      { wallet:wallet(2), space:1, status:'pending', round:1 },
      { wallet:wallet(3), space:2, status:'exiting', round:1, scores:[45,40,50,30], amount:1700, paid:false },
      { wallet:wallet(5), space:2, status:'exiting', round:1, scores:[30,40,50,20], amount:850, paid:true, exitAttested:true },
      { wallet:wallet(4), space:1, status:'active', round:1, scores:[65,50,90,60], amount:2125, paid:true },
    ],
    managerRequests: [],
  };
}
export const demoAccounts = {
  creator:{role:'creator',wallet:wallet(1)}, applicant:{role:'creator',wallet:wallet(2)},
  exiting:{role:'creator',wallet:wallet(3)}, newCreator:{role:'creator',wallet:wallet(8)},
  settled:{role:'creator',wallet:wallet(5)},
  manager:{role:'manager',wallet:wallet(100)}, other:{role:'manager',wallet:wallet(101)},
  newManager:{role:'manager',wallet:wallet(109)}, approver:{role:'approver',wallet:wallet(500)},
};
export const reserved = (state, space) => state.members.filter((m) => m.space===space &&
  ['active','approved','exiting'].includes(m.status)).length;
export const registered = (state, space) => state.members.filter((m) => m.space===space &&
  ['active','exiting'].includes(m.status)).length;
export function capabilities(state, session, space) {
  const target = state.spaces.find((s) => s.id===space);
  const member = state.members.find((m) => m.wallet===session.wallet);
  const ownSpace = member?.space===space;
  const manage = session.role==='manager'&&target?.manager===session.wallet;
  const canApply = !!target?.manager && session.role==='creator' &&
    (!member || ['rejected','exited'].includes(member.status)) &&
    !state.spaces.some((s)=>s.manager===session.wallet);
  return {
    manage, canApply,
    requestManager:session.role==='manager'&&!!target&&!target.manager&&
      !state.spaces.some((s)=>s.manager===session.wallet)&&
      !state.members.some((m)=>m.wallet===session.wallet&&m.status!=='exited')&&
      !state.managerRequests.some((entry)=>entry.wallet===session.wallet),
    activate:session.role==='creator'&&ownSpace&&member.status==='approved',
    exit:session.role==='creator'&&ownSpace&&member.status==='active',
    complete:session.role==='creator'&&ownSpace&&member.status==='exiting'&&
      member.paid===true&&member.exitAttested===true,
    member:session.role==='creator'&&ownSpace?member:null,
  };
}

export function applyPreviewAction(state, session, space, action, registrationVerified = false) {
  const rights = capabilities(state,session,space);
  const { type, target, round } = action;
  const member = state.members.find((m)=>m.wallet===(target??session.wallet));
  if (type==='registerManager'&&rights.requestManager&&registrationVerified) {
    state.managerRequests.push({space,wallet:session.wallet});
    return;
  }
  if (type==='apply'&&rights.canApply&&registrationVerified) {
    const next = {wallet:session.wallet,space,status:'pending',round:(member?.round??0)+1};
    state.members = [...state.members.filter((m)=>m.wallet!==session.wallet),next];
    return;
  }
  if (['approve','reject'].includes(type)&&rights.manage&&member?.space===space&&
      member.round===round&&member.status==='pending'&&
      (type==='reject'||(reserved(state,space)<capacity&&state.members.filter((m)=>
        ['active','approved','exiting'].includes(m.status)).length<250))) {
    member.status = type==='approve'?'approved':'rejected';
    return;
  }
  if (!target&&rights.member?.round===round&&
      ((type==='activate'&&rights.activate)||(type==='exit'&&rights.exit)||(type==='complete'&&rights.complete))) {
    member.status = {activate:'active',exit:'exiting',complete:'exited'}[type];
    if (type==='complete') member.space = null;
    return;
  }
  throw new Error('현재 역할 또는 상태에서는 이 작업을 진행할 수 없습니다.');
}

/** Prepares ownership evidence for a separately configured candidate. This never broadcasts a transaction. */
export async function prepareRegistrationProof({ provider, ethers, registry, expectedChain, expectedRuntime,
  wallet, space, manager, deadline }) {
  const rpc = (method,params=[])=>provider.request({method,params});
  const account = ethers.getAddress(wallet);
  const contract = ethers.getAddress(registry);
  const [chain, accounts, head] = await Promise.all([
    rpc('eth_chainId'),rpc('eth_accounts'),rpc('eth_getBlockByNumber',['finalized',false]),
  ]);
  if (BigInt(chain)!==BigInt(expectedChain)||accounts[0]?.toLowerCase()!==account.toLowerCase()||
      !ethers.isHexString(head?.hash,32)||!Number.isInteger(space)||space<1||space>10||
      typeof manager!=='boolean'||BigInt(deadline)<=BigInt(head.timestamp)) throw new Error('등록 문맥 불일치');
  const tag = {blockHash:head.hash,requireCanonical:true};
  const code = await rpc('eth_getCode',[contract,tag]);
  if(code==='0x'||ethers.keccak256(code)!==expectedRuntime)throw new Error('등록 계약 런타임 불일치');
  const abi = new ethers.Interface([
    'function registrationNonce(address) view returns(uint256)',
    'function registrationDigest(address,uint8,bool,uint256) view returns(bytes32)',
    'function applyCreator(uint8,uint256,bytes)',
    'function registerManager(address,uint8,uint256,bytes)',
  ]);
  const read = async (name,args)=>abi.decodeFunctionResult(name,await rpc('eth_call',[
    {to:contract,data:abi.encodeFunctionData(name,args)},tag,
  ]))[0];
  const nonce=await read('registrationNonce',[account]);
  const domain={name:'LQC Creator Spaces',version:'4',chainId:BigInt(chain),verifyingContract:contract};
  const types={Registration:[{name:'wallet',type:'address'},{name:'space',type:'uint8'},
    {name:'manager',type:'bool'},{name:'nonce',type:'uint256'},{name:'deadline',type:'uint256'}]};
  const message={wallet:account,space,manager,nonce,deadline};
  const digest=ethers.TypedDataEncoder.hash(domain,types,message);
  if(digest!==await read('registrationDigest',[account,space,manager,deadline])) throw new Error('등록 서명 형식 불일치');
  const signature=await rpc('eth_signTypedData_v4',[account,JSON.stringify(ethers.TypedDataEncoder.getPayload(domain,types,message))]);
  if((await rpc('eth_accounts'))[0]?.toLowerCase()!==account.toLowerCase()||
      BigInt(await rpc('eth_chainId'))!==BigInt(expectedChain)||
      (await rpc('eth_getBlockByNumber',[head.number,false]))?.hash!==head.hash) throw new Error('서명 문맥 변경');
  const walletCode=await rpc('eth_getCode',[account,tag]);
  if(walletCode==='0x'){
    if(ethers.recoverAddress(digest,signature)!==account) throw new Error('지갑 소유권 서명 오류');
  }else{
    const check=new ethers.Interface(['function isValidSignature(bytes32,bytes) view returns(bytes4)']);
    const result=await rpc('eth_call',[{to:account,data:check.encodeFunctionData('isValidSignature',[digest,signature])},tag]);
    if(check.decodeFunctionResult('isValidSignature',result)[0]!=='0x1626ba7e') throw new Error('계약 지갑 소유권 서명 오류');
  }
  return {to:contract,value:'0',digest,data:manager?
    abi.encodeFunctionData('registerManager',[account,space,deadline,signature]):
    abi.encodeFunctionData('applyCreator',[space,deadline,signature])};
}
