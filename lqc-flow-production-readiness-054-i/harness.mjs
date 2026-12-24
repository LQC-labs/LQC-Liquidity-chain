import assert from "node:assert/strict";
import {execFileSync,spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {once} from "node:events";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {ethers} from "../dex/node_modules/ethers/lib.esm/index.js";
import {proofAt} from "../lqc-system-e2e-32-stage118-e-04/proof-nodes.mjs";
import {rowPaths,metaPaths,pack} from "../lqc-flow-production-readiness-054-g/pack.mjs";
import {loadWitness} from "../lqc-flow-production-readiness-054-e/witness.mjs";
import {artifacts,edit} from "./build.mjs";

const directory=new URL("../lqc-flow-production-readiness-054-d/fixture.mjs",import.meta.url);
let bridge=await readFile(directory,"utf8");
bridge=bridge.replace(/from "(\.\.[^"]+)"/g,(_,path)=>"from "+JSON.stringify(new URL(path,directory).href));
bridge=edit(bridge,"runner(binary,store,accounts,expectedRoot)","runner(binary,store,accounts,expectedRoot,options)");
bridge=edit(bridge,'Profile:"JENNER",Accounts:accounts.map(wallet=>wallet.address),Data:expectedRoot??""',
  'Profile:"I"+options.chain,Accounts:accounts.map(wallet=>wallet.address),Data:expectedRoot??"",Raw:JSON.stringify(options)');
bridge=edit(bridge,'votersAnnouncement,attestation,receiptRoot}', 'votersAnnouncement,attestation,receiptRoot,chain=97}');
bridge=edit(bridge,'["0x61",...fields]', '[rlpNumber(chain),...fields]');
bridge=edit(bridge,'const start=Height%200===0','const start=Height===500');
const {runner,makeHeader,officialHeader,members,genesisTime,vote}=await import("data:text/javascript;base64,"+Buffer.from(bridge).toString("base64"));
export {makeHeader,vote,genesisTime};
export const keys=members("054-A genesis validator",3);
export const next=members("054-H finance validator",4);
export const CAP=16_777_216n, price=2_000_000_000n;
const abi=ethers.AbiCoder.defaultAbiCoder();
const str=(item)=>JSON.stringify(item,(_,v)=>typeof v==="bigint"?v.toString():v);
export const save=(path,item)=>writeFile(new URL(path,import.meta.url),JSON.stringify(JSON.parse(str(item)),null,2)+"\n");
export const load=async path=>JSON.parse(await readFile(new URL(path,import.meta.url),"utf8"));
export const oldArtifact=name=>load("../lqc-system-e2e-32-stage118-e-04/out/"+name+".sol/"+name+".json");
const prior=await load("../lqc-flow-production-readiness-054-f/PROOFS.json");
const archived=await load("../lqc-flow-production-readiness-054-a/PARLIA-HEADERS.json");
const template=ethers.decodeRlp(archived.Records[1].Header);
export const header=(root,voters,options)=>{
  const fields=[...template];
  fields[3]=root;
  return makeHeader(ethers.encodeRlp(fields),voters,options);
};

export class Chain {
  vm;
  history=[];
  receipts=[];
  bindings={};
  finalities={};
  constructor(work,id,wallets,result) {
    this.work=work;
    this.id=id;
    this.wallets=wallets;
    this.operator=wallets[0];
    this.result=result;
    this.state=join(work,String(id));
    this.anchor=header(prior.anchor.root,keys,{height:497,parent:ethers.id("054-I checkpoint "+id),chain:id});
  }
  get time() {return BigInt(this.history.at(-1)?genesisTime+this.height*4:1700002016);}
  get height() {return this.history.at(-1)?.Height??497;}
  enrolled(name) {return this.bindings[name];}
  address(name) {return this.enrolled(name).address;}
  runtime(name) {return this.enrolled(name).runtimeHash;}
  contract(name) {
    const {address,artifact}=this.enrolled(name);
    return this.vm.contract(address,artifact);
  }
  read(name,method,...args) {return this.contract(name).read(method,args);}
  command(name,method,args,label=method,actor=this.operator,gas=13_000_000n) {
    const contract=this.contract(name);
    return {name:label,to:contract.address,data:contract.encode(method,args),actor,gas};
  }
  async open(root) {
    const hashes=Object.fromEntries(this.history.map(({Height,Hash})=>[Height,Hash]));
    this.vm=await runner(join(this.work,"bsc-vm"),this.state,this.wallets,root,{chain:this.id,Time:Number(this.time),Hashes:hashes});
  }
  async close() {if(this.vm) await this.vm.close();this.vm=null;}
  async create(name,artifact,args=[],dependencies=[]) {
    const raw=artifact.evm?.bytecode.object??artifact.bytecode.object;
    const deployed=ethers.concat([raw.startsWith("0x")?raw:"0x"+raw,new ethers.Interface(artifact.abi).encodeDeploy(args)]);
    const tx=await this.setup({name:"deploy "+name,to:null,data:deployed,gas:CAP,actor:this.operator});
    return this.bind(name,tx.Address,artifact,dependencies);
  }
  async bind(name,address,artifact,dependencies=[]) {
    const runtime=await this.vm.code(address);
    assert.ok(runtime.length>2,name);
    this.bindings[name]={address,artifact,dependencies,runtimeHash:ethers.keccak256(runtime),runtimeBytes:ethers.dataLength(runtime)};
    return address;
  }
  async setup(op) {
    const tx=await this.vm.broadcast(await this.vm.sign(op.to,op.data,op.actor,op.gas));
    assert.equal(tx.Status,1,op.name);
    this.result.setup.push({chain:this.id,name:op.name,gas:tx.Used,limit:tx.Limit,hash:tx.Hash});
    return tx;
  }
  async send(name,method,args,actor=this.operator,gas=13_000_000n){
    return this.setup(this.command(name,method,args,name+"."+method,actor,gas));
  }
  async reject(name,method,args,actor=this.operator,error){
    const c=this.contract(name);
    await assert.rejects(this.vm.request("call",{Address:c.address,Data:c.encode(method,args),From:actor.address,Gas:Number(CAP)}),
      error?new RegExp((error.startsWith("0x")?error:c.abi.getError(error).selector).slice(2)):/execution reverted/);
  }
  async deployFinality(remote,prefix) {
    const isSource=remote.id===31337;
    const proof=prefix+"Proof", finality=prefix+"Finality";
    await this.create(proof,isSource?artifacts.RemoteSourceProof:artifacts.ValidatorStateProof);
    await this.create(finality,isSource?artifacts.RemoteSourceFinality:artifacts.ProofBoundFinality,
      [remote.anchor.hash,497,prior.anchor.root,ethers.keccak256(prior.anchor.committee),200,this.address(proof),this.runtime(proof)],[proof]);
    for(const key of [...keys,...next]) await this.send(finality,"registerKey",key.registration);
    await this.send(finality,"openState",[remote.id,remote.anchor.raw,pack(metaPaths(prior.anchor.meta))]);
    const id=await this.read(finality,"stateSessions",remote.anchor.hash);
    const seq=await this.read(proof,"generation",id);
    await this.send(proof,"rows",[id,seq,0,3,pack(prior.anchor.rows.flatMap(rowPaths))]);
    await this.send(proof,"complete",[id,seq,prior.anchor.committee]);
    await this.send(finality,"initialize",[remote.anchor.raw,prior.anchor.committee]);
    this.finalities[remote.id]={last:497,proof,finality};
  }
  async initialize() {
    this.witness=await loadWitness(this.vm,next,499,{cabinets:4,working:1,turn:1});
    this.root=this.witness.root;
    await this.stage([[],[],[],[]]);
  }
  async prepareSync(remote,end) {
    const connection=this.finalities[remote.id];
    const {proof,finality}=connection;
    const actions=[];
    assert.ok(end<=remote.height&&end>connection.last);
    for(let height=connection.last+1;height<=end;height++){
      if(height===500){
        const parent=remote.header(499);
        const w=remote.witness;
        const id=await this.read(proof,"sessionId",this.address(finality),499,genesisTime+499*4,parent.hash,w.root);
        actions.push(this.command(finality,"openState",[remote.id,parent.raw,pack(metaPaths(w.meta))],"open optimized parent proof "+remote.id));
        actions.push(this.command(proof,"rows",[id,1,0,w.rows.length,pack(w.rows.flatMap(rowPaths))],"verify elected rows "+remote.id));
        actions.push(this.command(proof,"complete",[id,1,w.committee],"complete validator state "+remote.id));
      }
      const item=remote.header(height);
      actions.push(this.command(finality,"submit",[item.raw,item.point],"verify Parlia "+remote.id+"/"+height));
    }
    return {actions,commit:()=>{connection.last=end;}};
  }
  header(height){return officialHeader(this.history.find(row=>row.Height===height));}
  async stage(groups){
    const batches={};
    const names=new Map();
    const nonces=new Map();
    let height=this.height;
    for(const group of groups){
      batches[++height]=[];
      for(const op of group){
        let nonce=nonces.get(op.actor.address);
        if(nonce===undefined) nonce=await this.vm.nonce(op.actor.address);
        nonces.set(op.actor.address,nonce+1);
        const raw=await op.actor.signTransaction({to:op.to,data:op.data,nonce,chainId:this.id,gasPrice:price,gasLimit:op.gas,type:0});
        const hash=ethers.keccak256(raw);
        names.set(hash,{name:op.name,limit:Number(op.gas),bytes:ethers.dataLength(op.data),chain:this.id});
        batches[height].push(raw);
      }
    }
    await this.close();
    const input=join(this.work,"input-"+this.id+".json"),out=join(this.work,"sealed-"+this.id+".json");
    await writeFile(input,str({Chain:this.id,Until:height,Anchor:this.anchor.raw,SeedRoot:this.root,PascalRoot:prior.pascal.root,
      Prefix:this.history,Batches:batches,Locations:{State:this.state,Proof:out}}),{mode:0o600});
    const child=spawn(join(this.work,"parlia"),["-test.run","^TestLQC054HFinancialBranch$"],{
      stdio:["ignore","inherit","inherit"],env:{...process.env,LQC054H_INPUT:input}});
    assert.equal((await once(child,"close"))[0],0,"official Parlia transaction batch");
    const result=JSON.parse(await readFile(out));
    for(const [i,old] of this.history.entries()) assert.equal(result.Records[i].Hash,old.Hash);
    assert.equal(result.Records.at(-1).Finalized,height-2);
    this.history=result.Records;
    this.root=result.PostRoot;
    const mined=(result.Receipts??[]).map(row=>{
      const op=names.get(row.Hash);
      assert.ok(op&&BigInt(row.GasUsed)<=BigInt(op.limit)&&BigInt(op.limit)<=CAP);
      return {...row,...op};
    });
    assert.equal(mined.length,names.size);
    this.receipts.push(...mined);
    this.result.transactions.push(...mined.map(({name,chain,Height,Hash,GasUsed,limit,bytes})=>({name,chain,height:Height,hash:Hash,gas:GasUsed,limit,bytes})));
    await this.open(this.root);
    return mined;
  }
  inclusion(row,emitter,topic){
    const all=this.receipts.filter(r=>r.Height===row.Height),index=all.findIndex(r=>r.Hash===row.Hash);
    const logIndex=row.Logs.findIndex(log=>log.address.toLowerCase()===emitter.toLowerCase()&&log.topics[0]===ethers.id(topic));
    const current=this.header(row.Height);
    assert.ok(index>=0&&logIndex>=0);
    const values=all.map(receipt=>receipt.Encoded);
    const txs=all.map(receipt=>receipt.Raw);
    const nodes=proofAt(values,index), transactionNodes=proofAt(txs,index);
    const fields=ethers.decodeRlp(current.raw);
    assert.equal(ethers.keccak256(nodes[0]),fields[5]);
    assert.equal(ethers.keccak256(transactionNodes[0]),fields[4]);
    return {height:row.Height,index,logIndex,header:current.raw,receipt:row.Encoded,nodes,receiptNodes:nodes,
      transaction:row.Raw,transactionNodes,unsignedTransaction:ethers.Transaction.from(row.Raw).unsignedSerialized,
      previous:index?values[index-1]:"0x",previousNodes:index?proofAt(values,index-1):[]};
  }
  manifest() {
    return Object.fromEntries(Object.entries(this.bindings).map(([name,{artifact,...info}])=>[name,{...info,abi:artifact.abi}]));
  }
  evidence() {
    const {elected,...witness}=this.witness;
    return {checkpoint:this.anchor,records:this.history,receipts:this.receipts,witness,
      elected:elected.map(({address,compressed})=>({address,publicKey:ethers.hexlify(compressed)}))};
  }
}

const openssl=(...args)=>execFileSync("/usr/bin/openssl",args,{timeout:10000,env:{LC_ALL:"C",OPENSSL_CONF:"/dev/null"}});
export async function keyFiles(work) {
  const baseline=await readFile(new URL("../lqc-flow-production-readiness-045-d/OPENSSL-BASELINE.txt",import.meta.url),"utf8");
  for(const name of ["/usr/bin/openssl","/usr/lib/x86_64-linux-gnu/libcrypto.so.3"])
    assert.equal(createHash("sha256").update(await readFile(name)).digest("hex"),baseline.split("\n").find(row=>row.endsWith(name))?.split(/\s+/)[0]);
  function make(label){
    const path=join(work,label+".key");
    openssl("genpkey","-provider","default","-algorithm","ML-DSA-65","-out",path);
    const der=openssl("pkey","-in",path,"-pubout","-outform","DER");
    assert.equal(der.subarray(0,22).toString("hex"),"308207b2300b0609608648016503040312038207a100");
    assert.equal(der.length,1974);
    return {pk:ethers.hexlify(der.subarray(22)),path};
  }
  async function sign(key,owner,digest){
    const directory=await mkdtemp(join(work,"sign-"));
    try {
      const digestFile=join(directory,"digest");
      await writeFile(digestFile,ethers.getBytes(digest),{mode:0o600,flag:"wx"});
      const pq=ethers.hexlify(openssl("pkeyutl","-sign","-rawin","-inkey",key.path,"-in",digestFile));
      return {pq,parts:[owner.signingKey.sign(digest).serialized,key.pk,pq]};
    } finally {
      await rm(directory,{recursive:true});
    }
  }
  return {make,sign};
}

export const tuple="tuple(uint256,uint256,address,address,address,address,address,uint256,address,uint256,uint256,uint256)";
export const selection="tuple(address,bytes32,uint256,uint256,uint256,uint256)";
export const commitment=(type,value)=>ethers.keccak256(abi.encode([type],[value]));
export const bindPair=(x,y)=>ethers.keccak256(abi.encode(["bytes32","bytes32"],[x,y]));
