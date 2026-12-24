// SPDX-License-Identifier: MIT
import {randomBytes} from 'node:crypto';
import {getAddress} from '../../dex/node_modules/ethers/lib.esm/index.js';

export const unauthorized=()=>Object.assign(Error('지갑 인증 또는 권한을 다시 확인하세요.'),{status:401});
const newToken=()=>randomBytes(32).toString('hex');

export function walletAccess({origin,chainId,vaults,verifyWallet,rolesFor,clock=Date.now}) {
  const challenges=new Map(),sessions=new Map();
  const domain=new URL(origin).host;
  function clean(map) {
    for(const [key,row] of map)if(row.expires<=clock())map.delete(key);
    if(map.size>=1024)throw unauthorized();
  }
  function vault(scope){
    if(!['legacy','space'].includes(scope)||!vaults[scope])throw unauthorized();
    return getAddress(vaults[scope]);
  }
  async function authorize(scope,token){
    const row=sessions.get(token);
    if(!row||row.scope!==scope||row.expires<=clock())throw unauthorized();
    let roles;
    try {
      if(!await verifyWallet(row.account,row.message,row.signature))throw unauthorized();
      roles=await rolesFor(scope,row.account);
    }
    catch { sessions.delete(token); throw unauthorized(); }
    if(sessions.get(token)!==row||row.expires<=clock()||!roles.length||
       JSON.stringify([...roles].sort())!==row.roles) {
      sessions.delete(token);
      throw unauthorized();
    }
    return {account:row.account,roles};
  }
  function issue(scope,account,operation,binding={},token){
    clean(challenges);
    const issued=clock(),expires=issued+60000,nonce=newToken();
    const target=vault(scope);
    const message=[
      `${domain} LQC Creator Hub authentication`,`URI: ${origin}`,`Chain ID: ${chainId}`,
      `Scope: ${scope}`,`Vault: ${target}`,`Account: ${account}`,`Operation: ${operation}`,
      `Context: ${JSON.stringify(binding)}`,`Nonce: ${nonce}`,
      `Issued At: ${new Date(issued).toISOString()}`,`Expiration Time: ${new Date(expires).toISOString()}`,
      'Authentication only. No transaction permission.',
    ].join('\n');
    challenges.set(nonce,{scope,account,operation,binding:JSON.stringify(binding),token,message,expires});
    return {chainId,nonce,message};
  }
  async function consume(scope,nonce,operation,binding,signature,account,token){
    const row=challenges.get(nonce);
    if(!row||row.scope!==scope||row.account!==account||row.token!==token)throw unauthorized();
    challenges.delete(nonce);
    if(row.operation!==operation||row.binding!==JSON.stringify(binding)||row.expires<=clock()||
       !await verifyWallet(account,row.message,signature)||row.expires<=clock())throw unauthorized();
    return row.message;
  }
  return {
    challenge(scope,value) { return issue(scope,getAddress(value),'login'); },
    async login(scope,value,nonce,signature) {
      const account=getAddress(value);
      const message=await consume(scope,nonce,'login',{},signature,account);
      const roles=await rolesFor(scope,account);
      if(!roles.length)throw unauthorized();
      clean(sessions);
      for(const [key,row] of sessions)if(row.account===account&&row.scope===scope)sessions.delete(key);
      const token=newToken();
      sessions.set(token,{scope,account,message,signature,roles:JSON.stringify([...roles].sort()),expires:clock()+900000});
      return token;
    },
    logout(scope,token) { if(sessions.get(token)?.scope===scope)sessions.delete(token); },
    authorize,
    async issueApproval(scope,token,context){
      const session=await authorize(scope,token);
      if(scope!=='space'||!session.roles.includes('finance'))throw unauthorized();
      return issue(scope,session.account,'space-approval-review',context,token);
    },
    async verifyApproval(scope,token,context,proof){
      const session=await authorize(scope,token);
      if(scope!=='space'||!session.roles.includes('finance'))throw unauthorized();
      await consume(scope,proof?.nonce,'space-approval-review',context,proof?.signature,session.account,token);
      return authorize(scope,token);
    },
  };
}
