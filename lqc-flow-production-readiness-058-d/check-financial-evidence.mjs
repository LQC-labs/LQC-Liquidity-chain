import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {ethers} from './ethers.mjs';

// The launcher supplies approved archival JSON on stdin and saves stdout privately.
const inputs=JSON.parse(readFileSync(0,'utf8'));
const json=name=>{assert.ok(Object.hasOwn(inputs,name),'Missing approved input');return inputs[name];};
const d=json('LIVE-DEPLOYMENT.json').contracts,txs=json('PRODUCT-TX-CHECKPOINT.json'),verified=json('VERIFIED-RECEIPTS.json'),credit=json('CREDIT-PROOFS.json');
const iface=n=>new ethers.Interface(d[n].abi),results=[];
function event(receipt,name,eventName){
    const logs=ethers.decodeRlp(receipt)[3],topic=iface(name).getEvent(eventName).topicHash;
    const log=logs.find(l=>l[0].toLowerCase()===d[name].address.toLowerCase()&&l[1][0]===topic);
    assert.ok(log,name+'.'+eventName);
    return iface(name).parseLog({topics:log[1],data:log[2]});
}
for(const tx of txs){
    const v=verified.find(x=>x.id===tx.id),p=v.receiptProof,h=ethers.decodeRlp(p.header);
    assert.equal(ethers.keccak256(p.nodes[0]),h[5]);
    assert.equal(ethers.keccak256(p.transactionNodes[0]),h[4]);
    assert.equal(ethers.keccak256(p.transaction),tx.hash);
    assert.equal(ethers.keccak256(p.header),v.authority.blockHash);
    if(tx.operation==='confirm'){
        const e=event(p.receipt,'financeGate','FinalizedGrant'),source=tx.service==='Creator'?credit.configuration.creatorSource:credit.configuration.managerSource,proof=tx.service==='Creator'?credit.proofs.account:credit.proofs.manager;
        assert.equal(e.args[1],source);assert.equal(e.args[2],ethers.keccak256(proof.header));assert.equal(String(e.args[3]),tx.binding.terms.amount);
        results.push({operation:tx.operation,service:tx.service,hash:tx.hash,grant:e.args[0],source,creditBlock:e.args[2],amount:String(e.args[3])});
    }
    if(tx.operation==='approve'||tx.operation==='revoke'){
        const e=event(p.receipt,'financeGate',tx.operation==='approve'?'FinanceBound':'FinanceRevoked');
        results.push({operation:tx.operation,service:tx.service,hash:tx.hash,grant:e.args[0],approval:e.args[1]});
    }
    if(tx.service!=='Launchpad'&&tx.operation==='claim'){
        const e=event(p.receipt,'creator','Paid'),match=event(p.receipt,'spaces','VaultPaymentMatched'),payout=tx.binding.terms.payout,order=tx.binding.terms.order;
        assert.equal(e.args[0],payout.id);assert.equal(e.args[1].toLowerCase(),payout.recipient.toLowerCase());assert.equal(e.args[2].toLowerCase(),payout.asset.toLowerCase());assert.equal(String(e.args[3]),payout.amount);
        assert.equal(match.args[0],order.source);assert.equal(match.args[1],payout.id);assert.equal(match.args[2].toLowerCase(),payout.recipient.toLowerCase());
        results.push({operation:'paid',service:tx.service,hash:tx.hash,grant:payout.id,source:order.source,recipient:payout.recipient,amount:payout.amount,approval:order.financeApproval});
    }
}
assert.equal(results.filter(x=>x.operation==='paid').length,2);assert.equal(results.filter(x=>x.operation==='confirm').length,2);assert.equal(results.filter(x=>x.operation==='revoke').length,1);
process.stdout.write(JSON.stringify({'PAYOUT-RECEIPT-EVIDENCE.json':{scope:'archived receipt commitments and selected grant, approval, revocation and payout log bindings',results}})+'\n');
