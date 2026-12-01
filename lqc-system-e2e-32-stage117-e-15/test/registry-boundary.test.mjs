import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';

const code=path=>readFileSync('src/'+path,'utf8');
const base=path=>readFileSync('../lqc-system-e2e-32-stage117-e-14-8/src/'+path,'utf8');
test('partition classifier reuses only validated risk-reduction branches and keeps Registry binding guards',()=>{
    const relay=code('LQCSponsoredRelay.sol'),expected=base('LQCSponsoredRelay.sol').replace(
        'budgetManager.reserveMonthly(digest,s.maxCost);\n        if(priority||loan.action==Lending.Action.Repay){',
        'bool emergency=priority||loan.action==Lending.Action.Repay;\n        budgetManager.reserveMonthly(digest,s.maxCost,emergency);\n        if(emergency){');
    assert.equal(relay,expected);
    for(const component of ['LQCGaslessServiceRegistry.sol','LQCGaslessAdapterRegistry.sol',
        'LQCGaslessFuturesAdapter.sol','LQCGaslessLendingAdapter.sol'])assert.equal(code(component),base(component));
    assert.match(relay,/s\.policyVersion!=policyVersion/);
    assert.match(relay,/extensions\.inspect\(calls,s\.account,extensionsVersion\)/);
    assert.match(relay,/serviceRoutes\.validate\(calls\[0\]\.to,calls\[0\]\.value,/);
    assert.doesNotMatch(relay,/delegatecall/);
});
test('measured Relay deployment includes internal Budget and Cost creation only once',()=>{
    const manifest=JSON.parse(readFileSync('deployment-candidate.json','utf8'));
    const rows=manifest.rows;
    assert.equal(rows.filter(x=>x.kind==='direct').length,15);
    assert.equal(rows.filter(x=>x.kind==='internal').length,2);
    assert.ok(rows.every(x=>x.runtimeBytes<=24576&&x.initcodeWithConstructorBytes<=49152));
    const relay=rows.find(x=>x.contract==='LQCSponsoredRelay');
    assert.equal(relay.runtimeBytes,23126);
    assert.ok(BigInt(relay.localGasMeasured)>BigInt(relay.staticCreationGasFloor));
    assert.ok(rows.filter(x=>x.kind==='internal').every(x=>x.staticCreationGasFloor===null));
});
