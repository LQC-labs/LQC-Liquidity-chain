"""Compare approved compiler JSON supplied by support/run-rwa-verifier.py."""
import json
import sys

if not __debug__:
    raise SystemExit("Compiler comparison requires Python assertions")


def slots(artifact):
    layout = artifact['storageLayout']
    return [dict(label=row['label'], slot=row['slot'], offset=row['offset'],
                 type=layout['types'][row['type']]['label'], size=layout['types'][row['type']]['numberOfBytes'])
            for row in layout['storage']]


candidate, prior, prior_fee = json.load(sys.stdin)
checks = {}
for name, baseline, earlier_name in (
    ('RwaExecution', prior, 'RwaExecution'),
    ('RwaPreparedRisk', prior, 'RwaPreparedRisk'),
    ('historicalProof97', prior_fee, 'rwaProof97'),
):
    previous = baseline['artifacts'][earlier_name]
    current = candidate['artifacts'][name]
    old_selectors = previous['evm']['methodIdentifiers']
    new_selectors = current['evm']['methodIdentifiers']
    assert all(new_selectors.get(sig) == selector for sig, selector in old_selectors.items())
    assert all(entry in current['abi'] for entry in previous['abi'] if entry['type'] != 'constructor')
    old_slots, new_slots = slots(previous), slots(current)
    assert new_slots[:len(old_slots)] == old_slots
    if name == 'RwaExecution':
        assert current['abi'] == previous['abi'] and new_slots == old_slots
    checks[name] = {
        'baselineBytes': baseline['sizes'][earlier_name]['bytes'],
        'newBytes': candidate['sizes'][name]['bytes'],
        'preservedSelectors': old_selectors,
        'addedSelectors': {key: new_selectors[key] for key in sorted(new_selectors.keys() - old_selectors.keys())},
        'preservedStorage': old_slots,
        'addedStorage': new_slots[len(old_slots):],
        'constructorChanged': [a for a in previous['abi'] if a['type'] == 'constructor'] !=
                              [a for a in current['abi'] if a['type'] == 'constructor'],
    }

compiled = candidate['sizes']
assert all(artifact['bytes'] <= 24576 for artifact in compiled.values())
result = {
    'compiler': candidate['compiler'],
    'originalSettlementBytes': prior['existingSettlementBytes'],
    'candidateMaxContractBytes': max(entry['bytes'] for entry in compiled.values()),
    'candidateFiveCompiledContractsSumBytes': sum(entry['bytes'] for entry in compiled.values()),
    'baselineThreeComparedContractsSumBytes': sum(check['baselineBytes'] for check in checks.values()),
    'candidateThreeComparedContractsSumBytes': sum(check['newBytes'] for check in checks.values()),
    'checks': checks,
}
sys.stdout.write(json.dumps(result, indent=2) + '\n')
