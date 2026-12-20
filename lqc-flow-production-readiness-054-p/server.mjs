import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const config=JSON.parse(readFileSync(process.argv[2],"utf8"));
assert.ok(config.mode==="LOCAL_TEST_ONLY"&&typeof config.recoveryDb==="string","LOCAL_RECOVERY_CONFIG_REQUIRED");
const location=scope=>new URL("../"+scope+"/server.mjs",import.meta.url);
const resolved=source=>source.replaceAll("import.meta.url",JSON.stringify(origin.href));
const origin=location(config.live?"lqc-flow-production-readiness-052-c":"lqc-flow-production-readiness-051-b");
const ledger=new URL("./ledger.mjs",import.meta.url).href;
const patch=[
  ['process.umask(0o077);','import {recoveryView} from '+JSON.stringify(ledger)+';\nprocess.umask(0o077);'],
  ['    if(url.pathname==="/api/operations")',`    if(url.pathname==="/api/recovery/integrated"){
      return send(200,recoveryView(config.recoveryDb,account,role==="GOVERNANCE"));
    }
    if(url.pathname==="/api/operations")`],
  ['scope:"LOCAL_API_ADMISSION",blocked:release.blocked','scope:"LOCAL_API_ADMISSION",blocked:release.blocked,\n    integratedRecovery:recoveryView(config.recoveryDb,"",true)']
];
let source=readFileSync(origin,"utf8");
if(config.live){
  // The 052-C wrapper applies these rules to the existing authenticated API.
  // A direct legacy submit cannot bypass the protected gateway after this overlay.
  patch.push(['        let tx;',`        const transition=recoveryView(config.recoveryDb,account,false);
        return send(409,{error:transition.reason??"PROTECTED_GATEWAY_REQUIRED"});
        let tx;`]);
  const marker="const inject=access.map";
  assert.equal(source.split(marker).length,2);
  source=source.replace(marker,"access.push(..."+JSON.stringify(patch)+");\n"+marker);
}else{
  for(const [before,after] of patch){
    assert.equal(source.split(before).length,2,before);
    source=source.replace(before,after);
  }
  source=source.replace(/from "(\.[^"]+)"/g,(_,specifier)=>"from "+JSON.stringify(new URL(specifier,origin).href));
}
await import("data:text/javascript;base64,"+Buffer.from(resolved(source)).toString("base64"));
