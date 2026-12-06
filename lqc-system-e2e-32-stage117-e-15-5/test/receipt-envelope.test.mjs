import assert from 'node:assert/strict';
import test from 'node:test';
import {verifyReceiptEnvelope} from '../app/receipt-cost.mjs';

const payer='0x0000000000000000000000000000000000000001';
const relay='0x0000000000000000000000000000000000000002';
const tx={from:payer,to:relay,transactionIndex:'0x1',gas:'0x6000',gasPrice:'0x4'};
const receipt={from:payer,to:relay,contractAddress:null,transactionIndex:'0x1',gasUsed:'0x5208',effectiveGasPrice:'0x4'};

test('binds fee evidence to payer, relay and transaction index',()=>{
    assert.deepEqual(verifyReceiptEnvelope(tx,receipt,payer,relay),{gasUsed:21000n,effectiveGasPrice:4n});
    for(const change of [{from:relay},{to:payer},{transactionIndex:'0x2'},{contractAddress:relay}])
        assert.throws(()=>verifyReceiptEnvelope(tx,{...receipt,...change},payer,relay),/IdentityMismatch/);
});

test('rejects impossible receipt gas and prices in both fee modes',()=>{
    assert.throws(()=>verifyReceiptEnvelope(tx,{...receipt,gasUsed:'0x6001'},payer,relay),/GasMismatch/);
    assert.throws(()=>verifyReceiptEnvelope(tx,{...receipt,effectiveGasPrice:'0x3'},payer,relay),/GasMismatch/);
    const dynamic={...tx,maxFeePerGas:'0x3'};
    assert.throws(()=>verifyReceiptEnvelope(dynamic,receipt,payer,relay),/GasMismatch/);
    assert.equal(verifyReceiptEnvelope(dynamic,{...receipt,effectiveGasPrice:'0x3'},payer,relay).effectiveGasPrice,3n);
});
