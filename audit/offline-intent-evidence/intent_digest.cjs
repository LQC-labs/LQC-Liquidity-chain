'use strict';
const DOMAIN_TYPE = 'EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)';
const INTENT_TYPE = 'ExecutionIntent(bytes32 proofHash,address sender,address target,bytes32 calldataHash,uint256 value,uint256 nonce,uint256 deadline)';
const status = (value, details = {}) => ({status: value, ...details});
function demand(value, message) { if (!value) throw Error(message); }

function hex(value, bytes, label) {
  demand(typeof value === 'string' && /^0x(?:[0-9a-f]{2})*$/.test(value.toLowerCase()), 'Invalid hex: ' + label);
  demand(bytes === null || value.length === bytes * 2 + 2, 'Invalid byte length: ' + label);
  return value.toLowerCase();
}
function uint(value, label) {
  demand((typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
    || (typeof value === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value)), 'Invalid uint256: ' + label);
  const number = BigInt(value);
  demand(number < 2n ** 256n, 'Out of range uint256: ' + label);
  return number;
}
function normalization(object, fields) {
  demand(object !== null && typeof object === 'object' && !Array.isArray(object), 'Expected evidence object');
  const result = {};
  for (const [field, type] of Object.entries(fields)) {
    if (object[field] == null) continue;
    result[field] = type === 'uint' ? uint(object[field], field)
      : hex(object[field], type === 'address' ? 20 : type === 'bytes' ? null : 32, field);
    if (type === 'address') demand(BigInt(result[field]) > 0n, 'Zero address: ' + field);
  }
  return result;
}
const complete = (object, fields) => Object.keys(fields).every(key => object[key] !== undefined);
const absent = reason => status('NOT_RUN', {reason});

function computeEpoch(evidence, profile, ethers, abiHash) {
  demand(evidence && typeof evidence === 'object' && !Array.isArray(evidence), 'Expected epoch witness');
  const roles = ['hub', 'registry', 'risk'];
  const fields = {chainId: 'uint', blockNumber: 'uint', blockHash: 'hash', contract: 'address', value: 'uint'};
  const rows = roles.map(role => evidence[role] == null ? {} : normalization(evidence[role], fields));
  if (rows.some(row => !complete(row, fields))) return null;
  const [first] = rows;
  for (const [index, row] of rows.entries()) {
    demand(row.chainId === BigInt(profile.chainId) && row.contract === profile[roles[index]].toLowerCase(),
      'Epoch contract or chain mismatch');
    demand(BigInt(row.blockHash) > 0n && row.blockHash === first.blockHash &&
      row.blockNumber === first.blockNumber, 'Epoch records do not share one block anchor');
  }
  return {executionEpoch: abiHash(['uint256','uint256','uint256'], rows.map(row => row.value)),
    blockHash: first.blockHash, blockNumber: first.blockNumber.toString()};
}

function compareRecord(record, role, expected) {
  const {domain, profile, order, route, hashes} = expected;
  const extra = {
    order: {sender: ['address', order.user], nonce: ['uint', order.nonce], deadline: ['uint', route.deadline],
      quoteHash: ['hash', hashes.quoteHash], selectedSolver: ['address', order.selectedSolver]},
    assignment: {quoteHash: ['hash', hashes.quoteHash], selectedSolver: ['address', order.selectedSolver],
      quoteExpiry: ['uint', order.quoteExpiry]},
    receipt: {receiptSolver: ['address', profile.receiptSolver.toLowerCase()]},
    settlement: {selectedSolver: ['address', order.selectedSolver]},
  };
  const emitters = {order: profile.quoteBook, assignment: profile.assignment,
    receipt: profile.receiptContract, settlement: profile.verifier};
  const fields = {chainId: ['uint', domain.chainId], hub: ['address', domain.hub],
    contract: ['address', emitters[role].toLowerCase()], intentDigest: ['hash', hashes.intentDigest], ...extra[role]};
  const types = Object.fromEntries(Object.entries(fields).map(([key, [type]]) => [key, type]));
  const normalized = normalization(record, types);
  for (const [key, value] of Object.entries(normalized)) demand(value === fields[key][1], role + ' ' + key + ' mismatch');
  return complete(normalized, fields) ? status('PASS', {scope: 'normalized record fields only'}) : absent('Record fields absent');
}

function review(fixture, context) {
  demand(fixture?.source === 'SYNTHETIC' && fixture?.kind === 'COMPETITIVE_INTENT',
    'Expected one explicitly synthetic competitive Intent');
  const {profile, ethers} = context;
  const abi = ethers.AbiCoder.defaultAbiCoder();
  const abiHash = (types, values) => ethers.keccak256(abi.encode(types, values));
  const checks = {};
  let domain, route, epoch, order, hashes, txLinkage;
  function check(name, missing, operation) {
    try { checks[name] = missing ? absent('Required evidence absent') : operation(); }
    catch (error) { checks[name] = status('FAIL', {reason: error.message}); }
  }
  check('domainSeparator', fixture.domain == null, () => {
    const fields = {chainId: 'uint', hub: 'address', router: 'address'};
    const dom = normalization(fixture.domain, fields);
    if (!complete(dom, fields)) return absent('Domain fields absent');
    demand((fixture.domain.name === undefined || fixture.domain.name === 'LQC Execution Intent') &&
      (fixture.domain.version === undefined || fixture.domain.version === '1'), 'Domain name or version mismatch');
    demand(dom.chainId === BigInt(profile.chainId) && dom.hub === profile.hub.toLowerCase()
      && dom.router === profile.router.toLowerCase(), 'Chain, Hub or Router differs from pinned domain');
    const typeHash = ethers.id(DOMAIN_TYPE);
    const domainSeparator = abiHash(['bytes32','bytes32','bytes32','uint256','address'],
      [typeHash, ethers.id('LQC Execution Intent'), ethers.id('1'), dom.chainId, dom.hub]);
    domain = {...dom, domainSeparator};
    return status('PASS', {value: domainSeparator, typeHash});
  });
  check('routeHash', fixture.route == null, () => {
    const fields = {dexId: 'hash', adapter: 'address', tokenIn: 'address', tokenOut: 'address',
      amountIn: 'uint', amountOutMinimum: 'uint', recipient: 'address', deadline: 'uint', routeData: 'bytes'};
    const normalized = normalization(fixture.route, fields);
    if (!complete(normalized, fields)) return absent('Raw route bytes or route fields absent');
    const r = normalized;
    demand(r.routeData.length <= 2_000_002, 'Route bytes exceed offline input limit');
    const routeDataHash = ethers.keccak256(r.routeData);
    const routeHash = abiHash(
      ['bytes32','address','address','address','uint256','uint256','address','uint256','bytes32'],
      [r.dexId, r.adapter, r.tokenIn, r.tokenOut, r.amountIn, r.amountOutMinimum, r.recipient, r.deadline, routeDataHash],
    );
    route = {...r, routeHash};
    return status('PASS', {value: routeHash, routeDataHash});
  });
  check('executionEpoch', fixture.epochs == null, () => {
    epoch = computeEpoch(fixture.epochs, profile, ethers, abiHash);
    return epoch ? status('PASS', {...epoch, historicalStateProof: 'NOT_RUN'}) : absent('Epoch witness fields absent');
  });
  check('intentDigest', !domain || !route || !epoch || fixture.order == null, () => {
    const fields = {user: 'address', nonce: 'uint', selectedSolver: 'address', quoteExpiry: 'uint'};
    order = normalization(fixture.order, fields);
    if (!complete(order, fields)) return absent('Order fields absent');
    demand(order.quoteExpiry <= route.deadline, 'Quote expiration exceeds Intent deadline');
    const quoteHash = abiHash(['bytes32','bytes32','address','uint256','bytes32'],
      [ethers.id('LQC Signed Route Quote V1'), route.routeHash, order.selectedSolver, order.quoteExpiry, epoch.executionEpoch]);
    const typeHash = ethers.id(INTENT_TYPE);
    const structHash = abiHash(['bytes32','bytes32','address','address','bytes32','uint256','uint256','uint256'],
      [typeHash, quoteHash, order.user, domain.router, route.routeHash, 0n, order.nonce, route.deadline]);
    const intentDigest = ethers.keccak256(ethers.concat(['0x1901', domain.domainSeparator, structHash]));
    hashes = {typeHash, quoteHash, structHash, intentDigest};
    if (fixture.route.intentHash != null) demand(hex(fixture.route.intentHash, 32, 'route Intent hash') === intentDigest,
      'Route intentHash mismatch');
    if (fixture.expectedDigest == null) return status('NOT_RUN', {...hashes, reason: 'Claimed digest absent'});
    demand(hex(fixture.expectedDigest, 32, 'claimed digest') === intentDigest, 'Claimed Intent digest mismatch');
    return status('PASS', hashes);
  });
  for (const role of ['order', 'assignment', 'receipt', 'settlement']) {
    check(role + 'Record', !hashes || fixture.records?.[role] == null, () =>
      compareRecord(fixture.records[role], role, {domain, profile, order, route, hashes}));
  }
  check('transactionReceiptLinkage', fixture.transactionEvidence == null || !hashes, () => {
    const report = context.previous.verifyFixture(fixture.transactionEvidence, context.verifiedPrior);
    if (report.cryptographicBinding.status !== 'PASS') return report.cryptographicBinding;
    const link = report.cryptographicBinding.linkage;
    demand(BigInt(link.chainId) === domain.chainId && report.checks.envelopeAndSettlementDomain.target === domain.hub
      && link.intentDigest === hashes.intentDigest && link.solver.toLowerCase() === order.selectedSolver,
    '13.8 chain, Hub, Intent or Solver mismatch');
    for (const role of ['receipt', 'settlement']) {
      for (const field of ['receiptHash', 'settlementId', 'transactionHash', 'blockHash']) {
        if (fixture.records?.[role]?.[field] != null) {
          demand(hex(fixture.records[role][field], 32, field) === link[field], role + ' ' + field + ' mismatch');
        }
      }
    }
    txLinkage = link;
    return status('PASS', {scope: 'synthetic 13.8 raw-byte and digest linkage', transactionHash: link.transactionHash,
      blockHash: link.blockHash, transactionIndex: link.transactionIndex});
  });
  const all = Object.entries(checks).filter(([key]) => key !== 'transactionReceiptLinkage' || fixture.transactionEvidence != null)
    .map(([, value]) => value.status);
  const overall = all.includes('FAIL') ? 'FAIL' : all.includes('NOT_RUN') ? 'NOT_RUN' : 'PASS';
  return {source: 'SYNTHETIC', checks, normalizedDigestEvidence: status(overall),
    linkage: hashes ? {chainId: Number(domain.chainId), hub: domain.hub, router: domain.router,
      intentDigest: hashes.intentDigest, quoteHash: hashes.quoteHash, selectedSolver: order.selectedSolver,
      nonce: order.nonce.toString(), deadline: route.deadline.toString(),
      epochBlockHash: epoch.blockHash, transactionReceipt: txLinkage ?? null} : null};
}

module.exports = {review};
