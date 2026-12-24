'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {review} = require('./review.cjs');

function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', name + '.json'), 'utf8'));
}
const receipt = review('receipt', fixture('receipt'));
const transaction = review('transaction', fixture('transaction'));
const digest = review('digest', fixture('digest'));
const header = review('header', fixture('header'));
assert.equal(receipt.checks.receiptInclusion.status, 'PASS');
assert.equal(transaction.cryptographicBinding.status, 'PASS');
assert.equal(digest.normalizedDigestEvidence.status, 'PASS');
assert.equal(header.structuralReview.status, 'PASS');
assert.equal(header.intentLinkage.status, 'PASS');
assert.equal(digest.linkage.intentDigest, header.intentLinkage.intentDigest);
assert.equal(digest.linkage.transactionReceipt.transactionHash, header.intentLinkage.transactionHash);
assert.equal(digest.linkage.transactionReceipt.blockHash, header.intentLinkage.blockHash);
assert.equal(header.canonicalChain.status, 'NOT_RUN');
assert.equal(header.cryptographicFinality.status, 'NOT_RUN');

const missing = fixture('header');
delete missing.intentEvidence;
assert.equal(review('header', missing).intentLinkage.status, 'NOT_RUN');
const conflict = fixture('header');
conflict.subject.transactionIndex = '1';
assert.equal(review('header', conflict).intentLinkage.status, 'FAIL');
process.stdout.write('Cross-module digest, transaction and block linkage PASS; missing NOT_RUN; mismatch FAIL\n');
