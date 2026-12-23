import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';

// The launcher stages the sealed module graph. Only a fresh synthetic DB is used.
const {accountJournal}=await import('./product-journal.mjs');
const work=mkdtempSync(join(tmpdir(),'rwa-journal-'));
try{
    const authority=randomBytes(32).toString('hex');
    const journal=accountJournal(join(work,'journal.db'),{initialize:true,sourceEnabled:true,authority});
    const word=value=>'0x'+value.repeat(64),address=value=>'0x'+value.repeat(40);
    const remote={id:'prepared-check',owner:address('a'),chain:31337,genesis:word('1'),account:address('b'),
        nonce:'1',service:'Stocks & RWA',selector:'0x664e9ebf',digest:word('2'),terms:{},
        quotaVerified:true,preparedQuotaVerified:true,preparationId:word('3'),ticketId:word('4'),
        ticketDigest:word('5'),reservationBlockHash:word('6')};
    try{
        journal.activate(true);
        for(const field of ['preparedQuotaVerified','quotaVerified','preparationId','ticketId','ticketDigest','reservationBlockHash']){
            const omitted={...remote};delete omitted[field];
            assert.throws(()=>journal.prepare(omitted),/CROSS_CHAIN_QUOTA_HOLD/);
        }
        journal.prepare(remote);
        journal.claim(remote);
        assert.ok(journal.rows(remote.owner).length===1);
        process.stdout.write(JSON.stringify({scope:'synthetic-sqlite',accepted:1,blocked:6})+'\n');
    }finally{journal.close();}
}finally{rmSync(work,{recursive:true,force:true});}
