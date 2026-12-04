export function walletSession({ provider, api, clear }) {
  let version = 0;
  let pending = Promise.resolve();
  let selected;
  function reset() {
    version++;
    selected = undefined;
    clear();
    // Queue invalidation after any in-flight login so its cookie cannot survive a wallet change.
    pending = pending.catch(() => {}).then(() => api("logout", {}));
    return pending;
  }
  for (const event of ["accountsChanged", "chainChanged", "disconnect"]) {
    provider.on?.(event, () => { reset().catch(() => {}); });
  }
  async function connect() {
    await reset();
    const [account] = await provider.request({ method: "eth_requestAccounts" });
    await pending;
    const epoch = version;
    if (!account) throw Error("지갑을 다시 연결하세요.");
    const { message, nonce, chainId } = await api("challenge", { account });
    if (BigInt(await provider.request({ method: "eth_chainId" })) !== BigInt(chainId)) throw Error("지갑 체인이 다릅니다.");
    const hex = "0x" + Array.from(new TextEncoder().encode(message), (b) => b.toString(16).padStart(2, "0")).join("");
    const signature = await provider.request({ method: "personal_sign", params: [hex, account] });
    const [active] = await provider.request({ method: "eth_accounts" });
    if (epoch !== version || active?.toLowerCase() !== account.toLowerCase() ||
        BigInt(await provider.request({ method: "eth_chainId" })) !== BigInt(chainId)) {
      throw Error("지갑을 다시 연결하세요.");
    }
    if (epoch !== version) throw Error("지갑을 다시 연결하세요.");
    pending = api("login", { account, nonce, signature });
    await pending;
    if (epoch !== version) throw Error("지갑을 다시 연결하세요.");
    selected = account;
    return account;
  }
  async function signOperation({ chainId, message }) {
    const epoch = version;
    const sessionAccount = selected;
    const current = async () => {
      const [active] = await provider.request({ method: "eth_accounts" });
      return active?.toLowerCase() === sessionAccount?.toLowerCase() &&
        BigInt(await provider.request({ method: "eth_chainId" })) === BigInt(chainId) && epoch === version;
    };
    if (!sessionAccount || !(await current())) throw Error("지갑을 다시 연결하세요.");
    const hex = "0x" + Array.from(new TextEncoder().encode(message), (b) => b.toString(16).padStart(2, "0")).join("");
    const signature = await provider.request({ method: "personal_sign", params: [hex, sessionAccount] });
    if (!(await current())) throw Error("지갑을 다시 연결하세요.");
    return signature;
  }
  return { connect, reset, signOperation, current: () => selected, generation: () => version };
}
