import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const older=name=>new URL("../"+name,import.meta.url);
const overlay=older("lqc-flow-production-readiness-054-n/control-overlay.mjs");
const ledger=new URL("./ledger.mjs",import.meta.url);
const original=readFileSync(overlay,"utf8");
const marker='export const {openControl}=await import';
assert.equal(original.split(marker).length,2);
let wrapper=original.replace('new URL("../lqc-flow-production-readiness-054-m/control.mjs",import.meta.url)',
  "new URL("+JSON.stringify(older("lqc-flow-production-readiness-054-m/control.mjs").href)+")");
const previous=readFileSync(older("lqc-flow-production-readiness-054-o/cutover-source.txt"),"utf8");
const patch=readFileSync(new URL("./gate-source.txt",import.meta.url),"utf8");
wrapper=wrapper.replace(marker,previous+"\n"+patch+"\n"+marker);
wrapper='const pLedger='+JSON.stringify(ledger.href)+';\n'+wrapper;
export const {openControl}=await import("data:text/javascript;base64,"+Buffer.from(wrapper).toString("base64"));
