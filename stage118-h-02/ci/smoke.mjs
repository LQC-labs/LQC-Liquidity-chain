// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { ContractFactory, JsonRpcProvider, version } from './dex/node_modules/ethers/lib.esm/index.js';
import { recoverCreatorPayout } from './stage118-g-02/app/recovery.mjs';
import { openCostWallet } from './stage118-g-02-3/app/cost-wallet.mjs';
import { withRecoveryAnchor } from './lqc-system-e2e-32-stage114-c/app/transaction-recovery.mjs';

assert.equal(version, '6.17.0');
assert.equal(typeof recoverCreatorPayout, 'function');
assert.equal(typeof openCostWallet, 'function');
const journal = { read() {}, update() {}, recordConflict: () => 'conflict marker' };
assert.equal(withRecoveryAnchor(journal, null).recordConflict(), 'conflict marker');
const endpoint = process.argv[2];
assert.match(endpoint, /^http:\/\/127\.0\.0\.1:[0-9]+$/);
const node = new JsonRpcProvider(endpoint, 97, {staticNetwork:true, batchMaxCount:1, cacheTimeout:-1});
try {
  assert.match(await node.send('web3_clientVersion', []), /anvil\/v?1\.7\.1(?:\b|[-/])/i);
  assert.equal(await node.send('eth_chainId', []), '0x61');
  for (const [stage, contract] of [['stage118-g-02','CreatorSpaceVault'],['stage118-g-02-4','LQCServiceEmergencyRelay']]) {
    const artifact = JSON.parse(readFileSync(new URL(`./${stage}/out/${contract}.sol/${contract}.json`, import.meta.url)));
    const metadata = artifact.metadata;
    assert.match(metadata.compiler.version, /^0\.8\.30\+/);
    assert.equal(metadata.settings.viaIR, true);
    assert.equal(metadata.settings.evmVersion, 'shanghai');
  }
  const fixture = JSON.parse(readFileSync(new URL('./stage118-g-02-4/out/ServiceFixture.sol/ServiceFixture.json', import.meta.url)));
  const signer = await node.getSigner(0);
  const contract = await new ContractFactory(fixture.abi, fixture.bytecode.object, signer).deploy();
  const receipt = await contract.deploymentTransaction().wait();
  assert.equal(receipt.status,1);
  assert.notEqual(await node.getCode(contract.target),'0x');
  console.log('PASS audited recovery module, offline build settings and local Anvil deployment smoke');
} finally {
  node.destroy();
}
