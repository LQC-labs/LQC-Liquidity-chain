import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const origin=new URL('../lqc-flow-production-readiness-058-a/product-api.mjs',import.meta.url);
let source=readFileSync(origin,'utf8').replace(/from (['"])(\.\.?\/[^'"]+)\1/g,(_,q,p)=>'from '+JSON.stringify(new URL(p,origin).href));
const edit=(a,b)=>{assert.equal(source.split(a).length,2,a);source=source.replace(a,b);};
edit('n>16384','n>32768');
edit(JSON.stringify(new URL('./screen-assets.mjs',origin).href),JSON.stringify(new URL('./screen-assets.mjs',import.meta.url).href));
edit('plans,inspect,submit,observe,catalog})','plans,inspect,submit,observe,catalog,rwa})');
edit("                fail(404,'NOT_FOUND');\n            }\n            if(req.method!=='POST'",`                if(url.pathname==='/api/rwa/catalog'||url.pathname==='/api/rwa/rights'||url.pathname==='/api/rwa/orders'){
                    const value=await exclusive(async()=>{const data=await rwa.read(url.pathname,account,url.searchParams);if(hub.session(token)!==account)fail(403,'SESSION_CHANGED');return data;});
                    return reply(200,value);
                }
                fail(404,'NOT_FOUND');
            }
            if(req.method!=='POST'`);
edit("            if(url.pathname==='/api/account/prepare'){`".slice(0,-1),`            if(url.pathname==='/api/rwa/quote'){
                const value=await exclusive(async()=>{if(hub.session(token)!==account)fail(403,'SESSION_CHANGED');return rwa.quote(account,input);});
                return reply(200,value);
            }
            if(url.pathname==='/api/account/prepare'){`);
edit('journal.prepare(p.binding);','journal.prepare(p.binding);rwa.prepared(p.binding.id);');
edit("if(!journal.cancel(p.binding))fail(409,'CANCEL_HOLD');","if(!journal.cancel(p.binding))fail(409,'CANCEL_HOLD');rwa.cancelled(p.binding.id);");
edit('}catch(e){journal.hold(p.binding);throw e;}','}catch(e){journal.hold(p.binding);rwa.held(p.binding.id);console.log("RWA_PRODUCT_SUBMIT_HOLD");throw e;}');
edit('                            recheck:async()=>{','                            ticketHybrid:input.ticketHybrid,\n                            recheck:async()=>{');
edit('return {hash:row.hash,state:journal.result(p.binding,row.hash)};',`const pending=journal.result(p.binding,row.hash);
                        if(row.evidence){journal.confirm(p.binding,row.hash,row.evidence);}
                        return {hash:row.hash,state:row.evidence?'LOCAL_EXECUTION_FINALIZED':pending,chain:row.chain};`);
edit('return {origin,exclusive,close:', 'return {origin,exclusive,close:');
export const {openProductApi}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
