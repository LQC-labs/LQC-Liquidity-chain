#!/usr/bin/env python3
"""Fail closed unless all expected Forge cases and both deployable sizes are proven."""
import json, re, sys
from pathlib import Path
EXPECTED = frozenset('''testRealGateRecoversOnlyItsBoundGuardian testIndependentStopsAndOldScopePreserved testSpaceRecoveryFailsBeforeParentBindingAndUnauthorizedBind testWrongGateAndStaleAuthorityRejected testBundleRequiresBothButIndependentStopSurvives testAtomicBundleRollbackOnDownstreamRevert testRiskPolicyAdvanceInvalidatesRecoveryAndOldPermit testStaleSpaceRestrictionCannotConsumeNewChildState testExpiredRecoveryAndGuardianCannotRecover'''.split())
CONTRACTS = ('LQCServiceEmergencyRelayDual', 'LQCCreatorSpaceRecoveryRelay')

def check_tests(data):
    if not isinstance(data, dict): raise ValueError('Unexpected Forge JSON')
    suites = [(k,v) for k,v in data.items() if k.endswith(':DualCreatorGateTest')]
    if len(suites)!=1 or len(data)!=1: raise ValueError('Expected exactly one targeted suite')
    rows=suites[0][1]['test_results']
    if set(rows)!={name+'()' for name in EXPECTED}: raise ValueError('Test inventory mismatch')
    for name, row in rows.items():
        if row.get('status')!='Success': raise ValueError(f'Non-success test: {name}: {row.get("status")}')
    return {'pass':len(rows),'fail':0,'cases':sorted(rows)}

def code_size(value):
    if not isinstance(value,str) or not re.fullmatch(r'0x(?:[0-9a-fA-F]{2})+',value): raise ValueError('Missing, empty, or unlinked bytecode')
    return (len(value)-2)//2

def check_sizes(out):
    result={}
    for name in CONTRACTS:
        file=out/(name+'.sol')/(name+'.json')
        data=json.loads(file.read_text())
        runtime=code_size(data['deployedBytecode']['object']); init=code_size(data['bytecode']['object'])
        args=320 if name==CONTRACTS[0] else 64
        full=init+args
        if runtime>24576 or full>49152: raise ValueError(f'{name} size exceeds limit: {runtime}/{full}')
        result[name]={'runtimeBytes':runtime,'creationBytecodeBytes':init,'constructorArgumentBytes':args,'totalInitcodeBytes':full,'runtimeLimit':24576,'initcodeLimit':49152}
    return result

def main():
    report={'stage':'118-I-01.3','forgeTests':check_tests(json.loads(Path(sys.argv[1]).read_text())), 'bytecodeSizes':check_sizes(Path(sys.argv[2])),'liveDeployment':'NOT_RUN'}
    print(json.dumps(report,indent=2))
if __name__=='__main__': main()
