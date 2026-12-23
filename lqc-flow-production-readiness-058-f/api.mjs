import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const origin=new URL('../lqc-flow-production-readiness-058-a/product-api.mjs',import.meta.url);
let source=readFileSync(origin,'utf8').replace(/from (['"])(\.\.?\/[^'"]+)\1/g,(_,q,p)=>'from '+JSON.stringify(new URL(p,origin).href));
function edit(a,b){assert.equal(source.split(a).length,2,a);source=source.replace(a,b);}
edit('from '+JSON.stringify(new URL('./screen-assets.mjs',origin).href),'from '+JSON.stringify(new URL('./screen-assets.mjs',import.meta.url).href));
edit('submit,observe,catalog}', 'submit,observe,catalog,buildPlan,authorizedWallets,financeWallet}');
edit("const roles=new Map([[owner.toLowerCase(),'USER'],[other.toLowerCase(),'USER']]);","const roles=new Map(authorizedWallets.map(address=>[address.toLowerCase(),'USER']));");
edit('const requests=journal.rows(account);',`const requests=[...view.activity,...journal.rows(account)];
        const byId=new Map();
        for(const row of requests){
            const prior=byId.get(row.id);
            if(prior&&prior.tx!==row.tx)fail(409,'ACTIVITY_LINEAGE_CONFLICT');
            byId.set(row.id,row);
        }
        requests.splice(0,requests.length,...byId.values());`);
edit("let state=entries.length?'LOCAL_EXECUTION_HOLD':'BINDING_HOLD',reason=entries.length?'PROTECTED_EXECUTION_HOLD':'LIVE_BINDING_REQUIRED';",`const scoped=view.routeBindings.find(x=>x.service===base.service);
            let state=scoped?.state??'ACCOUNT_SCOPE_HOLD',reason=scoped?.reason??'ACCOUNT_SCOPE_REQUIRED';`);
edit("            const account=hub.session(token);\n            if(url.pathname==='/api/account/prepare'){",`            const account=hub.session(token);
            if(url.pathname==='/api/logout'){
                return await exclusive(()=>{hub.logout(token);return reply(200,{authenticated:false},{'Set-Cookie':'lqc_local_session=; Path=/api; HttpOnly; SameSite=Strict; Max-Age=0'});});
            }
            if(url.pathname==='/api/account/draft'){
                const result=await exclusive(async()=>{
                    if(hub.session(token)!==account)fail(403,'ACCOUNT_SCOPE_DENIED');
                    const item=await buildPlan(account,input);
                    checkRisk(item.binding);plans.set(item.binding.id,item);
                    return {id:item.binding.id};
                });return reply(201,result);
            }
            if(url.pathname==='/api/account/prepare'){`);
edit('n>16384','n>32768');
edit("if(typeof input.hybrid!=='string'||!/^0x[0-9a-fA-F]{10652}$/.test(input.hybrid))fail(400,'HYBRID_SIGNATURE_REQUIRED');",`const native=p.binding.admissionMode==='FINANCE_NATIVE',vote=p.binding.admissionMode==='FINANCE_HYBRID_VOTE';
                    if(!native&&(typeof input.hybrid!=='string'||!/^0x[0-9a-fA-F]{10652}$/.test(input.hybrid)))fail(400,'HYBRID_SIGNATURE_REQUIRED');
                    if((native||vote)&&(typeof input.nativeRaw!=='string'||!/^0x[0-9a-fA-F]+$/.test(input.nativeRaw)))fail(400,'SIGNED_FINANCE_TRANSACTION_REQUIRED');`);
edit('submit(p,input.hybrid,{','submit(p,{hybrid:input.hybrid,nativeRaw:input.nativeRaw},{');
edit('roles:{revenue:other,finance:owner,content:other,appeal:owner}','roles:{revenue:other,finance:financeWallet,content:other,appeal:owner}');
export const {openProductApi}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
