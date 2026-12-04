import { ethers } from "../../dex/node_modules/ethers/lib.esm/index.js";

const abi = new ethers.Interface(["function isValidSignature(bytes32,bytes) view returns (bytes4)"]);

export function walletVerifier(provider, chainId, supportedWallets = {}) {
  return async (address, message, signature, typed = false) => {
    try {
      if (typed && !ethers.isHexString(message, 32)) return false;
      const digest = typed ? message : ethers.hashMessage(message);
      if (!/^0x(?:[a-fA-F0-9]{2}){1,4096}$/.test(signature)) return false;
      if (BigInt(await provider.send("eth_chainId", [])) !== BigInt(chainId)) return false;
      const finalized = await provider.send("eth_getBlockByNumber", ["finalized", false]);
      const latest = await provider.send("eth_getBlockByNumber", ["latest", false]);
      if (!finalized?.hash || !finalized.number || !latest?.hash || !latest.number ||
          BigInt(latest.number) < BigInt(finalized.number)) return false;
      for (const block of finalized.hash === latest.hash ? [finalized] : [finalized, latest]) {
        const pinned = { blockHash: block.hash, requireCanonical: true };
        const code = await provider.send("eth_getCode", [address, pinned]);
        if (code === "0x") {
          if (supportedWallets[address.toLowerCase()] || ethers.recoverAddress(digest, signature).toLowerCase() !== address.toLowerCase()) return false;
        } else {
          if (supportedWallets[address.toLowerCase()] !== ethers.keccak256(code)) return false;
          const data = abi.encodeFunctionData("isValidSignature", [digest, signature]);
          const response = await provider.send("eth_call", [{ to: address, data }, pinned]);
          if (abi.decodeFunctionResult("isValidSignature", response)[0] !== "0x1626ba7e") return false;
        }
        if ((await provider.send("eth_getBlockByNumber", [block.number, false]))?.hash !== block.hash) return false;
      }
      return (await provider.send("eth_getBlockByNumber", ["latest", false]))?.hash === latest.hash;
    } catch { return false; }
  };
}
