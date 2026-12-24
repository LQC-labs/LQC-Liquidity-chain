import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {ethers} from "../dex/node_modules/ethers/lib.esm/index.js";
import {load} from "../lqc-flow-production-readiness-053-r/build.mjs";
import {deployProtectedProfile,deployVerifierBinding} from "../lqc-flow-production-readiness-053-r/release.mjs";
import {seed} from "../lqc-flow-production-readiness-051-c/fixture.mjs";
import {seedFinancial} from "../lqc-flow-production-readiness-051-i/fixture.mjs";
import {bindGasless,withPersistentChain} from "./bindings.mjs";
import {exerciseGasless} from "./services.mjs";

const openssl=(...args)=>execFileSync("/usr/bin/openssl",args,{
  env:{LC_ALL:"C",OPENSSL_CONF:"/dev/null"},stdio:"pipe",timeout:10000
});
const work=await mkdtemp(join(tmpdir(),"lqc-053s-gasless-"));
const baseline=await readFile(new URL("../lqc-flow-production-readiness-045-d/OPENSSL-BASELINE.txt",import.meta.url),"utf8");
for(const path of ["/usr/bin/openssl","/usr/lib/x86_64-linux-gnu/libcrypto.so.3"])
  assert.equal(createHash("sha256").update(await readFile(path)).digest("hex"),
    baseline.split("\n").find(row=>row.endsWith(path))?.split(/\s+/)[0]);
const path=join(work,"test-key");
openssl("genpkey","-provider","default","-algorithm","ML-DSA-65","-out",path);
const der=openssl("pkey","-in",path,"-pubout","-outform","DER");
assert.equal(der.length,1974);
assert.equal(der.subarray(0,22).toString("hex"),"308207b2300b0609608648016503040312038207a100");
const key={pk:ethers.hexlify(der.subarray(22)),path};
const digestPath=join(work,"digest");
const sign=async(key,digest)=>{
  await writeFile(digestPath,ethers.getBytes(digest),{mode:0o600});
  return ethers.hexlify(openssl("pkeyutl","-sign","-rawin","-inkey",key.path,"-in",digestPath));
};

const evidence={scope:"Focused local 053-S Gasless correction",contracts:[],tradeMeasurements:[],keyRegistration:[],
  productionReadiness:"HOLD"};
const entry=receipt=>({hash:receipt.hash,blockHash:receipt.blockHash,gas:String(receipt.gasUsed)});
async function mine(sent){
  const receipt=await (await sent).wait();
  assert.equal(receipt.status,1);
  return receipt;
}
try{
  await withPersistentChain(97n,join(work,"destination"),destination=>
    withPersistentChain(31337n,join(work,"source"),async source=>{
      const {provider,rpc}=destination;
      const signer=await provider.getSigner(0);
      const gaslessOwner=ethers.Wallet.createRandom();
      const existingUser=await provider.getSigner(1);
      const fixture=await seed(destination,source,existingUser.address.toLowerCase());
      const financial=await seedFinancial(destination,fixture);
      const artifact=await load("../lqc-system-e2e-32-stage118-e-04/out/MockERC20.sol/MockERC20.json");
      const base=new ethers.Contract(financial.spot.tokenIn,artifact.abi,signer);
      const debt=new ethers.Contract(financial.spot.tokenOut,artifact.abi,signer);
      const binding=await deployVerifierBinding(signer);
      const chainTime=async()=>BigInt((await rpc("eth_getBlockByNumber",["latest",false])).timestamp);
      const note=async(name,chain,contract,depends=[])=>{
        const runtime=await chain.provider.getCode(contract.target);
        evidence.contracts.push({name,address:contract.target,depends,runtimeBytes:ethers.dataLength(runtime),
          runtimeHash:ethers.keccak256(runtime),chainId:97});
      };
      await note("ML-DSA-65 cached",destination,binding.cache);
      await note("Independent SKALE verifier",destination,binding.independent);
      await note("Dual verification policy",destination,binding.policy,[binding.cache.target,binding.independent.target]);
      const deployProfile=(profile,tail,overrides)=>deployProtectedProfile({signer,profile,binding,owner:gaslessOwner.address,
        token:base.target,key:key.pk,tail,...overrides});
      const roles=await bindGasless({destination,fixture,financial,base,debt,binding,deployProfile,note,gaslessOwner});
      for(let row=0;row<6;row++){
        const receipt=await mine(binding.cache.registerRow(key.pk,row,{gasLimit:10_000_000}));
        const deployed=await binding.cache.rowInfo(ethers.keccak256(key.pk),row);
        assert.equal(ethers.keccak256(await provider.getCode(deployed.data)),deployed.runtimeHash);
        evidence.keyRegistration.push({row,...entry(receipt)});
      }
      evidence.genesis=(await provider.getBlock(0)).hash;
      await exerciseGasless({destination,roles,base,gaslessOwner,key,binding,sign,chainTime,evidence,mine,entry});
      assert.equal(evidence.tradeMeasurements.length,1);
    }));
  await writeFile(new URL("./GASLESS-RESULT.json",import.meta.url),JSON.stringify(evidence,null,2)+"\n");
  console.log("PASS Gasless protected sponsored execution and FINALITY_HOLD");
}catch(error){
  const lines=String(error.stack).split("\n").slice(0,9).map(line=>line.slice(0,250));
  console.error(error.revert?.name??(typeof error.data==="string"?error.data.slice(0,10):""),lines.join("\n"));
  process.exitCode=1;
}finally{await rm(work,{recursive:true,force:true});}
