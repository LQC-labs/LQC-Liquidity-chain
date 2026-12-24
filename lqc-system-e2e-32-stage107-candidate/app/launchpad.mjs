const factoryAbi = ["function sales(uint256) view returns (address)"];
const saleAbi = [
  "function terms() view returns (address saleToken,address paymentToken,uint128 saleUnits,uint128 paymentUnits,uint128 minimumRaise,uint128 maximumRaise,uint128 walletCap,uint64 opensAt,uint64 closesAt)",
  "function claimStatus(address) view returns (tuple(uint256 contributed,uint256 allocated,uint256 paid,uint256 available,uint256 unvested,uint256 nextClaimAt,uint256 refundable,bool refunded))",
  ...["projectId", "outcome", "vestingStart", "vestingCliff", "vestingDuration", "vestingInterval",
    "paymentBalanceRequired", "saleBalanceRequired"].map((name) => `function ${name}() view returns (uint256)`),
  "function termsHash() view returns (bytes32)",
  "function policy() view returns (address)",
];
const assetAbi = ["function balanceOf(address) view returns (uint256)"];

export async function readLaunchpad({ provider, ethers, config, account, projectId, tag = "finalized" }) {
  if (config?.enabled !== true) throw new Error("검증된 배포 설정이 필요합니다.");
  const user = ethers.getAddress(account);
  const id = BigInt(projectId);
  if (id <= 0n || user === ethers.ZeroAddress) throw new Error("프로젝트 ID와 참여자 주소를 확인하세요.");
  if (BigInt(await provider.send("eth_chainId", [])) !== BigInt(config.chainId)) {
    throw new Error("설정된 체인과 연결된 체인이 다릅니다.");
  }
  const block = await provider.send("eth_getBlockByNumber", [tag, false]);
  if (!block?.hash || !block.number) throw new Error("확정 블록을 확인할 수 없습니다.");
  const blockTag = block.number;
  const pinned = { blockTag };
  const factoryAddress = ethers.getAddress(config.factory);
  const factoryCode = await provider.send("eth_getCode", [factoryAddress, blockTag]);
  if (factoryCode === "0x" || ethers.keccak256(factoryCode) !== config.factoryHash) {
    throw new Error("판매 Factory 코드 해시가 다릅니다.");
  }
  const factory = new ethers.Contract(factoryAddress, factoryAbi, provider);
  const saleAddress = await factory.sales(id, pinned);
  if (saleAddress === ethers.ZeroAddress) throw new Error("확정된 프로젝트 판매가 없습니다.");
  const sale = new ethers.Contract(saleAddress, saleAbi, provider);
  const [linkedId, policy, hash, terms, status, outcome, start, cliff, duration, interval, paymentDue, saleDue] =
    await Promise.all([
      sale.projectId(pinned), sale.policy(pinned), sale.termsHash(pinned), sale.terms(pinned),
      sale.claimStatus(user, pinned), sale.outcome(pinned), sale.vestingStart(pinned), sale.vestingCliff(pinned),
      sale.vestingDuration(pinned), sale.vestingInterval(pinned), sale.paymentBalanceRequired(pinned),
      sale.saleBalanceRequired(pinned),
    ]);
  if (linkedId !== id || policy !== factoryAddress ||
      hash !== config.projects?.[id.toString()]?.termsHash) throw new Error("프로젝트 판매 약정이 승인 설정과 다릅니다.");
  const [paymentBalance, saleBalance] = await Promise.all([
    new ethers.Contract(terms.paymentToken, assetAbi, provider).balanceOf(saleAddress, pinned),
    new ethers.Contract(terms.saleToken, assetAbi, provider).balanceOf(saleAddress, pinned),
  ]);
  if (paymentBalance < paymentDue || saleBalance < saleDue) throw new Error("Escrow 실잔액이 장부보다 적습니다.");
  if (await provider.send("eth_getBlockByNumber", [blockTag, false]).then((current) => current?.hash) !== block.hash) {
    throw new Error("확정 블록 해시가 변경됐습니다.");
  }
  return { block, saleAddress, terms, status, outcome, start, cliff, duration, interval, paymentDue, saleDue, paymentBalance, saleBalance };
}

export function launchpadRows({ block, saleAddress, terms, status, outcome, start, cliff, duration, interval }) {
  const time = (value) => value === 0n ? "—" : `${value} (Unix 초)`;
  const units = (value) => `${value} (최소 토큰 단위)`;
  return [
    ["확정 블록", `${BigInt(block.number)} · ${block.hash}`],
    ["판매 Escrow", saleAddress],
    ["판매 상태", ["정산 대기", "성공 정산", "실패 정산"][Number(outcome)]],
    ["결제 토큰", terms.paymentToken], ["판매 토큰", terms.saleToken],
    ["판매 기간", `${time(terms.opensAt)} → ${time(terms.closesAt)}`],
    ["참여금", units(status.contributed)], ["배분 토큰", units(status.allocated)],
    ["현재 청구 가능", units(status.available)], ["지급 확정", units(status.paid)],
    ["미베스팅 잔액", units(status.unvested)], ["다음 지급 가능 시각", time(status.nextClaimAt)],
    ["환불 가능", units(status.refundable)], ["환불 확정", units(status.refunded ? status.contributed : 0n)],
    ["클레임 정책", duration === 0n ? "즉시 지급" :
      `베스팅 · 시작 ${time(start)} · Cliff ${cliff}초 · 기간 ${duration}초 · 주기 ${interval}초`],
  ];
}
