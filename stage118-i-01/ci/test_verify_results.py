import json, tempfile, unittest
from pathlib import Path
from verify_results import check_tests,check_sizes,EXPECTED,CONTRACTS

def good(): return {'test/DualCreatorGate.t.sol:DualCreatorGateTest':{'test_results':{k+'()':{'status':'Success'} for k in EXPECTED}}}
class Checks(unittest.TestCase):
    def test_all_expected(self): self.assertEqual(check_tests(good())['pass'],9)
    def test_missing(self):
        x=good(); next(iter(x.values()))['test_results'].pop(next(iter(EXPECTED))+'()')
        with self.assertRaises(ValueError): check_tests(x)
    def test_failed(self):
        x=good(); next(iter(next(iter(x.values()))['test_results'].values()))['status']='Failure'
        with self.assertRaises(ValueError): check_tests(x)
    def test_skipped(self):
        x=good(); next(iter(next(iter(x.values()))['test_results'].values()))['status']='Skipped'
        with self.assertRaises(ValueError): check_tests(x)
    def test_extra_suite(self):
        x=good(); x['unrelated']={}
        with self.assertRaises(ValueError): check_tests(x)
    def sizes(self,runtime,init):
        with tempfile.TemporaryDirectory() as temp:
            p=Path(temp)
            for n in CONTRACTS:
                d=p/(n+'.sol'); d.mkdir(); (d/(n+'.json')).write_text(json.dumps({'deployedBytecode':{'object':runtime},'bytecode':{'object':init}}))
            return check_sizes(p)
    def test_exact_limits(self): self.assertEqual(self.sizes('0x'+'00'*24576,'0x'+'00'*(49152-320))[CONTRACTS[0]]['runtimeBytes'],24576)
    def test_runtime_exceeds(self):
        with self.assertRaises(ValueError): self.sizes('0x'+'00'*24577,'0x00')
    def test_init_exceeds(self):
        with self.assertRaises(ValueError): self.sizes('0x00','0x'+'00'*(49153-320))
    def test_unlinked(self):
        with self.assertRaises(ValueError): self.sizes('0x__$abcdef$__','0x00')
    def test_empty(self):
        with self.assertRaises(ValueError): self.sizes('0x','0x00')
if __name__=='__main__': unittest.main(verbosity=2)
