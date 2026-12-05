#!/usr/bin/env python3
"""Build a rooted audit archive from the prior verified inventory."""
import hashlib
import json
from pathlib import Path
import subprocess
import tarfile

ROOT = Path(__file__).resolve().parent.parent
STAGE = 'stage118-g-03'
BASE = 'lqc-system-e2e-32-stage118-g-01'
ORACLE = 'lqc-system-e2e-32-stage117-c'
GAS = 'lqc-system-e2e-32-stage118-e-04'
INTENT = 'lqc-system-e2e-32-stage117-e-14-8'
FUTURES = 'lqc-system-e2e-32-stage117-e-14-4-2'
LAUNCH = 'lqc-system-e2e-32-stage113-l'
SERVICE = 'lqc-system-e2e-32-stage113-z'
CORE = 'lqc-system-e2e-32-stage107-candidate'

def read(path):
    return json.loads((ROOT / path).read_text())

def write(name, value):
    (ROOT / STAGE / name).write_text(json.dumps(value, indent=2, ensure_ascii=False) + '\n')

def ref(path):
    path = Path(path)
    if (ROOT / path).is_symlink() or not (ROOT / path).is_file():
        raise ValueError(path)
    return {'path': path.as_posix(), 'sha256': hashlib.sha256((ROOT / path).read_bytes()).hexdigest()}

def artifact(stage, name, file=None):
    return f'{stage}/out/{file or name}.sol/{name}.json'

def candidate(name, source, output, version, kind='direct', dependencies=()):
    data = read(output)
    init = data['bytecode']['object']
    runtime = data['deployedBytecode']['object']
    return dict(contract=name, kind=kind, source=ref(source), artifact=ref(output),
                version=version, runtimeBytes=(len(runtime)-2)//2, initcodeWithoutArgumentsBytes=(len(init)-2)//2,
                constructor=next((row['inputs'] for row in data['abi'] if row['type']=='constructor'), []),
                dependencies=dependencies, state='UNDEPLOYED_BLOCKED')

def tree(path, suffixes):
    return [p.relative_to(ROOT).as_posix() for p in (ROOT / path).rglob('*')
            if p.is_file() and not p.is_symlink() and p.suffix in suffixes
            and not {'node_modules', 'out', 'cache', '.git'} & set(p.relative_to(ROOT / path).parts)]

subprocess.run(['sha256sum', '-c', '--quiet', f'{BASE}/SHA256SUMS'], cwd=ROOT, check=True)
baseline = read(f'{BASE}/audit-index.json')
updates = {
    'CreatorSpaceVault': candidate('CreatorSpaceVault', 'stage118-g-02/src/CreatorSpaceVault.sol',
        artifact('stage118-g-02','CreatorSpaceVault'), '118-G-02',
        dependencies=('Treasury','Finance Approver or Finance Batch','Governance','legacy Vault read-only binding','independent legacy attestor')),
    'LQCGaslessCreatorAdapter': candidate('LQCGaslessSpaceCreatorAdapter','stage118-g-02/src/LQCGaslessSpaceCreatorAdapter.sol',
        artifact('stage118-g-02','LQCGaslessSpaceCreatorAdapter'),'118-G-02',
        dependencies=('CreatorSpaceVault','LQCAccountFactory','reviewed notional quote','batch operator')),
    'LQCPayoutGate': candidate('LQCPayoutGate',f'{CORE}/src/creator/LQCPayoutGate.sol',
        artifact('stage118-g-02','LQCPayoutGate'),'118-G-02 embedded Gate build','internal',
        ('CreatorSpaceVault.configurePayoutGate','Risk authority','compatible dedicated recovery authority')),
}
candidates = [updates.get(row['contract'],row) for row in baseline['candidates'] if row['contract']!='SpaceExecutionBatch']
relay = candidate('LQCServiceEmergencyRelay','stage118-g-02-4/src/LQCServiceEmergencyRelay.sol',
    artifact('stage118-g-02-4','LQCServiceEmergencyRelay'),'118-G-02.4',
    dependencies=('Governance','Guardian','Risk Registry','Futures Registry and market ID',
                  'Lending Registry and market ID','optional Creator Gate','Launchpad Factory','Intent Hub'))
relay.update(reservedNonce=26,reservedAddress='0xD24d5A02c4d559bedcE6db8767cF58B5464CBA00',
             localDeploymentGasWithGate=2619445,localDeploymentGasWithoutGate=2573640,previousLocalGas=2326531)
candidates.append(relay)
oracle_names = ['LQCPythLazerBtcDecoderN08','LQCRedStoneBtcConsumerN18','LQCDualOracleBoundaryN07','LQCLazerRedStoneSessionN20']
oracle = [candidate(name,f'{ORACLE}/src/{name}.sol',artifact(ORACLE,name),'117-C') for name in oracle_names]
assert len({row['contract'] for row in candidates+oracle}) == len(candidates)+len(oracle) == 28
assert len({row['address'].lower() for row in baseline['onchain']}) == 43
order = {
    'gasless': [['LQCAccountFactory','LQCGaslessPolicy','LQCGaslessNativePriceGuard','LQCGaslessServiceRegistry'],
        ['LQCSponsoredRelay (creates Budget Manager, Cost Settlement, Proof Settlement)'],
        ['service Adapters after their immutable service dependencies; Creator Adapter after Space Vault'],
        ['Futures Adapter Registry','Staking Registry','Launchpad Policy']],
    'creator': [['predict Vault, Finance Batch, Gate and Risk Batch CREATE addresses before any deployment'],
        ['CreatorSpaceVault using approved Finance authority','SpaceFinanceBatch bound to Vault','LQCCreatorSpaces bound to Vault'],
        ['configurePayoutGate with approved Risk authority and dedicated compatible recovery authority','SpaceRiskBatch bound to Gate'],
        ['bind Space registry and Creator payout executor after verified role/address review']],
    'emergency': [['verify DEX, Futures, Lending, Launchpad and Intent target graph'],
        ['LQCServiceEmergencyRelay at reserved nonce 26'],['verify scope authority and optionally bind a held compatible Gate']],
    'oracle': [oracle_names[:2],oracle_names[2:3],oracle_names[3:],['register inactive market and verify Session binding']],
}
write('final-manifest.json', {
    'externalAudit':'NOT_RUN','operationalDeployment':'BLOCKED','chainId':97,
    'baselineManifest':baseline['manifest'],'baselineAuditIndex':ref(f'{BASE}/audit-index.json'),
    'counts':{'deployedDirect':38,'deployedInternal':5,'deployedTotal':43,'candidateDirect':20,'candidateInternal':4,
              'candidateGasless':18,'candidateCreatorOnly':5,'candidateEmergencyRelay':1,'candidateBaseTotal':24,
              'separateOracleDirect':4,'candidateAllTotal':28,'deployedAndCandidateTotal':71},
    'validation':{'preservedPass':190,'newPass':1,'newFail':0,'escrowLog':ref(f'{STAGE}/signed-escrow.log')},
    'onchain':baseline['onchain'],'candidates':candidates,'oracleCandidates':oracle,
    'accountTemplatesOutsideFixedCount':baseline['templates'],'dependencyOrder':order,
})
paths = {row['path'] for row in baseline['inventory']}
paths |= {f'{BASE}/SHA256SUMS',f'{BASE}/audit-index.json'}
for row in candidates+oracle:
    paths |= {row['source']['path'],row['artifact']['path']}
scopes=['stage118-g-02']+[f'stage118-g-02-{n}' for n in range(1,6)]
overlay = set().union(*(tree(stage,{'.sol','.mjs','.sh','.toml'}) for stage in scopes))
overlay |= {f'{STAGE}/README.md',f'{STAGE}/build-package.py',f'{STAGE}/test/run-local.sh',
            f'{STAGE}/test/signed-escrow.mjs',f'{STAGE}/signed-escrow.log',f'{STAGE}/final-manifest.json',f'{STAGE}/github-scope.json'}
paths |= overlay
paths |= set(tree(f'{CORE}/src/creator',{'.sol'}))
paths |= set(tree('lqc-system-e2e-32-stage117-e-15/app',{'.mjs'}))
paths |= {f'{CORE}/app/solver-journal.mjs','lqc-system-e2e-32-stage114-c/app/transaction-recovery.mjs',
          'dex/package.json','dex/package-lock.json',f'{GAS}/test/MockERC20.sol',f'{GAS}/test/LocalQuote.sol'}
for stage,names in [
    (GAS,'MockERC20 LocalQuote LQCAccountFactory LQCSmartAccount LQCGaslessPolicy LQCGaslessNativePriceGuard LQCSponsoredRelay LQCGaslessProofSettlement LQCGaslessServiceRegistry LQCGaslessCreatorAdapter LQCGaslessBudgetManager LQCGaslessCostSettlement'),
    (INTENT,'LQCRiskRegistry LQCDexRegistry LQCExecutionRouter LQCExecutionReceipt LQCSolverRegistry LQCSolverBondVault LQCSolverAssignment LQCSolverReputation LQCSignedIntentEscrow LQCInternalSolver LQCIntentSolverBinding LQCCompetitiveIntentHub LQCSolverQuoteBook'),
    (SERVICE,'MockERC20 LQCSourceEscrow LQCOracleManager LQCTestnetPriceFeed LQCLendingMarketRegistry LQCInterestRateModel LQCLendingInterestIndex LQCLendingCore LQCStakingVault LQCServiceEmergencyRelay'),
    (LAUNCH,'LQCLaunchProjectRegistry LQCRelayLaunchSaleFactory LQCFixedPriceSale'),
    (FUTURES,'LQCFuturesMarketRegistry LQCFuturesVault LQCPerpEngine LQCDualOracleBoundaryN07 LQCLazerRedStoneSessionN20'),
]:
    paths |= {artifact(stage,name) for name in names.split()}
for stage,name,file in [
    (CORE,'LQCCreatorRewardVault','LQCCreatorRewardVault'),(CORE,'LQCPayoutGate','LQCPayoutGate'),
    ('stage118-g-02','RecoveryFixture','CreatorIntegration.t'),('stage118-g-02-4','ServiceFixture','ServiceFixture'),
    (LAUNCH,'LQCLaunchSaleFactory','LegacyLaunchSaleFactoryFixture'),
    *((FUTURES,name,'FuturesE2E.t') for name in ('TestLazer','TestDecoder','TestReference')),
]:
    paths.add(artifact(stage,name,file))
checksums = ROOT / STAGE / 'SHA256SUMS'
checksums.write_text(''.join(f"{ref(path)['sha256']}  {path}\n" for path in sorted(paths)))
with tarfile.open(ROOT / STAGE / 'audit-handoff.tar.gz', 'w:gz') as bundle:
    for path in sorted(paths | {f'{STAGE}/SHA256SUMS'}):
        bundle.add(ROOT / path,arcname=path,recursive=False)
print(f'{len(paths)} files hashed')
