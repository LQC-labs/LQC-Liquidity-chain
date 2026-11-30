const zero="0x0000000000000000000000000000000000000000";
const same=(a,b)=>typeof a==="string"&&typeof b==="string"&&a.toLowerCase()===b.toLowerCase();

export async function readSaleRoute({config,projectId,call,assertCode}) {
  const {factory,legacyFactory,legacyFactoryHash,registry}=config;
  const route=async (owner)=>({
    policyFactory:owner,
    saleAddress:await call(owner,"sales(uint256) view returns(address)",[projectId]),
    disabled:await call(owner,"projectDisabled(uint256) view returns(bool)",[projectId]),
    bootstrap:await call(owner,"bootstrapAdapter() view returns(address)")
  });
  const next=await route(factory);
  if (!legacyFactory&&!legacyFactoryHash) return {...next,handoffReady:true,isLegacy:false};
  if (!legacyFactory||!legacyFactoryHash) throw Error("Incomplete legacy Factory configuration");
  await assertCode(legacyFactory,legacyFactoryHash);
  const [bound, hash, legacyRegistry, previous]=await Promise.all([
    call(factory,"legacyFactory() view returns(address)"),call(factory,"legacyRuntimeHash() view returns(bytes32)"),
    call(legacyFactory,"projectRegistry() view returns(address)"),route(legacyFactory)
  ]);
  if (!same(bound,legacyFactory)||!same(hash,legacyFactoryHash)||!same(legacyRegistry,registry)) {
    throw Error("Legacy Factory binding mismatch");
  }
  if (!same(previous.saleAddress,zero)) {
    if (!same(next.saleAddress,zero)) throw Error("Conflicting sale records");
    return {...previous,handoffReady:false,isLegacy:true};
  }
  return {...next,handoffReady:previous.disabled,isLegacy:false};
}
