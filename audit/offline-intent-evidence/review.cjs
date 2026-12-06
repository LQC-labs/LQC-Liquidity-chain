'use strict';

const fs = require('node:fs');
const profile = require('./profile.json');
const receipt = require('./receipt_evidence.cjs');
const transaction = require('./transaction_evidence.cjs');
const digest = require('./intent_digest.cjs');
const header = require('./header_evidence.cjs');

function review(tool, fixture) {
  const ethers = receipt.loadEthers();
  const txContext = {previous: receipt, ethers, profile};
  const digestContext = {profile, ethers, previous: transaction, verifiedPrior: txContext};
  switch (tool) {
    case 'receipt': return receipt.verifyFixture(fixture, profile, ethers);
    case 'transaction': return transaction.verifyFixture(fixture, txContext);
    case 'digest': return digest.review(fixture, digestContext);
    case 'header': return header.verifyHeaders(fixture, {ethers, profile, previous: digest, prior: digestContext});
    default: throw Error('Expected receipt, transaction, digest or header tool');
  }
}

const stageStatus = {receipt: 'offlineEvidence', transaction: 'cryptographicBinding',
  digest: 'normalizedDigestEvidence', header: 'structuralReview'};

function main() {
  const [tool, file, ...extra] = process.argv.slice(2);
  const report = {tool, source: 'SYNTHETIC', bsc97E2e: {status: 'BLOCKED'},
    signatures: {eoa: {status: 'NOT_RUN'}, erc1271: {status: 'NOT_RUN'}},
    canonicalChain: {status: 'NOT_RUN'}, cryptographicFinality: {status: 'NOT_RUN'}};
  try {
    if (!file || extra.length) throw Error('Usage: node review.cjs <tool> <fixture.json>');
    report.result = review(tool, JSON.parse(fs.readFileSync(file, 'utf8')));
    report.status = report.result[stageStatus[tool]].status;
  } catch (error) {
    report.status = 'FAIL';
    report.reason = error.message;
  }
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (report.status === 'FAIL') process.exitCode = 1;
}

module.exports = {review};
if (require.main === module) main();
