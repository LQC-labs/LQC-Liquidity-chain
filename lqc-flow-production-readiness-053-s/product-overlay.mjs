import assert from "node:assert/strict";

export function integrateKeyActions(source){
  const previous='const keyPanel=mountKeyPanel(';
  const boundary='const protectedServices=new Set(';
  assert.equal(source.split(previous).length,2);
  assert.equal(source.split(boundary).length,2);
  const start=source.indexOf(previous);
  const end=source.indexOf(boundary);
  assert.ok(end>start);
  const content=source.slice(0,start)+source.slice(end);
  const selected='function shield(){';
  assert.equal(content.split(selected).length,2);
  return content.replace('import {mountKeyPanel} from "./key-panel.mjs";',
    'import {mountKeyActions} from "../lqc-flow-production-readiness-053-s/key-actions.mjs";')
    .replace('new Set(["spot","lending","earn","futures"])','new Set(["spot","lending","earn","futures","launchpad"])')
    .replace(selected,`mountKeyActions({
      root:document.querySelector("#wallet"),
      accountPicker:selector,
      wallet:window.LQCLocalWallet,
      selectedAccount:()=>window.LQCLocalWallet?selectedOwner():undefined,
      request:async(path,body)=>{
        const wallet=window.LQCLocalWallet;
        const expected=selectedOwner()?.toLowerCase();
        const [[current],chain]=await Promise.all([wallet.request({method:"eth_accounts"}),
          wallet.request({method:"eth_chainId"})]);
        if(!expected||current?.toLowerCase()!==expected||BigInt(chain)!==97n) throw Error("SESSION_CHANGED");
        if(path==="keys/status"){
          const policy=await shield().policy();
          if(policy.mode!=="QSHIELD_LOCAL") throw Error("PROTECTED_SCOPE_DENIED");
        }
        const reply=await readKeyApi("qshield/"+path,body);
        if((reply.owner&&reply.owner.toLowerCase()!==expected)||selectedOwner()?.toLowerCase()!==expected)
          throw Error("SESSION_CHANGED");
        return reply;
      }
    });
    `+selected);
}
