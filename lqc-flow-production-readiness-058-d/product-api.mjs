import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const original=new URL('../lqc-flow-production-readiness-058-a/product-api.mjs',import.meta.url);
let source=readFileSync(original,'utf8').replace(/from (['"])(\.\.?\/[^'"]+)\1/g,(_,q,p)=>'from '+JSON.stringify(new URL(p,original).href));
function edit(a,b){assert.equal(source.split(a).length,2,a);source=source.replace(a,b);}
edit('from '+JSON.stringify(new URL('./screen-assets.mjs',original).href),'from '+JSON.stringify(new URL('./screen-assets.mjs',import.meta.url).href));
edit('submit,observe,catalog}', 'submit,observe,catalog,buildPlan,authorizedWallets,financeWallet}');
edit("const roles=new Map([[owner.toLowerCase(),'USER'],[other.toLowerCase(),'USER']]);","const roles=new Map(authorizedWallets.map(address=>[address.toLowerCase(),'USER']));");
edit('n>16384','n>32768');
edit("            if(url.pathname==='/api/account/prepare'){",`            if(url.pathname==='/api/account/draft'){
                const result=await exclusive(async()=>{
                    if(hub.session(token)!==account)fail(403,'ACCOUNT_SCOPE_DENIED');
                    const item=await buildPlan(account,input);
                    checkRisk(item.binding);plans.set(item.binding.id,item);
                    return {id:item.binding.id};
                });return reply(201,result);
            }
            if(url.pathname==='/api/account/prepare'){`);
edit("if(typeof input.hybrid!=='string'||!/^0x[0-9a-fA-F]{10652}$/.test(input.hybrid))fail(400,'HYBRID_SIGNATURE_REQUIRED');",`const native=p.binding.admissionMode==='FINANCE_NATIVE',vote=p.binding.admissionMode==='FINANCE_HYBRID_VOTE';
                    if(!native&&(typeof input.hybrid!=='string'||!/^0x[0-9a-fA-F]{10652}$/.test(input.hybrid)))fail(400,'HYBRID_SIGNATURE_REQUIRED');
                    if((native||vote)&&(typeof input.nativeRaw!=='string'||!/^0x[0-9a-fA-F]+$/.test(input.nativeRaw)))fail(400,'SIGNED_FINANCE_TRANSACTION_REQUIRED');`);
edit('submit(p,input.hybrid,{','submit(p,{hybrid:input.hybrid,nativeRaw:input.nativeRaw},{');
edit('roles:{revenue:other,finance:owner,content:other,appeal:owner}','roles:{revenue:other,finance:financeWallet,content:other,appeal:owner}');
export const {openProductApi}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
