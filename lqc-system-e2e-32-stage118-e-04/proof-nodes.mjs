import assert from 'node:assert/strict';
import {encodeRlp,keccak256,toBeHex,dataLength,concat} from '../dex/node_modules/ethers/lib.esm/index.js';

const quantity=n=>BigInt(n)===0n?'0x':toBeHex(BigInt(n));
const common=['parentHash','sha3Uncles','miner','stateRoot','transactionsRoot','receiptsRoot','logsBloom',
  'difficulty','number','gasLimit','gasUsed','timestamp','extraData','mixHash','nonce'];
const extensions=['baseFeePerGas','withdrawalsRoot','blobGasUsed','excessBlobGas','parentBeaconBlockRoot','requestsHash'];
const integers=new Set(['difficulty','number','gasLimit','gasUsed','timestamp','baseFeePerGas','blobGasUsed','excessBlobGas']);
export function encodeHeader(block) {
  const fields=[...common,...extensions.filter(k=>block[k]!=null)];
  const encoded=encodeRlp(fields.map(k=>integers.has(k)?quantity(block[k]):block[k]));
  assert.equal(keccak256(encoded),block.hash,'Unsupported or inconsistent block header');
  return encoded;
}
export function encodeReceipt(r) {
  const raw=encodeRlp([quantity(r.status),quantity(r.cumulativeGasUsed),r.logsBloom,
    r.logs.map(l=>[l.address,l.topics,l.data])]);
  return !r.type||BigInt(r.type)===0n?raw:concat([toBeHex(BigInt(r.type),1),raw]);
}
const compact=(path,leaf)=>{
  const flag=leaf?2:0;
  return '0x'+(path.length%2?(flag+1).toString(16):flag.toString(16)+'0')+path;
};
const ref=node=>dataLength(encodeRlp(node))<32?node:keccak256(encodeRlp(node));
function trie(entries,depth,proof) {
  if(entries.length===1){
    const [key,value,target]=entries[0];
    const node=[compact(key.slice(depth),true),value];
    if(target)proof.unshift(encodeRlp(node));
    return node;
  }
  let prefix=depth;
  const first=entries[0][0];
  while(prefix<first.length&&entries.every(([key])=>key[prefix]===first[prefix]))prefix++;
  let node;
  if(prefix>depth)node=[compact(first.slice(depth,prefix),false),ref(trie(entries,prefix,proof))];
  else {
    node=Array(17).fill('0x');
    for(let i=0;i<16;i++){
      const group=entries.filter(([key])=>key[depth]===i.toString(16));
      if(group.length)node[i]=ref(trie(group,depth+1,proof));
    }
    const at=entries.find(([key])=>key.length===depth);
    if(at)node[16]=at[1];
  }
  if(entries.some(([, ,target])=>target))proof.unshift(encodeRlp(node));
  return node;
}
export function proofAt(values, index) {
  const nodes=[];
  const entries=values.map((value,i)=>[encodeRlp(quantity(i)).slice(2),value,i===index]);
  trie(entries,0,nodes);
  assert.ok(nodes.length);
  return nodes;
}
