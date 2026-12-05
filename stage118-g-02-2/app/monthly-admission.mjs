// SPDX-License-Identifier: MIT
import {DatabaseSync} from 'node:sqlite';
import {Interface,Transaction,getAddress,isHexString,keccak256,toQuantity} from '../../dex/node_modules/ethers/lib.esm/index.js';

const CAP=1_000n*10n**18n;
const SCALE=10n**18n;
const MAX_VALUE=(1n<<128n)-1n;
const eq=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const month=timestamp=>new Date(Number(BigInt(timestamp))*1000).toISOString().slice(0,7);
const usd=(wei,price)=>(wei*price+SCALE-1n)/SCALE;
const require=(value,message)=>{if(!value)throw Error(message);};

/** A single durable ledger is required for all reimbursed operating wallets.
 * The signer must be dedicated to this admission path; the module never broadcasts.
 * attestQuoteSources must authenticate the guard's feeds at the supplied block.
 */
export function openMonthlyAdmission({path,profile,rpc,attestQuoteSources}){
  const {chainId,genesis,relay,proof,nativeQuote,relayAbi,proofAbi,maxGasPrice,maxGas}=profile;
  const quoteInterface=new Interface(['function nativeUsdE18() view returns (uint256,uint256)']);
  const relayInterface=new Interface(relayAbi),proofInterface=new Interface(proofAbi);
  const payers=Object.fromEntries(Object.entries(profile.payers).map(([kind,list])=>[kind,new Set(list.map(getAddress))]));
  const db=new DatabaseSync(path);
  db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS expense (
      operation TEXT PRIMARY KEY, kind TEXT NOT NULL, payer TEXT NOT NULL, nonce TEXT NOT NULL,
      requested_month TEXT NOT NULL, admission_height TEXT NOT NULL, reserved TEXT NOT NULL, price TEXT NOT NULL,
      txhash TEXT UNIQUE, raw TEXT, charged_month TEXT, charged TEXT, outcome TEXT,
      UNIQUE(payer,nonce)
    );
    CREATE TABLE IF NOT EXISTS anchor (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS configuration (id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL);
  `);
  const fingerprint=JSON.stringify({chainId:String(chainId),genesis,relay,proof,nativeQuote,maxGasPrice:String(maxGasPrice),
    maxGas:Object.fromEntries(Object.entries(maxGas).map(([k,v])=>[k,String(v)])),
    payers:Object.fromEntries(Object.entries(payers).map(([k,v])=>[k,[...v].sort()]))});
  db.prepare('INSERT OR IGNORE INTO configuration VALUES (1,?)').run(fingerprint);
  require(db.prepare('SELECT value FROM configuration WHERE id=1').get().value===fingerprint,'Budget profile changed');
  function atomic(work){
    db.exec('BEGIN IMMEDIATE');
    try{const value=work();db.exec('COMMIT');return value;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }
  function totals(period){
    let spent=0n,pending=0n;
    for(const row of db.prepare('SELECT charged_month,charged,reserved FROM expense WHERE charged_month=? OR charged IS NULL').iterate(period)){
      if(row.charged===null)pending+=BigInt(row.reserved);
      else spent+=BigInt(row.charged);
    }
    return {period,spent,pending,available:CAP-spent-pending};
  }
  const block=height=>rpc('eth_getBlockByNumber',[height,false]);
  async function assertChain(){
    const [id,start]=await Promise.all([rpc('eth_chainId',[]),block('0x0')]);
    require(BigInt(id)===BigInt(chainId)&&eq(start?.hash,genesis),'Budget chain mismatch');
  }
  function identify(to,data,payer){
    const onRelay=eq(to,relay.address),onProof=eq(to,proof.address);
    require(onRelay||onProof,'Operating destination not approved');
    const parsed=(onRelay?relayInterface:proofInterface).parseTransaction({data});
    if(onRelay&&parsed?.name==='sponsor'){
      const auth=parsed.args[1],request=parsed.args[3];
      require(eq(request.payer,payer)&&eq(auth.executor,relay.address),'Sponsorship payer or executor mismatch');
      return {kind:'execution',key:`execution:${request.account.toLowerCase()}:${auth.epoch}:${auth.nonce}`,
        signedGas:request.maxGas,signedPrice:request.maxGasPrice};
    }
    if(onProof&&parsed?.name==='settle'){
      return {kind:'proof',key:'proof:'+keccak256(parsed.args[0].transaction)};
    }
    if(onProof&&parsed?.name==='archiveHeader'){
      return {kind:'header',key:'header:'+parsed.args[0]};
    }
    throw Error('Operating action not approved');
  }
  async function reserveAndSign({payer,to,data,nonce,gasLimit,gasPrice,sign}){
    payer=getAddress(payer);to=getAddress(to);
    const action=identify(to,data,payer);
    require(payers[action.kind]?.has(payer),'Dedicated payer is not authorized for this expense');
    nonce=BigInt(nonce);gasLimit=BigInt(gasLimit);gasPrice=BigInt(gasPrice);
    require(nonce>=0n&&nonce<=BigInt(Number.MAX_SAFE_INTEGER)&&gasLimit>0n&&gasLimit<=BigInt(maxGas[action.kind])&&gasPrice>0n&&gasPrice<=BigInt(maxGasPrice),
      'Operating gas envelope exceeds configured limits');
    if(action.kind==='execution')require(gasLimit<=action.signedGas&&gasPrice<=action.signedPrice,'Signed sponsorship maxima exceeded');
    await assertChain();
    const latest=await block('latest');
    require(isHexString(latest?.hash,32),'Current chain view unavailable');
    const target=eq(to,relay.address)?relay:proof;
    const view={blockHash:latest.hash,requireCanonical:true};
    const [currentNonce,code,guardCode,rawQuote,authenticated]=await Promise.all([
      rpc('eth_getTransactionCount',[payer,'pending']),rpc('eth_getCode',[to,view]),
      rpc('eth_getCode',[nativeQuote.address,view]),
      rpc('eth_call',[{to:nativeQuote.address,data:quoteInterface.encodeFunctionData('nativeUsdE18')},view]),
      attestQuoteSources({guard:nativeQuote.address,block:latest}),
    ]);
    require(BigInt(currentNonce)===nonce,'Pending payer nonce changed');
    require(code!=='0x'&&eq(keccak256(code),target.hash),'Operating contract runtime changed');
    require(guardCode!=='0x'&&eq(keccak256(guardCode),nativeQuote.hash),'Native price guard runtime changed');
    const [price,observedAt]=quoteInterface.decodeFunctionResult('nativeUsdE18',rawQuote);
    const time=BigInt(latest.timestamp);
    require(authenticated===true&&price>0n&&price<=MAX_VALUE&&observedAt>0n&&
      observedAt<=time&&time-observedAt<=120n,'Authenticated native USD quote unavailable');
    require(eq((await block(latest.number))?.hash,latest.hash),'Budget anchor changed');
    const period=month(time),upper=usd(gasLimit*gasPrice,price);
    atomic(()=>{
      const prior=db.prepare('SELECT value FROM anchor WHERE id=1').get();
      require(!prior||time>=BigInt(prior.value),'Accounting clock moved backwards');
      require(totals(period).available>=upper,'Monthly operating USD limit exhausted');
      db.prepare('INSERT INTO expense(operation,kind,payer,nonce,requested_month,admission_height,reserved,price) VALUES (?,?,?,?,?,?,?,?)')
        .run(action.key,action.kind,payer,String(nonce),period,String(BigInt(latest.number)),String(upper),String(price));
      db.prepare('INSERT INTO anchor VALUES (1,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value').run(String(time));
    });
    // A signer error is ambiguous. The reserved amount stays locked.
    const signed=Transaction.from(await sign({type:0,chainId,nonce:Number(nonce),to,value:0n,data,gasLimit,gasPrice}));
    require(signed.type===0&&signed.chainId===BigInt(chainId)&&eq(signed.from,payer)&&eq(signed.to,to)&&eq(signed.data,data)&&
      signed.value===0n&&BigInt(signed.nonce)===nonce&&signed.gasLimit===gasLimit&&signed.gasPrice===gasPrice,
      'Signed transaction deviated from its reservation');
    db.prepare('UPDATE expense SET raw=?,txhash=? WHERE operation=? AND txhash IS NULL')
      .run(signed.serialized,signed.hash,action.key);
    return {operation:action.key,raw:signed.serialized,hash:signed.hash,reservedUsdE18:upper};
  }

  async function reconcile(operation){
    const row=db.prepare('SELECT * FROM expense WHERE operation=?').get(operation);
    require(row,'Unknown operating expense');
    if(row.charged!==null)throw Error('Operating expense already reconciled');
    if(!row.txhash)return {status:'PENDING_SIGNATURE',operation};
    await assertChain();
    const [receipt,head,tx]=await Promise.all([rpc('eth_getTransactionReceipt',[row.txhash]),block('finalized'),
      rpc('eth_getTransactionByHash',[row.txhash])]);
    if(!receipt||!tx||!head||BigInt(receipt.blockNumber)>BigInt(head.number))return {status:'PENDING_FINALITY',operation};
    const signed=Transaction.from(row.raw);
    const [mined,stillHead]=await Promise.all([block(receipt.blockNumber),block(head.number)]);
    require(eq(tx.hash,signed.hash)&&eq(receipt.transactionHash,signed.hash)&&eq(tx.from,row.payer)&&
      eq(receipt.from,row.payer)&&eq(receipt.to,signed.to)&&eq(tx.to,signed.to)&&eq(tx.input,signed.data)&&
      BigInt(tx.nonce)===BigInt(row.nonce)&&BigInt(tx.value)===0n&&eq(tx.blockHash,receipt.blockHash)&&
      BigInt(tx.blockNumber)===BigInt(receipt.blockNumber)&&BigInt(tx.transactionIndex)===BigInt(receipt.transactionIndex)&&
      eq(mined?.hash,receipt.blockHash)&&eq(stillHead?.hash,head.hash)&&
      eq(mined.transactions?.[Number(BigInt(receipt.transactionIndex))],signed.hash)&&
      ['0x0','0x1'].includes(receipt.status),'Operating receipt evidence mismatch');
    const gas=BigInt(receipt.gasUsed),price=BigInt(receipt.effectiveGasPrice);
    require(gas>0n&&gas<=signed.gasLimit&&price===signed.gasPrice,'Actual gas exceeds or differs from signed limits');
    const charged=usd(gas*price,BigInt(row.price)),period=month(mined.timestamp);
    require(charged<=BigInt(row.reserved)&&period>=row.requested_month&&BigInt(mined.number)>BigInt(row.admission_height),
      'Expense exceeded reserved USD or preceded admission');
    atomic(()=>{
      // Admission included this reservation in full. Other pending expenses plus this month's
      // charges must still fit. Reconciliation cannot spend a second on-chain transaction.
      require(totals(period).available>=0n,'Monthly operating USD limit exceeded');
      const result=db.prepare('UPDATE expense SET charged_month=?,charged=?,outcome=? WHERE operation=? AND charged IS NULL')
        .run(period,String(charged),receipt.status,operation);
      require(result.changes===1,'Operating expense already reconciled');
    });
    return {status:receipt.status==='0x1'?'CONFIRMED':'REVERTED',operation,kind:row.kind,
      hash:row.txhash,chargedUsdE18:charged,period};
  }
  return {reserveAndSign,reconcile,totals,close:()=>db.close()};
}
