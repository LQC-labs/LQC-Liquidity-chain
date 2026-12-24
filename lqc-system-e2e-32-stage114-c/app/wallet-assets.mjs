import {readWalletSession} from "./wallet-status.mjs";

const balanceAbi=["function balanceOf(address owner) view returns (uint256)"];

export async function readWalletAssets(provider, session, config, ethers) {
  if(session.chainId!==BigInt(config.chainId) || !session.account) throw Error("Wallet scope unavailable");
  const account=ethers.getAddress(session.account);
  const rpc=(method,params)=>provider.request({method,params});
  const block=await rpc("eth_getBlockByNumber",["latest",false]);
  if(!ethers.isHexString(block?.hash,32) || !/^0x[0-9a-f]+$/i.test(block.number)) throw Error("Block unavailable");
  const abi=new ethers.Interface(balanceAbi);
  const balances=await Promise.allSettled(config.tokens.map(async token=>{
    if(token.address==="native"){
      const value=await rpc("eth_getBalance",[account,block.number]);
      if(!/^0x[0-9a-f]+$/i.test(value)) throw Error("Native balance unavailable");
      return ethers.formatUnits(BigInt(value),token.decimals);
    }
    const raw=await rpc("eth_call",[{to:token.address,data:abi.encodeFunctionData("balanceOf",[account])},block.number]);
    const [value]=abi.decodeFunctionResult("balanceOf",raw);
    return ethers.formatUnits(value,token.decimals);
  }));
  const [current,canonical]=await Promise.all([readWalletSession(provider),rpc("eth_getBlockByNumber",[block.number,false])]);
  if(current.chainId!==session.chainId || !current.account || ethers.getAddress(current.account)!==account || canonical?.hash!==block.hash) {
    throw Error("Wallet snapshot changed");
  }
  return balances.map(row=>row.status==="fulfilled"?row.value:null);
}
