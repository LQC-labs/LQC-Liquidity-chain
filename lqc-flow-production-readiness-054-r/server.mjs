import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
const q=new URL("../lqc-flow-production-readiness-054-q/server.mjs",import.meta.url);
let source=readFileSync(q,"utf8");
const bridge=new URL("./http-bridge.mjs",import.meta.url).href;
const progress=new URL("./progress.mjs",import.meta.url).href;
const p=new URL("../lqc-flow-production-readiness-054-p/server.mjs",import.meta.url).href;
source=source.replace('new URL("../lqc-flow-production-readiness-054-p/server.mjs",import.meta.url)',`new URL(${JSON.stringify(p)})`);
source=source.replace('new URL("./http-bridge.mjs",import.meta.url).href',JSON.stringify(bridge));
source=source.replace('new URL("../lqc-flow-production-readiness-054-p/ledger.mjs",import.meta.url).href',
  JSON.stringify(new URL("../lqc-flow-production-readiness-054-p/ledger.mjs",import.meta.url).href));
const marker="text=text.replace('let source=readFileSync";
assert.equal(source.split(marker).length,2);
const extra=[
  ['process.umask(0o077);','import {progress} from '+JSON.stringify(progress)+';\nprocess.umask(0o077);'],
  ['    if(url.pathname==="/api/operations")',`    if(url.pathname==="/api/recovery/submission"){
      if(account!==release.account || role!=="USER") fail(403,"PROTECTED_SCOPE_DENIED");
      return send(200,progress(config.recoveryDb));
    }
    if(url.pathname==="/api/operations")`]
];
source=source.replace(marker,"patches.push(..."+JSON.stringify(extra)+");\n"+marker);
source=source.replace('JSON.stringify(import.meta.url));\nawait import','JSON.stringify('+JSON.stringify(new URL("../lqc-flow-production-readiness-054-q/server.mjs",import.meta.url).href)+'));\nawait import');
await import("data:text/javascript;base64,"+Buffer.from(source).toString("base64"));
