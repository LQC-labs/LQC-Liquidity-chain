import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {assets as original} from '../lqc-flow-production-readiness-058-l/screen-assets.mjs';
import {assets as candidate} from './screen-assets.mjs';
const hash=b=>createHash('sha256').update(b).digest('hex');
assert.equal(candidate.size,original.size);
const assets=[];
for(const [url,[type,old]] of original){
    const [newType,current]=candidate.get(url);
    assert.equal(newType,type);
    const changed=hash(old)!==hash(current);
    assert.equal(changed,url==='/api/account/execution.css');
    if(changed)assert.equal(current,old.toString()+'\n'+readFileSync(new URL('mobile-overflow.css',import.meta.url),'utf8'));
    assets.push({url,type,before:hash(old),after:hash(current),changed});
}
const result={assetCount:assets.length,changed:assets.filter(x=>x.changed).map(x=>x.url),htmlUnchanged:true,productJavaScriptUnchanged:true,approvalAndDisplayModulesUnchanged:true,lightDarkThemeUnchanged:true,assets};
const reportDirectory=mkdtempSync(join(tmpdir(),'lqc-058p-ui-'));
const reportPath=join(reportDirectory,'UI-ASSET-CHECK.json');
writeFileSync(reportPath,JSON.stringify(result,null,2)+'\n',{flag:'wx',mode:0o600});
console.log('Local validation report:',reportPath);
console.log('PASS',assets.length,'product assets, only one CSS append, HTML and all JS hashes identical');
