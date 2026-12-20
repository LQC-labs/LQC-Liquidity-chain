import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

// Extend the retained 057-X single-writer journal in the same SQLite
// transaction boundary. The original file is a sealed reuse input.
const origin=new URL('../../lqc-flow-production-readiness-057-x/account-journal.mjs',import.meta.url);
let src=readFileSync(origin,'utf8');
function edit(a,b){assert.equal(src.split(a).length,2,a);src=src.replace(a,b);}
edit('export function accountJournal(path,{initialize=false,authority}){','export function accountJournal(path,{initialize=false,authority,verifyEvidence}){\n    need(typeof verifyEvidence==="function","EVIDENCE_INTERFACE_REQUIRED");');
edit('UNIQUE(domain,nonce));','UNIQUE(domain,nonce));\n'+
    `CREATE TABLE rwa_order(id TEXT PRIMARY KEY, binding TEXT NOT NULL, owner TEXT NOT NULL, providerOrder TEXT NOT NULL UNIQUE,
        terms TEXT NOT NULL, amount TEXT NOT NULL, maxDebit TEXT NOT NULL, filled TEXT NOT NULL, reserved TEXT NOT NULL,
        debited TEXT NOT NULL, credited TEXT NOT NULL, released TEXT NOT NULL, state TEXT NOT NULL);
    CREATE TABLE rwa_fill(id TEXT PRIMARY KEY, orderId TEXT NOT NULL REFERENCES rwa_order(id), detail TEXT NOT NULL,
        quantity TEXT NOT NULL, debit TEXT NOT NULL, credit TEXT NOT NULL, providerEvidence TEXT, tx TEXT UNIQUE,
        chainEvidence TEXT, settled INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE rwa_fee(id TEXT PRIMARY KEY, orderId TEXT NOT NULL REFERENCES rwa_order(id), binding TEXT NOT NULL,
        maximum TEXT NOT NULL, actual TEXT, released TEXT, tx TEXT UNIQUE, proof TEXT, state TEXT NOT NULL);`);
edit("        return previous+1;","        run(\"UPDATE rwa_order SET state='PROVIDER_UNKNOWN_HOLD' WHERE state='PROVIDER_SENDING'\");\n        return previous+1;");
edit("need(binding.chain===97&&binding.quotaVerified===true,'CROSS_CHAIN_QUOTA_HOLD');",
    "need((binding.chain===97||binding.chain===31337)&&binding.quotaVerified===true,'CROSS_CHAIN_QUOTA_HOLD');");
edit('    return {\n        generation,',`    const recoveryFence=()=>need(get('SELECT generation FROM head').generation===generation,'STALE_RECOVERY_FENCE');
    const parse=v=>JSON.parse(v);
    const atoms=(v,allowZero=false)=>{
        need(typeof v==='string'&&/^(0|[1-9][0-9]*)$/.test(v)&&v.length<=78,'INVALID_ATOMS');
        const n=BigInt(v);need(allowZero?n>=0n:n>0n,'INVALID_ATOMS');return n;
    };
    const order=id=>get('SELECT * FROM rwa_order WHERE id=?',id);
    const fill=id=>get('SELECT * FROM rwa_fill WHERE id=?',id);
    const fee=id=>get('SELECT * FROM rwa_fee WHERE id=?',id);
    const nonempty=v=>typeof v==='string'&&v.length>0&&v.length<=256;
    const evidence=(kind,e,expected)=>{
        need(e&&verifyEvidence(kind,e,expected)===true,'EVIDENCE_HOLD');
        return digest(e);
    };
    function conservation(o){
        need(BigInt(o.reserved)+BigInt(o.debited)+BigInt(o.released)===BigInt(o.maxDebit)&&
            BigInt(o.filled)<=BigInt(o.amount),'LEDGER_INCONSISTENT');
    }
    return {
        generation,
        admitOrder(terms){
            atomic(()=>{
                fence();
                need(['id','owner','providerOrder','providerId','productId','asset','payment','quoteDigest','lineage'].every(k=>nonempty(terms[k]))&&
                    [97,31337].includes(terms.chain)&&terms.side==='BUY'||false,'INVALID_ORDER');
                need(Number.isSafeInteger(terms.policyVersion)&&Number.isSafeInteger(terms.corporateVersion)&&
                    Number.isSafeInteger(terms.now)&&Number.isSafeInteger(terms.deadline)&&terms.deadline>terms.now&&terms.deadline-terms.now<=120&&
                    terms.eligibilityVerified===true&&terms.marketOpen===true,'POLICY_HOLD');
                atoms(terms.quantity);atoms(terms.maxDebit);atoms(terms.minCredit);
                run("INSERT INTO rwa_order VALUES(?,?,?,?,?,?,?,'0',?,'0','0','0','ADMITTED')",terms.id,digest(terms),terms.owner,
                    terms.providerOrder,JSON.stringify(terms),terms.quantity,terms.maxDebit,terms.maxDebit);
            });
        },
        beginProvider(id,write){
            atomic(()=>{fence();need(run("UPDATE rwa_order SET state='PROVIDER_SENDING' WHERE id=? AND state='ADMITTED'",id).changes===1,'PROVIDER_REPLAY_HOLD');});
            // The in-flight state is committed before calling the transport.
            // A crash or missing response preserves the original reservation.
            atomic(()=>{fence();need(order(id)?.state==='PROVIDER_SENDING','PROVIDER_REPLAY_HOLD');write();});
        },
        resolveProvider(id,receipt){
            atomic(()=>{
                recoveryFence();const o=order(id);need(o&&['PROVIDER_SENDING','PROVIDER_UNKNOWN_HOLD'].includes(o.state),'PROVIDER_REPLAY_HOLD');
                const t=parse(o.terms);evidence('PROVIDER_ACK',receipt,{id,providerOrder:o.providerOrder,providerId:t.providerId,productId:t.productId});
                run("UPDATE rwa_order SET state='ACKNOWLEDGED' WHERE id=?",id);
            });
        },
        observeFill(id,detail,providerEvidence=null){
            atomic(()=>{
                fence();const o=order(id);need(o&&o.state==='ACKNOWLEDGED'&&nonempty(detail.id)&&detail.quoteDigest===parse(o.terms).quoteDigest,'ORDER_HOLD');
                const q=atoms(detail.quantity),d=atoms(detail.debit),c=atoms(detail.credit),t=parse(o.terms);
                const existing=fill(detail.id);
                if(existing){
                    need(existing.orderId===id&&existing.detail===JSON.stringify(detail)&&!existing.providerEvidence&&providerEvidence,'FILL_REPLAY_HOLD');
                    const p=evidence('PROVIDER_FILL',providerEvidence,{...detail,orderId:id,providerOrder:o.providerOrder,providerId:t.providerId,productId:t.productId});
                    run('UPDATE rwa_fill SET providerEvidence=? WHERE id=?',p,detail.id);return;
                }
                const pending=all("SELECT quantity,debit FROM rwa_fill WHERE orderId=? AND settled=0",id);
                need(q+pending.reduce((n,x)=>n+BigInt(x.quantity),0n)+BigInt(o.filled)<=BigInt(o.amount)&&
                    d+pending.reduce((n,x)=>n+BigInt(x.debit),0n)<=BigInt(o.reserved)&&
                    c*BigInt(t.quantity)>=BigInt(t.minCredit)*q,'FILL_LIMIT_HOLD');
                const p=providerEvidence?evidence('PROVIDER_FILL',providerEvidence,{...detail,orderId:id,providerOrder:o.providerOrder,providerId:t.providerId,productId:t.productId}):null;
                run("INSERT INTO rwa_fill(id,orderId,detail,quantity,debit,credit,providerEvidence) VALUES(?,?,?,?,?,?,?)",detail.id,id,JSON.stringify(detail),detail.quantity,detail.debit,detail.credit,p);
            });
        },
        attachExecution(id,tx,receipt){
            atomic(()=>{
                recoveryFence();const f=fill(id);need(f&&f.tx===null&&/^0x[0-9a-f]{64}$/.test(tx),'EXECUTION_REPLAY_HOLD');
                const t=parse(order(f.orderId).terms);
                const p=evidence('CHAIN_EXECUTION',receipt,{tx,chain:t.chain,lineage:t.lineage,orderId:f.orderId,fillId:id,quoteDigest:t.quoteDigest,
                    quantity:f.quantity,debit:f.debit,credit:f.credit});
                run('UPDATE rwa_fill SET tx=?,chainEvidence=? WHERE id=?',tx,p,id);
            });
        },
        settleFill(id,finality){
            atomic(()=>{
                recoveryFence();const f=fill(id),o=f&&order(f.orderId);need(o&&f.providerEvidence&&f.chainEvidence&&!f.settled&&o.state==='ACKNOWLEDGED','FINANCIAL_HOLD');
                const t=parse(o.terms);
                evidence('FINALITY',finality,{tx:f.tx,chain:t.chain,lineage:t.lineage,orderId:o.id,fillId:id,quoteDigest:t.quoteDigest,
                    quantity:f.quantity,debit:f.debit,credit:f.credit});
                run('UPDATE rwa_fill SET settled=1 WHERE id=?',id);
                run('UPDATE rwa_order SET filled=?,reserved=?,debited=?,credited=? WHERE id=?',
                    String(BigInt(o.filled)+BigInt(f.quantity)),String(BigInt(o.reserved)-BigInt(f.debit)),
                    String(BigInt(o.debited)+BigInt(f.debit)),String(BigInt(o.credited)+BigInt(f.credit)),o.id);
                conservation(order(o.id));
            });
        },
        cancelOrder(id,providerCancel,chainCancel){
            atomic(()=>{
                recoveryFence();const o=order(id);need(o&&o.state==='ACKNOWLEDGED'&&!get('SELECT 1 FROM rwa_fill WHERE orderId=? AND settled=0',id),'CANCEL_HOLD');
                const t=parse(o.terms),scope={orderId:id,providerOrder:o.providerOrder,filled:o.filled};
                evidence('PROVIDER_CANCEL',providerCancel,scope);
                evidence('CHAIN_CANCEL',chainCancel,{...scope,chain:t.chain,lineage:t.lineage,quoteDigest:t.quoteDigest});
                run("UPDATE rwa_order SET released=?,reserved='0',state='CANCELLED' WHERE id=?",o.reserved,id);
                conservation(order(id));
            });
        },
        reserveFee(id,orderId,binding,maximum){
            atomic(()=>{fence();const o=order(orderId),t=o&&parse(o.terms);need(t&&binding.chain===t.chain&&binding.lineage===t.lineage&&nonempty(id),'FEE_SCOPE_HOLD');atoms(maximum);
                run("INSERT INTO rwa_fee(id,orderId,binding,maximum,state) VALUES(?,?,?,?,'RESERVED')",id,orderId,JSON.stringify(binding),maximum);});
        },
        recordFeeTransaction(id,tx){
            atomic(()=>{fence();need(/^0x[0-9a-f]{64}$/.test(tx)&&run("UPDATE rwa_fee SET tx=?,state='CONFIRMATION_PENDING' WHERE id=? AND state='RESERVED' AND tx IS NULL",tx,id).changes===1,'FEE_REPLAY_HOLD');});
        },
        settleFee(id,proof){
            atomic(()=>{
                recoveryFence();const f=fee(id);need(f&&f.state==='CONFIRMATION_PENDING'&&atoms(proof.actual,true)<=BigInt(f.maximum),'FEE_HOLD');
                const b=parse(f.binding),p=evidence('FEE_FINALITY',proof,{...b,id,tx:f.tx,maximum:f.maximum,actual:proof.actual});
                run("UPDATE rwa_fee SET actual=?,released=?,proof=?,state='SETTLED' WHERE id=?",proof.actual,String(BigInt(f.maximum)-BigInt(proof.actual)),p,id);
            });
        },
        recoverRequest(binding,transaction,receipt){
            atomic(()=>{
                recoveryFence();const r=get("SELECT * FROM requests WHERE id=?",binding.id);
                need(r&&r.state==='RECOVERY_HOLD'&&r.binding===digest(binding)&&r.tx===transaction&&transaction!==null,'RECOVERY_BINDING_HOLD');
                evidence('RECOVERED_TX',receipt,{binding,transaction});
                run("UPDATE requests SET state='RECONCILED' WHERE id=?",binding.id);
            });
        },
        financialRows(){return {orders:all('SELECT * FROM rwa_order ORDER BY id'),fills:all('SELECT * FROM rwa_fill ORDER BY id'),fees:all('SELECT * FROM rwa_fee ORDER BY id')};},`);
// Keep BUY and SELL distinct while retaining the exact validation above.
edit("&&terms.side==='BUY'||false","&&['BUY','SELL'].includes(terms.side)");
const mod=await import('data:text/javascript;base64,'+Buffer.from(src).toString('base64'));
export const openRwaJournal=mod.accountJournal;
