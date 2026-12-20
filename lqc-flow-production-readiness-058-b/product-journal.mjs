import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';

const origin=new URL('../lqc-flow-production-readiness-057-x/account-journal.mjs',import.meta.url);
let source=readFileSync(origin,'utf8');
function replace(before,after){assert.equal(source.split(before).length,2,before);source=source.replace(before,after);}
replace('initialize=false,authority}', 'initialize=false,authority,sourceEnabled=false}');
replace("state TEXT NOT NULL,tx TEXT,\n            UNIQUE(domain,nonce));", "state TEXT NOT NULL,tx TEXT,evidence TEXT);\n            CREATE UNIQUE INDEX request_domain_nonce ON requests(domain,nonce) WHERE state!='CANCELLED';");
replace("need(binding.chain===97&&binding.quotaVerified===true,'CROSS_CHAIN_QUOTA_HOLD');",
  "need(binding.quotaVerified===true&&(binding.chain===97||(sourceEnabled===true&&binding.chain===31337&&binding.service==='Intent/Solver'&&/^0x[0-9a-f]{64}$/.test(binding.ticketId)&&/^0x[0-9a-f]{64}$/.test(binding.reservationBlockHash))),'CROSS_CHAIN_QUOTA_HOLD');");
replace("INSERT INTO requests VALUES(?,?,?,?,?,?,'PREPARED',NULL)","INSERT INTO requests(id,owner,binding,domain,nonce,generation,state,tx) VALUES(?,?,?,?,?,?,'PREPARED',NULL)");
replace("        writeOnce(binding,tx,write){\n            atomic", "        writeOnce(binding,tx,write){\n            return atomic");
replace("                write();\n            });","                return write();\n            });");
replace("        hold(binding){",`        cancel(binding){
            return atomic(()=>{fence();return run("UPDATE requests SET state='CANCELLED' WHERE id=? AND owner=? AND binding=? AND generation=? AND state='PREPARED' AND tx IS NULL",
                binding.id,binding.owner,digest(binding),generation).changes===1;});
        },
        confirm(binding,tx,evidence){
            return atomic(()=>{fence();
                need(evidence?.scope==='LOCAL_INDEPENDENT_FINALITY'&&evidence.txHash===tx&&
                    /^0x[0-9a-f]{64}$/.test(evidence.blockHash)&&Number.isSafeInteger(evidence.height)&&
                    Number.isSafeInteger(evidence.finalizedHeight)&&evidence.finalizedHeight>=evidence.height,'FINALITY_EVIDENCE_REQUIRED');
                need(run("UPDATE requests SET state='LOCAL_EXECUTION_FINALIZED',evidence=? WHERE id=? AND binding=? AND generation=? AND state='CONFIRMATION_PENDING' AND tx=?",
                    JSON.stringify(evidence),binding.id,digest(binding),generation,tx).changes===1,'REQUEST_RECOVERY_CONFLICT');
            });
        },
        hold(binding){`);
replace("        confirm(binding,tx,evidence){",`        restoreVerified(binding,tx,evidence,old){
            return atomic(()=>{
                const h=get('SELECT generation,active FROM head');
                need(h.generation===generation&&h.active===0,'RECOVERY_APPROVAL_REQUIRED');
                need(old?.id===binding.id&&old.owner===binding.owner&&old.binding===digest(binding)&&old.tx===tx&&
                    ['CONFIRMATION_PENDING','LOCAL_EXECUTION_FINALIZED'].includes(old.state),'RECOVERY_BINDING_MISMATCH');
                need(evidence?.scope==='LOCAL_INDEPENDENT_FINALITY'&&evidence.txHash===tx&&
                    /^0x[0-9a-f]{64}$/.test(evidence.blockHash)&&Number.isSafeInteger(evidence.height)&&
                    evidence.finalizedHeight>=evidence.height,'FINALITY_EVIDENCE_REQUIRED');
                run("INSERT INTO requests(id,owner,binding,domain,nonce,generation,state,tx,evidence) VALUES(?,?,?,?,?,?,'LOCAL_EXECUTION_FINALIZED',?,?)",
                    binding.id,binding.owner,digest(binding),[binding.chain,binding.genesis,binding.account].join(':'),binding.nonce,generation,tx,JSON.stringify(evidence));
            });
        },
        confirm(binding,tx,evidence){`);
replace('SELECT id,state,tx,generation FROM requests','SELECT id,state,tx,generation,evidence FROM requests');
export const {accountJournal}=await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));
