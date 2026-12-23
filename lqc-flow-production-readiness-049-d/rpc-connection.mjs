// The host supplies an approved read plan, credential resolver, and transport.
const allowed=new Set(["eth_chainId","eth_getBlockByNumber","eth_getBlockByHash","eth_getCode",
  "eth_call","eth_getProof","eth_getLogs","eth_getTransactionReceipt","eth_getRawTransactionByHash"]);
const same=(left,right)=>JSON.stringify(left)===JSON.stringify(right);

export async function openReadConnection(config,{resolveAuth,transport}) {
  const {sourceId,sourceVersion,chainId,endpoint,credentialRef,approval,sequence}=config;
  if(!sourceId||!sourceVersion||chainId!==97||!approval?.granted||approval.chainId!==chainId||
    approval.sourceId!==sourceId||approval.sourceVersion!==sourceVersion||
    approval.endpoint!==endpoint||approval.credentialRef!==credentialRef||
    approval.retentionConfirmed!==true||approval.zeroAdditionalCharge!==true||
    !Array.isArray(sequence)||sequence.length<1||!same(approval.sequence,sequence)||
    !Number.isSafeInteger(approval.maxCalls)||sequence.length>approval.maxCalls||
    !sequence.every(request=>allowed.has(request.method)&&Array.isArray(request.params))) {
    throw Error("Connection approval incomplete");
  }
  const url=new URL(endpoint);
  const loopback=["localhost","127.0.0.1","[::1]"].includes(url.hostname);
  if((url.protocol!=="https:"&&!(loopback&&url.protocol==="http:"))||url.username||url.password||
    url.search||url.hash||(!loopback&&url.pathname!=="/"))throw Error("Endpoint must be credential-free");
  const ordered=structuredClone(sequence);
  const auth=credentialRef?await resolveAuth(credentialRef):null;
  if(credentialRef&&!auth)throw Error("RPC credentials unavailable");
  let attempts=0,closed=false;
  return {
    source:{id:sourceId,version:sourceVersion},
    usage:()=>({attempts,closed}),
    async request(method,params) {
      if(closed||!same(ordered[attempts],{method,params})){
        closed=true;
        throw Error("RPC scope stopped");
      }
      attempts++;
      try {
        const value=await transport({endpoint,auth,method,params:structuredClone(params),redirect:"error"});
        if(method==="eth_chainId"&&BigInt(value)!==BigInt(chainId))throw Error("Wrong chain");
        if(attempts===ordered.length)closed=true;
        return value;
      } catch {
        closed=true;
        throw Error("RPC request stopped");
      }
    }
  };
}
