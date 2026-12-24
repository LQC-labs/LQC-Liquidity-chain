export function walletError(error) {
    switch(Number(error?.code)) {
        case 4001:return '지갑에서 요청을 취소했습니다.';
        case 4900:return '지갑 연결이 끊겼습니다. 제출 여부를 먼저 확인하세요.';
        case 4901:return 'BSC97 네트워크에 연결하세요.';
        default:return error?.message||'지갑 상태를 확인할 수 없습니다.';
    }
}
export async function readWalletSession(provider) {
    const [chain,accounts]=await Promise.all([
        provider.request({method:'eth_chainId'}),provider.request({method:'eth_accounts'})
    ]);
    const chainId=BigInt(chain);
    if(chainId<=0n || !Array.isArray(accounts)) throw Error('Invalid wallet response');
    return {chainId,account:accounts[0]};
}
export async function readWallet(provider,ethers) {
    if(!provider) throw Error('지갑을 연결하세요.');
    const {chainId,account}=await readWalletSession(provider);
    if(chainId!==97n) throw Error('BSC97 네트워크에 연결하세요.');
    if(!account) throw Error('지갑을 연결하세요.');
    return ethers.getAddress(account);
}
export async function showWallet(output,provider,ethers) {
    try {output.textContent='BSC97 · '+await readWallet(provider,ethers);}
    catch(error){output.textContent=walletError(error);}
}
