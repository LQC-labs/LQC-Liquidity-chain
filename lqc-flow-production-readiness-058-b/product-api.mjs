import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const original=new URL('../lqc-flow-production-readiness-058-a/product-api.mjs',import.meta.url);
let source=readFileSync(original,'utf8').replace(/from (['"])(\.\.?\/[^'"]+)\1/g,(_,q,p)=>'from '+JSON.stringify(new URL(p,original).href));
function edit(a,b){assert.equal(source.split(a).length,2,a);source=source.replace(a,b);}
edit('from '+JSON.stringify(new URL('./screen-assets.mjs',original).href),'from '+JSON.stringify(new URL('./screen-assets.mjs',import.meta.url).href));
edit('submit,observe,catalog}', 'submit,observe,catalog,buildPlan}');
edit("            if(url.pathname==='/api/account/prepare'){",`            if(url.pathname==='/api/account/draft'){
                const result=await exclusive(async()=>{
                    if(hub.session(token)!==account||account!==owner)fail(403,'ACCOUNT_SCOPE_DENIED');
                    const item=await buildPlan(account,input);
                    checkRisk(item.binding);
                    plans.set(item.binding.id,item);
                    return {id:item.binding.id};
                });
                return reply(201,result);
            }
            if(url.pathname==='/api/account/prepare'){`);
export const {openProductApi}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
