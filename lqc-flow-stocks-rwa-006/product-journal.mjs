import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const origin=new URL('../lqc-flow-production-readiness-058-a/product-journal.mjs',import.meta.url);
let source=readFileSync(origin,'utf8').replaceAll('import.meta.url',JSON.stringify(origin.href));
const old="binding.quotaVerified===true&&(binding.chain===97||(sourceEnabled===true&&binding.chain===31337&&binding.service==='Intent/Solver'&&/^0x[0-9a-f]{64}$/.test(binding.ticketId)&&/^0x[0-9a-f]{64}$/.test(binding.reservationBlockHash)))";
const next="((binding.chain===97&&binding.quotaVerified===true)||(sourceEnabled===true&&binding.chain===31337&&binding.service==='Stocks & RWA'&&binding.quotaPlanned===true&&/^0x[0-9a-f]{64}$/.test(binding.ticketId)&&/^0x[0-9a-f]{64}$/.test(binding.ticketDigest)))";
assert.equal(source.split(old).length,2);
source=source.replace(old,next);
export const {accountJournal}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
