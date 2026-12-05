(function(){
  'use strict';
  const cfg=window.LQC_FLOW_CONFIG,{ethers,LQCRouterSDK:sdk,LQCI18N:i18n}=window,$=id=>document.getElementById(id),t=(key,values)=>i18n.t(key,values);
  const routerAbi=['function getAmountsOut(uint256,address[]) view returns (uint256[])','function swapExactTokensForTokens(uint256,uint256,address[],address,uint256) returns (uint256[])','function swapExactBNBForTokens(uint256,address[],address,uint256) payable returns (uint256[])','function swapExactTokensForBNB(uint256,uint256,address[],address,uint256) returns (uint256[])'];
  const quoteRouterAbi=['function quoteBest(address,address,uint256,bytes[]) view returns ((bytes32 dexId,address adapter,uint256 amountOut,uint32 priority))'];
  const executionRouterAbi=['function swapExactInput(bytes32,address,address,uint256,uint256,address,uint256,bytes) returns (uint256)'];
  const nativeRouterAbi=['function swapExactNativeForToken(bytes32,address,uint256,address,uint256,bytes) payable returns (uint256)','function swapExactTokenForNative(bytes32,address,uint256,uint256,address,uint256,bytes) returns (uint256)'];
  const splitOptimizerAbi=['function quoteOptimalSplitCapped(address,address,uint256,bytes[],uint256[],uint256,uint256) view returns ((bytes32[] dexIds,address[] adapters,uint256[] amountsIn,uint256[] amountsOut,uint256 totalAmountOut,uint256 totalNetAmountOut))'];
  const autoRouterAbi=['function swapOptimizedExactInput(address,address,uint256,address,uint256,bytes[],uint256[],uint256,uint256) returns (uint256)'];
  const gasCostOracleAbi=['function quoteRouteCosts(address,uint256[],uint256) view returns (uint256[])'];
  const tokenAbi=['function balanceOf(address) view returns (uint256)','function allowance(address,address) view returns (uint256)','function approve(address,uint256) returns (bool)'];
  const adapterAbi=['function quoteExactInput(address,address,uint256,bytes) view returns (uint256)'];
  const ui={connect:$('connectButton'),language:$('languageSelect'),settings:$('settingsButton'),settingsPanel:$('settingsPanel'),amountIn:$('amountIn'),amountOut:$('amountOut'),minimum:$('minimumReceived'),gas:$('estimatedGas'),impact:$('priceImpact'),split:$('splitRatio'),route:$('routeLabel'),selectedDex:$('selectedDex'),selectedPath:$('selectedPath'),routeStrategy:$('routeStrategy'),alternativeRoute:$('alternativeRoute'),preflightState:$('preflightState'),proofStatus:$('proofStatus'),proofId:$('proofId'),balanceIn:$('balanceIn'),balanceOut:$('balanceOut'),walletDialog:$('walletDialog'),walletList:$('walletList'),positionBalance:$('positionBalance'),tokenInButton:$('tokenInButton'),tokenOutButton:$('tokenOutButton'),flip:$('flipButton'),max:$('maxButton'),buy:$('buyAction'),sell:$('sellAction'),quick:$('quickTrade'),order:$('orderPanel'),close:$('closeOrder'),title:$('orderTitle'),execute:$('executeButton'),recovery:$('recoveryButton'),status:$('statusBox'),statusText:$('statusText'),dialog:$('tokenDialog'),tokenList:$('tokenList'),tokenSearch:$('tokenSearch'),slippage:$('slippageInput')};
  const walletMemoryKey='lqc-flow-wallet-connected';
  let walletProvider,walletRpcProvider,provider,signer,account,router,quoteRouter,executionRouter,nativeRouter,splitOptimizer,autoRouter,gasCostOracle,wallets=[],boundWallets=new WeakSet(),side='in',timer,quoteVersion=0,quoteSnapshot=null,displayedProof=null,pendingExecutionIntent=null,mode='buy',tokenIn=cfg.tokens[0],tokenOut=cfg.tokens[2],deploymentReady=false,swapInFlight=false,pendingGuardActive=false;
  let quoteExpiryTimer;
  const minimalMode=cfg.deploymentMode==='minimal-testnet-smoke';
  const quoteMaxAgeMs=minimalMode?Number(cfg.quoteMaxAgeMs||300000):30000;
  const configured=minimalMode?ethers.isAddress(cfg.routerAddress)&&ethers.isAddress(cfg.tokens.find(t=>t.symbol==='WBNB')?.address)&&ethers.isAddress(cfg.tokens.find(t=>t.symbol==='LQC')?.address):ethers.isAddress(cfg.routerAddress)&&ethers.isAddress(cfg.quoteRouterAddress)&&ethers.isAddress(cfg.executionRouterAddress)&&ethers.isAddress(cfg.nativeRouterAddress)&&ethers.isAddress(cfg.splitOptimizerAddress)&&ethers.isAddress(cfg.autoRouterAddress)&&ethers.isAddress(cfg.gasCostOracleAddress)&&cfg.tokens.filter(t=>t.address!=='native').every(t=>ethers.isAddress(t.address))&&cfg.dexes.length>0&&cfg.dexes.every(d=>ethers.isAddress(d.adapter));
  const address=t=>t.address==='native'?(cfg.tokens.find(x=>x.symbol==='WBNB')?.address||''):t.address;
  const displaySymbol=token=>token.displaySymbol||token.symbol;
  const status=(m,type='',hash='')=>{ui.status.className=`status ${type}`.trim();const urgent=type==='error';ui.status.setAttribute('role',urgent?'alert':'status');ui.status.setAttribute('aria-live',urgent?'assertive':'polite');ui.statusText.textContent=m;if(hash){const link=document.createElement('a');link.className='tx-link';link.href=`${cfg.blockExplorerUrls[0]}/tx/${hash}`;link.target='_blank';link.rel='noopener noreferrer';link.textContent=t('viewTransaction');link.title=hash;ui.statusText.append(' · ',link)}};
  const pendingSwapKey=owner=>`lqc-flow-pending-swap:${cfg.chainId}:${String(owner||'').toLowerCase()}`;
  const rememberPendingSwap=tx=>localStorage.setItem(pendingSwapKey(account),JSON.stringify({hash:tx.hash,nonce:tx.nonce,createdAt:Date.now()}));
  const clearPendingSwap=owner=>{localStorage.removeItem(pendingSwapKey(owner));pendingGuardActive=false};
  let dexRecovery;
  async function bsc97Recovery(){
    if(BigInt(cfg.chainIdHex)!==97n)return null;
    if(!dexRecovery){
      const {createDexRecovery}=await import('../../lqc-system-e2e-32-stage114-c/app/dex-recovery.mjs');
      dexRecovery=createDexRecovery((method,params)=>canonicalRpc('send',method,params),localStorage,navigator.locks,ethers);
    }
    return dexRecovery;
  }
  async function blockIfPendingSwap(){
    if(account&&BigInt(cfg.chainIdHex)===97n){
      try{
        const journal=await bsc97Recovery(),result=await journal.recover(account);
        if(result){
          if(['CONFIRMED','FAILED'].includes(result.status)){
            pendingGuardActive=false;
            status(result.status==='CONFIRMED'?'확정 영수증과 장부 일치':'확정 거래 실패',result.status==='CONFIRMED'?'success':'error',result.hash);
            return false;
          }
          const {recoveryMessage}=await import('../../lqc-system-e2e-32-stage114-c/app/transaction-recovery.mjs');
          pendingGuardActive=true;
          status(recoveryMessage[result.status]||result.status,'error',result.hash);
          ui.recovery.hidden=false;ui.recovery.textContent='확정 거래 다시 확인';
          ui.recovery.onclick=()=>blockIfPendingSwap();
          return true;
        }
      }catch{pendingGuardActive=true;status(t('pendingCheckFailed'),'error');return true;}
    }
const key=pendingSwapKey(account),raw=localStorage.getItem(key);if(!raw)return false;pendingGuardActive=true;let pending;try{pending=JSON.parse(raw)}catch{if(BigInt(cfg.chainIdHex)===97n){status(t('pendingCheckFailed'),'error');return true}clearPendingSwap(account);return false}if(!ethers.isHexString(pending?.hash,32)){if(BigInt(cfg.chainIdHex)===97n){status(t('pendingCheckFailed'),'error');return true}clearPendingSwap(account);return false}try{const receipt=await canonicalRpc('getTransactionReceipt',pending.hash);if(receipt){clearPendingSwap(account);return false}if(BigInt(cfg.chainIdHex)!==97n&&Date.now()-Number(pending.createdAt||0)>900000){clearPendingSwap(account);status(t('unpropagatedTransactionCleared'));return false}}catch{status(t('pendingCheckFailed'),'error');return true}status(t('pendingTransaction'),'error',pending.hash);return true}
  async function blockIfNetworkTransactionPending(){try{const[latestNonce,pendingNonce]=await Promise.all([canonicalRpc('getTransactionCount',account,'latest'),canonicalRpc('getTransactionCount',account,'pending')]);if(pendingNonce>latestNonce){pendingGuardActive=true;status(t('networkPendingTransaction'),'error');return true}pendingGuardActive=false;return false}catch{pendingGuardActive=true;status(t('pendingCheckFailed'),'error');return true}}
  const validatedSlippage=()=>{const value=Number(ui.slippage.value);if(!Number.isFinite(value)||value<0.1||value>5)throw new Error('InvalidSlippage');return value};
  const parseTradeAmount=(raw,token)=>{const value=String(raw||'').trim(),parts=value.split('.');if(!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)||parts[1]?.length>token.decimals)throw new Error('InvalidAmount');const parsed=ethers.parseUnits(value,token.decimals);if(parsed<=0n)throw new Error('InvalidAmount');return parsed};
  async function reliableFeeData(){try{const feeData=await provider.getFeeData(),gasPrice=feeData.maxFeePerGas||feeData.gasPrice;if(gasPrice)return{...feeData,gasPrice}}catch{}const raw=await provider.send('eth_gasPrice',[]);const gasPrice=BigInt(raw);if(gasPrice<=0n)throw new Error('GasPriceUnavailable');return{gasPrice,maxFeePerGas:null}}
  async function nativeMaxReserve(){const feeData=await reliableFeeData(),gasPrice=feeData.maxFeePerGas||feeData.gasPrice;if(!gasPrice)throw new Error('GasPriceUnavailable');return BigInt(cfg.minimalRouterGasUnits||180000)*gasPrice*120n/100n}
  const localizedError=e=>{const guidance=sdk.explainSwapError(e);return t(`error_${guidance.code}`)};
  const showRecovery=e=>{const action=sdk.recoveryActionForError(e);ui.recovery.hidden=false;ui.recovery.dataset.action=action;ui.recovery.textContent=t(action==='REFRESH_QUOTE'?'refreshQuote':action==='SWITCH_NETWORK'?'switchNetworkAction':action==='RETRY'?'retryAction':action==='ADD_TEST_GAS'?'addTestGasAction':'reviewAndRetry');ui.recovery.onclick=async()=>{ui.recovery.hidden=true;if(action==='SWITCH_NETWORK'&&walletProvider)return connect(walletProvider,true);if(action==='REFRESH_QUOTE')return quote();if(action==='ADD_TEST_GAS')return status(t('insufficientMaxGas'),'error');return quoteSoon()}};
  const disabled=v=>ui.execute.disabled=v;
  const lockTradeControls=v=>{for(const control of[ui.amountIn,ui.slippage,ui.tokenInButton,ui.tokenOutButton,ui.flip,ui.max,ui.buy,ui.sell,ui.quick])control.disabled=v;disabled(v||!deploymentReady||!quoteSnapshot)};
  function render(){for(const [s,t] of [['In',tokenIn],['Out',tokenOut]]){$(`token${s}Label`).textContent=displaySymbol(t);$(`token${s}Icon`).textContent=displaySymbol(t).slice(0,4);$(`token${s}Icon`).classList.toggle('mint',t.symbol==='LQC')}const path=`${displaySymbol(tokenIn)} → ${displaySymbol(tokenOut)}`;ui.route.textContent=path}
  function setMode(next,open=true){const lqc=cfg.tokens.find(t=>t.symbol==='LQC'),bnb=cfg.tokens.find(t=>t.symbol==='BNB');mode=next;[tokenIn,tokenOut]=next==='buy'?[bnb,lqc]:[lqc,bnb];ui.title.textContent=t(next==='buy'?'buyLqc':'sellLqc');ui.execute.textContent=ui.title.textContent;ui.execute.className=`execute-button ${next}`;ui.buy.classList.toggle('active',next==='buy');ui.sell.classList.toggle('active',next==='sell');if(open)ui.order.classList.add('open');render();balances();quoteSoon()}
  async function ensureNetwork(target,interactive=true){const chain=await target.request({method:'eth_chainId'});if(chain.toLowerCase()===cfg.chainIdHex.toLowerCase())return true;if(!interactive)return false;try{await target.request({method:'wallet_switchEthereumChain',params:[{chainId:cfg.chainIdHex}]})}catch(e){if(e.code!==4902)throw e;await target.request({method:'wallet_addEthereumChain',params:[{chainId:cfg.chainIdHex,chainName:cfg.chainName,rpcUrls:cfg.rpcUrls,nativeCurrency:cfg.nativeCurrency,blockExplorerUrls:cfg.blockExplorerUrls}]})}return true}
  const createRpcProvider=url=>{const request=new ethers.FetchRequest(url);request.timeout=Number(cfg.rpcTimeoutMs||15000);return new ethers.JsonRpcProvider(request,cfg.chainId,{staticNetwork:true})};
  const createReadProvider=()=>new ethers.FallbackProvider(cfg.rpcUrls.map((url,index)=>({provider:createRpcProvider(url),priority:index+1,stallTimeout:2500,weight:1})),cfg.chainId,{quorum:1});
  async function verifyConfiguredDeployment(){let lastError;for(const url of cfg.rpcUrls){try{const verificationProvider=createRpcProvider(url);if(minimalMode)await sdk.verifyMinimalUiDeployment(verificationProvider,cfg,ethers);else await sdk.verifyUiDeployment(verificationProvider,cfg,ethers);return}catch(e){lastError=e}}throw lastError||new Error('DeploymentVerificationUnavailable')}
  let gaslessWallet;
  let connectionVersion=0;
  function publishGaslessContext(){
    if(typeof window.dispatchEvent!=="function"||typeof CustomEvent!=="function")return;
    const tokenAddress=token=>token?.address==="native"||ethers.isAddress(token?.address);
    const chain=String(gaslessWallet?.chainId??"").toLowerCase();
    const ready=gaslessWallet&&ethers.isAddress(gaslessWallet.wallet)&&
      (chain===String(cfg.chainId)||chain===cfg.chainIdHex?.toLowerCase())&&
      tokenAddress(tokenIn)&&tokenAddress(tokenOut);
    const detail=ready?{...gaslessWallet,trade:JSON.stringify([
      tokenIn.address,tokenOut.address,ui.amountIn.value.trim(),ui.slippage.value,displayedProof?.proofHash??null
    ])}:undefined;
    window.dispatchEvent(new CustomEvent("lqc:gasless-context",{detail}));
  }
  async function connect(target=walletProvider||wallets[0]?.provider||window.ethereum,interactive=true){
    if(!target)return status(t('walletNotFound'),'error');
    walletProvider=target;
    const requestVersion=++connectionVersion;
    gaslessWallet=undefined;
    publishGaslessContext();
    try{
      const accounts=await target.request({method:interactive?'eth_requestAccounts':'eth_accounts'}),chain=await target.request({method:'eth_chainId'}),remembered=localStorage.getItem(walletMemoryKey)==='1',session=sdk.walletSessionState(accounts,interactive||remembered,chain,cfg.chainIdHex);
      if(requestVersion!==connectionVersion)return;
      if(session==='disconnected'){if(interactive)status(t('approveConnection'));return}
      gaslessWallet={wallet:accounts[0],chainId:chain};
      publishGaslessContext();
      if(session==='wrong_network'){
        clearWalletQuote('quoteWrongNetwork');
        ui.connect.textContent=t('switchNetwork');
        status(t('walletDetected'),'error');
        if(!interactive)return;
      }
      await ensureNetwork(target,interactive);if(requestVersion!==connectionVersion)return;walletRpcProvider=new ethers.BrowserProvider(target);provider=createReadProvider();signer=await walletRpcProvider.getSigner();const nextAccount=await signer.getAddress();if(requestVersion!==connectionVersion)return;account=nextAccount;gaslessWallet={wallet:account,chainId:cfg.chainId};publishGaslessContext();localStorage.setItem(walletMemoryKey,'1');bindWalletEvents(target);ui.connect.textContent=`${account.slice(0,6)}…${account.slice(-4)}`;deploymentReady=false;disabled(true);if(configured){await verifyConfiguredDeployment();if(requestVersion!==connectionVersion)return;deploymentReady=true}router=deploymentReady?new ethers.Contract(cfg.routerAddress,routerAbi,provider):null;quoteRouter=deploymentReady&&!minimalMode?new ethers.Contract(cfg.quoteRouterAddress,quoteRouterAbi,provider):null;executionRouter=deploymentReady&&!minimalMode?new ethers.Contract(cfg.executionRouterAddress,executionRouterAbi,provider):null;nativeRouter=deploymentReady&&!minimalMode?new ethers.Contract(cfg.nativeRouterAddress,nativeRouterAbi,provider):null;splitOptimizer=deploymentReady&&!minimalMode?new ethers.Contract(cfg.splitOptimizerAddress,splitOptimizerAbi,provider):null;autoRouter=deploymentReady&&!minimalMode?new ethers.Contract(cfg.autoRouterAddress,autoRouterAbi,provider):null;gasCostOracle=deploymentReady&&!minimalMode?new ethers.Contract(cfg.gasCostOracleAddress,gasCostOracleAbi,provider):null;disabled(true);status(t(deploymentReady?'routerReady':'contractsPending'),deploymentReady?'success':'');await balances();const pendingBlocked=deploymentReady&&(await blockIfPendingSwap()||await blockIfNetworkTransactionPending());if(requestVersion!==connectionVersion)return;
      if(!pendingBlocked)quoteSoon();
      else if(ui.recovery.hidden){
        ui.recovery.hidden=false;
        ui.recovery.textContent=t('reviewAndRetry');
        ui.recovery.onclick=async()=>{
          if(requestVersion!==connectionVersion)return;
          if(await blockIfPendingSwap()||await blockIfNetworkTransactionPending())return;
          if(requestVersion!==connectionVersion)return;
          ui.recovery.hidden=true;
          quoteSoon();
        };
      }
    }catch(e){if(requestVersion!==connectionVersion)return;const base=localizedError(e),reason=e?.info?.error?.message||e?.error?.message||e?.reason||e?.shortMessage||e?.message,detail=minimalMode&&reason?` · ${reason}`:'';status(`${base}${detail}`,'error')}
  }
  async function balance(t){if(!provider||!account)return null;if(t.address==='native')return provider.getBalance(account);if(!ethers.isAddress(t.address))return null;return new ethers.Contract(t.address,tokenAbi,provider).balanceOf(account)}
  const format=(v,t)=>v===null?'—':Number(ethers.formatUnits(v,t.decimals)).toLocaleString(undefined,{maximumFractionDigits:5});
  async function balances(){const lqc=cfg.tokens.find(t=>t.symbol==='LQC'),[a,b,l]=await Promise.all([balance(tokenIn),balance(tokenOut),balance(lqc)]);ui.balanceIn.textContent=format(a,tokenIn);ui.balanceOut.textContent=format(b,tokenOut);ui.positionBalance.textContent=l===null?'—':`${format(l,lqc)} ${displaySymbol(lqc)}`;}
  function clearQuoteDisplay(state){
    clearTimeout(quoteExpiryTimer);
    const hadGaslessProof=Boolean(displayedProof);
    quoteSnapshot=null;displayedProof=null;pendingExecutionIntent=null;
    if(hadGaslessProof&&gaslessWallet)publishGaslessContext();
    for(const field of [ui.amountOut,ui.minimum,ui.gas,ui.impact,ui.split,ui.routeStrategy,ui.selectedPath,ui.proofId]){
      field.textContent='—';
    }
    ui.impact.classList.remove('warning');
    ui.selectedDex.textContent=t(state==='quoteChecking'?'quoteChecking':'comparePending');
    ui.alternativeRoute.textContent=t(state==='quoteChecking'?'routeChecking':'showAfterQuote');
    ui.alternativeRoute.classList.remove('alternative-ready');
    ui.preflightState.dataset.quoteState=state;
    ui.preflightState.textContent=t(state);
    ui.preflightState.className=state==='quoteChecking'||state==='quoteMissing'?'':'preflight-warning';
    ui.proofStatus.textContent=t('proofPending');
    ui.proofStatus.className='';
    ui.proofId.title='';
    disabled(true);
  }
  function clearWalletQuote(state){
    gaslessWallet=undefined;
    publishGaslessContext();
    deploymentReady=false;
    clearTimeout(timer);
    ++quoteVersion;
    clearQuoteDisplay(state);
    if(ui.recovery.dataset.action==='REFRESH_QUOTE'){
      ui.recovery.hidden=true;
      delete ui.recovery.dataset.action;
      ui.recovery.onclick=null;
    }
  }
  function quoteSoon(){
    clearTimeout(timer);
    const requestVersion=++quoteVersion;
    if(!deploymentReady){
      publishGaslessContext();
      const state=ui.preflightState.dataset.quoteState||'quoteMissing';
      ui.preflightState.textContent=t(state);
      if(state==='quoteWrongNetwork'){ui.connect.textContent=t('switchNetwork');status(t('walletDetected'),'error');}
      return;
    }
    clearQuoteDisplay('quoteMissing');
    publishGaslessContext();
    timer=setTimeout(()=>quote(requestVersion),300);
  }
  function quoteExpiryAt(){
    return Math.min(quoteSnapshot.quotedAt+quoteMaxAgeMs+1,displayedProof?(displayedProof.expiresAt+1)*1000:Infinity);
  }
  function expireQuoteDisplay(){
    clearQuoteDisplay('quoteExpiredDisplay');
    if(!pendingGuardActive){status(t('quoteExpiredDisplay'));showRecovery(new Error('StaleQuote'));}
  }
  function showQuotedPath(){
    ui.selectedPath.textContent=ui.route.textContent;
    quoteExpiryTimer=setTimeout(()=>{
      if(quoteSnapshot&&!swapInFlight)expireQuoteDisplay();
    },Math.max(0,quoteExpiryAt()-Date.now()));
  }
  async function bestQuote(value,path){const routes=sdk.encodeRoutes(cfg.dexes,path,ethers),best=await quoteRouter.quoteBest(path[0],path.at(-1),value,routes),index=cfg.dexes.findIndex(d=>d.id.toLowerCase()===best.dexId.toLowerCase());if(index<0)throw new Error('Unknown DEX');return{best,routeData:routes[index],dex:cfg.dexes[index]}}
  async function rankedRoutes(value,path,routes,costs){
    const candidates=await Promise.all(cfg.dexes.map(async(dex,index)=>{
      if(!ethers.isAddress(dex.adapter))return null;
      try{
        const amountOut=await new ethers.Contract(dex.adapter,adapterAbi,provider).quoteExactInput(path[0],path.at(-1),value,routes[index]);
        return{name:dex.name,dex,index,routeData:routes[index],amountOut,cost:costs?.[index]||0n,priority:Number(dex.priority||0)};
      }catch{return null}
    }));
    return sdk.rankRouteQuotes(candidates);
  }
  async function executionPlan(value,path){
    const grossSingle=await bestQuote(value,path),routes=sdk.encodeRoutes(cfg.dexes,path,ethers);
    if(tokenIn.address==='native'||tokenOut.address==='native')return{kind:'single',single:grossSingle,routes,costs:cfg.dexes.map(()=>0n),oracleReady:false};
    let costs;try{const feeData=await provider.getFeeData(),gasUnits=cfg.dexes.map(dex=>BigInt(dex.gasUnits||220000));costs=await gasCostOracle.quoteRouteCosts(path.at(-1),gasUnits,feeData.gasPrice||0n)}catch{return{kind:'single',single:grossSingle,routes,costs:cfg.dexes.map(()=>0n),oracleReady:false}}
    const ranked=await rankedRoutes(value,path,routes,costs),netBest=ranked[0];
    if(!netBest)throw new Error('No executable route after gas');
    const single={best:{dexId:netBest.dex.id,adapter:netBest.dex.adapter,amountOut:netBest.amountOut,priority:netBest.priority},routeData:netBest.routeData,dex:netBest.dex};
    const split=await splitOptimizer.quoteOptimalSplitCapped(path[0],path.at(-1),value,routes,costs,10,4);
    if(!sdk.isSplitNetBetter(single.best.amountOut,netBest.cost,split.totalNetAmountOut))return{kind:'single',single,routes,costs,ranked,oracleReady:true};
    return{kind:'split',single,split,routes,costs,ranked,oracleReady:true,summary:sdk.summarizeSplit(cfg.dexes,split.amountsIn,value)};
  }
  async function validatedExecutionPlan(value,path){
    if(!quoteSnapshot)throw new Error('StaleQuote');
    const [plan,blockNumber]=await Promise.all([executionPlan(value,path),provider.getBlockNumber()]),amountOut=plan.kind==='split'?plan.split.totalAmountOut:plan.single.best.amountOut;
    sdk.validateExecutionQuote(quoteSnapshot,{chainId:cfg.chainId,tokenIn:path[0].toLowerCase(),tokenOut:path.at(-1).toLowerCase(),amountIn:value,amountOut,blockNumber,now:Date.now()},{maxAgeMs:quoteMaxAgeMs});
    const legs=plan.kind==='split'?plan.summary.map(item=>{const index=cfg.dexes.indexOf(item.dex);return{dexId:item.dex.id,amountIn:item.amountIn,expectedOut:plan.split.amountsOut[index]}}):[{dexId:plan.single.dex.id,amountIn:value,expectedOut:plan.single.best.amountOut}];
    sdk.validateExecutionPlanProof(displayedProof,{chainId:cfg.chainId,tokenIn:path[0],tokenOut:path.at(-1),amountIn:value,kind:plan.kind,legs},ethers,Math.floor(Date.now()/1000));
    return plan;
  }
  async function minimalQuote(value,path){
    const amounts=await router.getAmountsOut(value,path),amountOut=amounts.at(-1);
    if(amountOut<=0n)throw new Error('QuoteUnavailable');
    const min=sdk.minimumAmountOut(amountOut,validatedSlippage()),blockNumber=await provider.getBlockNumber();
    return {amountOut,min,blockNumber};
  }
  async function validatedMinimalExecutionPlan(value,path){
    if(!quoteSnapshot)throw new Error('StaleQuote');
    const current=await minimalQuote(value,path);
    sdk.validateExecutionQuote(quoteSnapshot,{chainId:cfg.chainId,tokenIn:path[0].toLowerCase(),tokenOut:path.at(-1).toLowerCase(),amountIn:value,amountOut:current.amountOut,blockNumber:current.blockNumber,now:Date.now()},{maxAgeMs:quoteMaxAgeMs,maxBlockDrift:Number(cfg.quoteMaxBlockDrift||300)});
    return{kind:'minimal',amountOut:current.amountOut,minimumOut:current.min};
  }
  const quoteNeedsRefresh=e=>{const message=String(e?.shortMessage||e?.reason||e?.message||'').toLowerCase();return message.includes('stalequote')||message.includes('quotetradechanged')||message.includes('quotepricemoved')};
  async function freshExecutionPlan(value,path){
    const validate=()=>minimalMode?validatedMinimalExecutionPlan(value,path):validatedExecutionPlan(value,path);
    try{return await validate()}catch(e){if(!quoteNeedsRefresh(e))throw e;status(t('refreshingExpiredQuote'));await quote();if(!quoteSnapshot)throw e;return validate()}
  }
  async function planPriceImpact(value,out,probe,path,plan){
    if(plan.kind==='single'){
      const probeOut=await new ethers.Contract(plan.single.dex.adapter,adapterAbi,provider).quoteExactInput(path[0],path.at(-1),probe,plan.single.routeData);
      return sdk.priceImpactBps(value,out,probe,probeOut);
    }
    const expectedParts=await Promise.all(plan.summary.map(async item=>{
      const index=cfg.dexes.indexOf(item.dex),probeOut=await new ethers.Contract(item.dex.adapter,adapterAbi,provider).quoteExactInput(path[0],path.at(-1),probe,plan.routes[index]);
      return item.amountIn*probeOut/probe;
    }));
    return sdk.priceImpactFromExpected(out,expectedParts.reduce((total,part)=>total+part,0n));
  }
  async function assembleDisplayedProof(plan,value,path,blockNumber){
    const probe=value>1000n?value/1000n:1n,ranked=plan.ranked||await rankedRoutes(value,path,plan.routes,plan.costs);
    const candidates=await Promise.all(ranked.map(async item=>{const probeOut=await new ethers.Contract(item.dex.adapter,adapterAbi,provider).quoteExactInput(path[0],path.at(-1),probe,item.routeData);return{dexId:item.dex.id,name:item.dex.name,amountOut:item.amountOut,cost:item.cost,priceImpactBps:sdk.priceImpactBps(value,item.amountOut,probe,probeOut),routeDataHash:ethers.keccak256(item.routeData)}}));
    const slippageBps=Math.round(validatedSlippage()*100),legs=plan.kind==='split'?plan.summary.map(item=>{const index=cfg.dexes.indexOf(item.dex),expectedOut=plan.split.amountsOut[index];return{dexId:item.dex.id,amountIn:item.amountIn,expectedOut,minimumOut:sdk.minimumAmountOut(expectedOut,validatedSlippage())}}):[{dexId:plan.single.dex.id,amountIn:value,expectedOut:plan.single.best.amountOut,minimumOut:sdk.minimumAmountOut(plan.single.best.amountOut,validatedSlippage())}],cost=plan.kind==='split'?plan.split.totalAmountOut-plan.split.totalNetAmountOut:(ranked.find(item=>item.dex.id===plan.single.dex.id)?.cost||0n);
    const proof=sdk.buildBestExecutionProof({chainId:cfg.chainId,quoteBlock:blockNumber,expiresAt:Math.floor(Date.now()/1000)+60,tokenIn:path[0],tokenOut:path.at(-1),amountIn:value,slippageBps,candidates,plan:{kind:plan.kind,legs,cost}},ethers);
    if(!sdk.verifyBestExecutionProof(proof,ethers))throw new Error('InvalidBestExecutionProof');return proof;
  }
  async function buildDisplayedProof(plan,value,path,blockNumber){try{return await assembleDisplayedProof(plan,value,path,blockNumber)}catch{throw new Error('InvalidBestExecutionProof')}}
  async function quote(requestVersion=++quoteVersion){
    if(!sdk.isLatestQuote(requestVersion,quoteVersion)||!deploymentReady)return;
    const raw=ui.amountIn.value.trim();
    if(!raw||Number(raw)<=0){
      clearQuoteDisplay('quoteMissing');
      if(!pendingGuardActive&&!swapInFlight)status(t('enterAmount'));
      return;
    }
    clearQuoteDisplay('quoteChecking');
    if(ui.recovery.dataset.action==='REFRESH_QUOTE')ui.recovery.hidden=true;
    if(!pendingGuardActive&&!swapInFlight)status(t('quoteChecking'));
    try{
      if(minimalMode){
        const path=[address(tokenIn),address(tokenOut)],value=parseTradeAmount(raw,tokenIn),result=await minimalQuote(value,path);let gasPrice=0n;try{const feeData=await reliableFeeData();gasPrice=feeData.maxFeePerGas||feeData.gasPrice||0n}catch{}const gasWei=BigInt(cfg.minimalRouterGasUnits||180000)*gasPrice;if(!sdk.isLatestQuote(requestVersion,quoteVersion))return;quoteSnapshot={chainId:cfg.chainId,tokenIn:path[0].toLowerCase(),tokenOut:path.at(-1).toLowerCase(),amountIn:value,amountOut:result.amountOut,minimumOut:result.min,blockNumber:result.blockNumber,quotedAt:Date.now()};ui.amountOut.textContent=ethers.formatUnits(result.amountOut,tokenOut.decimals);ui.minimum.textContent=`${Number(ethers.formatUnits(result.min,tokenOut.decimals)).toLocaleString(undefined,{maximumFractionDigits:6})} ${displaySymbol(tokenOut)}`;ui.gas.textContent=gasPrice?`≈ ${Number(ethers.formatEther(gasWei)).toFixed(6)} tBNB`:'—';ui.impact.textContent='—';ui.selectedDex.textContent='LQC 최소 Router';ui.alternativeRoute.textContent='단일 경로';ui.preflightState.textContent='테스트넷 최소 모드';ui.preflightState.className='preflight-warning';ui.routeStrategy.textContent='단일 Router';ui.proofStatus.textContent=t('proofUnavailable');if(!pendingGuardActive)status(t('quoteReady'),'success');showQuotedPath();disabled(swapInFlight);return;
      }
      const path=[address(tokenIn),address(tokenOut)],value=parseTradeAmount(raw,tokenIn),probe=value>1000n?value/1000n:1n,plan=await executionPlan(value,path),out=plan.kind==='split'?plan.split.totalAmountOut:plan.single.best.amountOut,[impact,feeData,blockNumber]=await Promise.all([planPriceImpact(value,out,probe,path,plan),reliableFeeData(),provider.getBlockNumber()]),ranked=plan.ranked||await rankedRoutes(value,path,plan.routes,plan.costs),min=sdk.minimumAmountOut(out,validatedSlippage()),gasDex=plan.kind==='split'?{gasUnits:plan.summary.reduce((total,item)=>total+Number(item.dex.gasUnits||220000),0)}:plan.single.dex,gasWei=sdk.estimatedGasWei(gasDex,feeData.gasPrice||0n,tokenIn.address==='native'||tokenOut.address==='native');if(!sdk.isLatestQuote(requestVersion,quoteVersion))return;if(out<=0n)throw new Error('QuoteUnavailable');const snapshot={chainId:cfg.chainId,tokenIn:path[0].toLowerCase(),tokenOut:path.at(-1).toLowerCase(),amountIn:value,amountOut:out,minimumOut:min,blockNumber,quotedAt:Date.now()};
      const proof=await buildDisplayedProof(plan,value,path,blockNumber);if(!sdk.isLatestQuote(requestVersion,quoteVersion))return;quoteSnapshot=snapshot;displayedProof=proof;publishGaslessContext();ui.proofStatus.textContent=t('proofVerified',{count:proof.candidates.length});ui.proofStatus.className='proof-valid';ui.proofId.textContent=`${proof.proofHash.slice(0,10)}…${proof.proofHash.slice(-8)}`;ui.proofId.title=proof.proofHash;quoteSnapshot.proofHash=proof.proofHash;ui.amountOut.textContent=ethers.formatUnits(out,tokenOut.decimals);ui.minimum.textContent=`${Number(ethers.formatUnits(min,tokenOut.decimals)).toLocaleString(undefined,{maximumFractionDigits:6})} ${displaySymbol(tokenOut)}`;ui.gas.textContent=`≈ ${Number(ethers.formatEther(gasWei)).toFixed(6)} BNB`;ui.impact.textContent=`≈ ${(impact/100).toFixed(2)}%`;ui.impact.classList.toggle('warning',impact>=300);ui.selectedDex.textContent=plan.kind==='split'?plan.summary.map(item=>item.dex.name).join(' + '):plan.single.dex.name;ui.split.textContent=plan.kind==='split'?plan.summary.map(item=>`${item.dex.name} ${item.percent.toFixed(1)}%`).join(' · '):t('singleRoute100');ui.routeStrategy.textContent=t(plan.kind==='split'?'splitStrategy':plan.oracleReady?'bestSingleStrategy':'oraclePendingStrategy');const fallback=ranked.find(item=>item.name!==ranked[0]?.name);ui.alternativeRoute.textContent=fallback?t('fallbackAvailable',{name:fallback.name}):t('noExtraRoute');ui.alternativeRoute.classList.toggle('alternative-ready',Boolean(fallback));ui.preflightState.textContent=t(impact>=300?'highImpact':plan.oracleReady?'readyGasVerified':'limitedOraclePending');ui.preflightState.className=impact>=300||!plan.oracleReady?'preflight-warning':'preflight-safe';status(t(impact>=300?'highImpactHelp':'preflightPassed'),impact>=300?'':'success');showQuotedPath();disabled(swapInFlight);
    }catch(e){if(!sdk.isLatestQuote(requestVersion,quoteVersion))return;clearQuoteDisplay('unavailable');if(e?.message==='InvalidAmount'){status(t('invalidAmount'),'error');return}if(e?.message==='InvalidSlippage'){disabled(true);status(t('invalidSlippage'),'error');return}ui.selectedDex.textContent=t('noValidRoute');ui.alternativeRoute.textContent=t('noFallbackRoute');ui.preflightState.textContent=t('unavailable');ui.preflightState.className='preflight-warning';ui.proofStatus.textContent=e?.message==='InvalidBestExecutionProof'?t('proofFailed'):t('proofPending');ui.proofStatus.className=e?.message==='InvalidBestExecutionProof'?'proof-invalid':'';disabled(true);const base=localizedError(e),reason=e?.info?.error?.message||e?.error?.message||e?.reason||e?.shortMessage||e?.message;status(`${base}${minimalMode&&reason?` · ${reason}`:''}`,'error')}
  }
  const executionSpender=plan=>minimalMode?cfg.routerAddress:tokenOut.address==='native'?cfg.nativeRouterAddress:plan.kind==='split'?cfg.autoRouterAddress:cfg.executionRouterAddress;
  async function buildExecutionTransaction(plan,value,path,deadline,bps,recipient){
    if(minimalMode){const min=plan.minimumOut;if(tokenIn.address==='native')return router.swapExactBNBForTokens.populateTransaction(min,path,recipient,deadline,{value});if(tokenOut.address==='native')return router.swapExactTokensForBNB.populateTransaction(value,min,path,recipient,deadline);return router.swapExactTokensForTokens.populateTransaction(value,min,path,recipient,deadline)}
    if(!displayedProof||Math.floor(Date.now()/1000)>displayedProof.expiresAt)throw new Error('StaleProof');deadline=displayedProof.expiresAt;
    if(tokenIn.address==='native'){const min=sdk.minimumAmountOut(plan.single.best.amountOut,validatedSlippage());return nativeRouter.swapExactNativeForToken.populateTransaction(plan.single.best.dexId,path[1],min,recipient,deadline,plan.single.routeData,{value})}
    if(tokenOut.address==='native'){const min=sdk.minimumAmountOut(plan.single.best.amountOut,validatedSlippage());return nativeRouter.swapExactTokenForNative.populateTransaction(plan.single.best.dexId,path[0],value,min,recipient,deadline,plan.single.routeData)}
    if(plan.kind==='split')return autoRouter.swapOptimizedExactInput.populateTransaction(path[0],path[1],value,recipient,deadline,plan.routes,plan.costs,10,bps);
    const min=sdk.minimumAmountOut(plan.single.best.amountOut,validatedSlippage());return executionRouter.swapExactInput.populateTransaction(plan.single.best.dexId,path[0],path[1],value,min,recipient,deadline,plan.single.routeData);
  }
  const executionProvider=()=>walletRpcProvider||provider;
  async function executionRpc(method,...args){if(walletRpcProvider){try{return await walletRpcProvider[method](...args)}catch{}}return provider[method](...args)}
  async function canonicalRpc(method,...args){try{return await provider[method](...args)}catch{if(walletRpcProvider)return walletRpcProvider[method](...args);throw new Error('CanonicalRpcUnavailable')}}
  async function executionFeeData(){if(walletRpcProvider){try{return await walletRpcProvider.getFeeData()}catch{}}return reliableFeeData()}
  const isProofBoundSwap=transaction=>!minimalMode&&[cfg.executionRouterAddress,cfg.nativeRouterAddress,cfg.autoRouterAddress].some(target=>String(target||'').toLowerCase()===String(transaction?.to||'').toLowerCase());
  const executionIntentFor=transaction=>sdk.buildExecutionIntent(displayedProof,{sender:account,target:transaction.to,calldataHash:ethers.keccak256(transaction.data),value:BigInt(transaction.value||0),nonce:Number(transaction.nonce),deadline:displayedProof.expiresAt},ethers);
  async function simulateExecution(transaction){if(isProofBoundSwap(transaction)){pendingExecutionIntent=executionIntentFor(transaction);if(!sdk.verifyExecutionIntent(pendingExecutionIntent,displayedProof,ethers))throw new Error('InvalidExecutionIntent')}return executionRpc('call',{...transaction,from:account})}
  async function validateFunds(transaction,value){
    const[nativeBalance,estimatedGas,feeData,tokenBalance]=await Promise.all([executionRpc('getBalance',account),executionRpc('estimateGas',{...transaction,from:account}),executionFeeData(),tokenIn.address==='native'?Promise.resolve(null):balance(tokenIn)]);
    sdk.validateTransactionFunds({nativeBalance,tokenBalance,amountIn:value,estimatedGas,feePerGas:feeData.maxFeePerGas||feeData.gasPrice||0n,nativeInput:tokenIn.address==='native'});return estimatedGas;
  }
  async function validateWalletExecutionSession(expectedAccount){const[accounts,chainId]=await Promise.all([walletProvider.request({method:'eth_accounts'}),walletProvider.request({method:'eth_chainId'})]);return sdk.validateExecutionSession(expectedAccount,accounts,chainId,cfg.chainIdHex,ethers)}
  async function checkBsc97Swap(transaction){
    if(BigInt(cfg.chainIdHex)!==97n)return;
    const {createServiceSdk}=await import('../../lqc-system-e2e-32-stage113-z/service-sdk.mjs');
    const service=createServiceSdk((method,params)=>canonicalRpc('send',method,params),ethers);
    await service.assertDexSwap(transaction.to,transaction.data);
  }
  async function approveExact(token,spender,allowance,value,expectedAccount,checkRoute){
    for(const amount of sdk.exactApprovalAmounts(allowance,value)){await checkRoute();await validateWalletExecutionSession(expectedAccount);const nonce=await canonicalRpc('getTransactionCount',expectedAccount,'pending'),transaction={...(await token.approve.populateTransaction(spender,amount)),nonce};const estimatedGas=await validateFunds(transaction,value);transaction.gasLimit=estimatedGas*120n/100n;await simulateExecution(transaction);await validateWalletExecutionSession(expectedAccount);sdk.validatePendingNonce(nonce,await canonicalRpc('getTransactionCount',expectedAccount,'pending'));const tx=await submitExecution(transaction,token.runner),receipt=await waitForReceipt(tx);if(!receipt)throw new Error('ApprovalConfirmationTimeout');sdk.validateSwapReceipt(receipt,tx.hash,ethers);const journal=await bsc97Recovery();if(journal&&(await journal.recover(expectedAccount))?.status!=='CONFIRMED')throw new Error('ApprovalFinalityPending')}
  }
  const walletTransactionHash=response=>typeof response==='string'?response:response?.hash||response?.transactionHash||response?.result?.hash||response?.result?.transactionHash||response?.result;
  const walletTransactionParams=(transaction,from)=>Object.fromEntries(Object.entries({...transaction,from}).filter(([,value])=>value!==undefined&&value!==null).map(([key,value])=>[key,['value','nonce','gas','gasLimit','gasPrice','maxFeePerGas','maxPriorityFeePerGas'].includes(key)?ethers.toBeHex(value):value]).map(([key,value])=>[key==='gasLimit'?'gas':key,value]));
  async function submitExecution(transaction,activeSigner){const sender=await activeSigner.getAddress();if(sender.toLowerCase()!==account.toLowerCase())throw new Error('AccountChanged');if(isProofBoundSwap(transaction)){const finalIntent=executionIntentFor(transaction);if(!pendingExecutionIntent||finalIntent.intentHash.toLowerCase()!==pendingExecutionIntent.intentHash.toLowerCase()||!sdk.verifyExecutionIntent(finalIntent,displayedProof,ethers))throw new Error('ExecutionIntentChanged')}const params=walletTransactionParams(transaction,sender);
    const send=async()=>{await validateWalletExecutionSession(sender);sdk.validatePendingNonce(transaction.nonce,await canonicalRpc('getTransactionCount',sender,'pending'));const response=await walletProvider.request({method:'eth_sendTransaction',params:[params]}),hash=walletTransactionHash(response);if(!ethers.isHexString(hash,32))throw new Error('WalletTransactionHashUnavailable');return hash;};
    const journal=await bsc97Recovery(),hash=journal?(await journal.submit(params,send)).hash:await send();return{hash,nonce:transaction.nonce,wait:(confirmations=1,timeout)=>provider.waitForTransaction(hash,confirmations,timeout)}}
  async function waitForReceipt(tx){try{return await tx.wait(1,120000)}catch(e){const code=String(e?.code||'').toUpperCase(),message=String(e?.shortMessage||e?.message||'').toLowerCase();if(code==='TIMEOUT'||message.includes('wait for transaction timeout'))return null;throw e}}
  async function swap(){
    if((minimalMode?!router:!executionRouter)||!account)return connect();const raw=ui.amountIn.value.trim();if(!raw)return status(t('enterAmount'),'error');try{parseTradeAmount(raw,tokenIn)}catch{return status(t('invalidAmount'),'error')}try{validatedSlippage()}catch{return status(t('invalidSlippage'),'error')}
    if(await blockIfPendingSwap()||await blockIfNetworkTransactionPending())return;
    if(swapInFlight)return;swapInFlight=true;lockTradeControls(true);const tradeAccount=account,tradeSigner=signer;
    try{
      await validateWalletExecutionSession(tradeAccount);disabled(true);const value=parseTradeAmount(raw,tokenIn),path=[address(tokenIn),address(tokenOut)];let plan=await freshExecutionPlan(value,path),deadline=Math.floor(Date.now()/1000)+1200,bps=Math.round(validatedSlippage()*100);
      const checkRoute=async()=>{if(BigInt(cfg.chainIdHex)===97n)await checkBsc97Swap(await buildExecutionTransaction(plan,value,path,deadline,bps,tradeAccount));};
      await checkRoute();
      if(tokenIn.address!=='native'){let spender=executionSpender(plan),token=new ethers.Contract(tokenIn.address,tokenAbi,tradeSigner),allowance=await token.allowance(tradeAccount,spender);if(sdk.requiresTokenApproval(allowance,value)){status(t('approveToken',{token:displaySymbol(tokenIn)}));await approveExact(token,spender,allowance,value,tradeAccount,checkRoute);status(t('approvalComplete'));plan=await freshExecutionPlan(value,path);if(!minimalMode){const refreshedSpender=executionSpender(plan);if(refreshedSpender.toLowerCase()!==spender.toLowerCase()){spender=refreshedSpender;allowance=await token.allowance(tradeAccount,spender);if(sdk.requiresTokenApproval(allowance,value)){status(t('newApprovalRequired'));await approveExact(token,spender,allowance,value,tradeAccount,checkRoute);plan=await freshExecutionPlan(value,path);if(executionSpender(plan).toLowerCase()!==spender.toLowerCase())throw new Error('RouteChangedDuringApproval')}}}}}
      await validateWalletExecutionSession(tradeAccount);deadline=Math.floor(Date.now()/1000)+1200;const nonce=await canonicalRpc('getTransactionCount',tradeAccount,'pending'),executionTransaction={...(await buildExecutionTransaction(plan,value,path,deadline,bps,tradeAccount)),nonce};const estimatedGas=await validateFunds(executionTransaction,value);executionTransaction.gasLimit=estimatedGas*120n/100n;status(t('simulatingTrade'));await simulateExecution(executionTransaction);await validateWalletExecutionSession(tradeAccount);sdk.validatePendingNonce(nonce,await canonicalRpc('getTransactionCount',tradeAccount,'pending'));await checkBsc97Swap(executionTransaction);status(t('simulationPassed'),'success');const tx=await submitExecution(executionTransaction,tradeSigner);if(BigInt(cfg.chainIdHex)!==97n)rememberPendingSwap(tx);
      status(t(plan.kind==='split'?'splitSubmitted':'tradeSubmitted'),'pending',tx.hash);const receipt=await waitForReceipt(tx);if(!receipt){status(t('transactionStillPending'),'pending',tx.hash);return}sdk.validateSwapReceipt(receipt,tx.hash,ethers);const journal=await bsc97Recovery();if(journal&&(await journal.recover(tradeAccount))?.status!=='CONFIRMED'){status(t('transactionStillPending'),'pending',tx.hash);return}clearPendingSwap(tradeAccount);status(t('tradeComplete',{side:t(mode)}),'success',tx.hash);ui.amountIn.value='';await balances();await quote();
    }catch(e){const base=localizedError(e),reason=e?.info?.error?.message||e?.error?.message||e?.reason||e?.shortMessage||e?.message,detail=(minimalMode||['ServiceUnavailable','UnapprovedServiceAddress','UnapprovedSwapRoute','UnapprovedSwapSelector','ServiceRuntimeMismatch'].includes(reason))&&reason?` · ${reason}`:'';status(`${base}${detail}`,'error');showRecovery(e)}finally{swapInFlight=false;if(quoteSnapshot&&Date.now()>=quoteExpiryAt())expireQuoteDisplay();lockTradeControls(false)}
  }
  function tokenList(query=''){const term=String(query).trim().toLowerCase(),tokens=cfg.tokens.filter(token=>!term||token.symbol.toLowerCase().includes(term)||displaySymbol(token).toLowerCase().includes(term)||token.name.toLowerCase().includes(term)||String(token.address||'').toLowerCase().includes(term));const options=tokens.map(token=>{const b=document.createElement('button');b.type='button';b.className='token-option';b.setAttribute('role','option');b.setAttribute('aria-selected',String(token===(side==='in'?tokenIn:tokenOut)));b.innerHTML=`<span class="token-symbol ${token.symbol==='LQC'?'mint':''}">${displaySymbol(token).slice(0,4)}</span><span class="token-identity"><b>${displaySymbol(token)}</b><small>${token.name}</small></span><span class="token-verified" title="${t('verifiedToken')}" aria-label="${t('verifiedToken')}">✓ ${t('verifiedToken')}</span>`;b.onclick=()=>{const other=side==='in'?tokenOut:tokenIn;if(address(token)&&address(token)===address(other))return status(t('incompatibleNativeTokens'),'error');if(side==='in')tokenIn=token;else tokenOut=token;ui.dialog.close();mode=tokenIn.symbol==='LQC'?'sell':'buy';ui.title.textContent=t(mode==='buy'?'buyLqc':'sellLqc');ui.execute.textContent=ui.title.textContent;ui.execute.className=`execute-button ${mode}`;render();balances();quoteSoon()};return b});if(!options.length){const empty=document.createElement('p');empty.className='token-empty';empty.textContent=t('noTokensFound');empty.setAttribute('role','status');ui.tokenList.replaceChildren(empty);return}ui.tokenList.replaceChildren(...options)}
  function bindWalletEvents(target){
    if(boundWallets.has(target)||typeof target.on!=='function')return;boundWallets.add(target);
    target.on('accountsChanged',accounts=>{if(target!==walletProvider)return;if(accounts.length===0){localStorage.removeItem(walletMemoryKey);account=null;++connectionVersion;gaslessWallet=undefined;publishGaslessContext();clearWalletQuote('quoteMissing');ui.connect.textContent=t('connectWallet');disabled(true);status(t('walletDisconnected'))}else connect(target,false)});
    target.on('chainChanged',chain=>{
      if(target!==walletProvider)return;
      clearWalletQuote(chain?.toLowerCase()===cfg.chainIdHex.toLowerCase()?'quoteMissing':'quoteWrongNetwork');
      connect(target,false);
    });
  }
  function addWallet(detail){
    if(!detail?.provider||!detail?.info)return;
    const key=detail.info.uuid||detail.info.rdns||detail.info.name;
    if(wallets.some(wallet=>(wallet.info.uuid||wallet.info.rdns||wallet.info.name)===key))return;
    wallets.push(detail);renderWallets();
  }
  function renderWallets(){
    ui.walletList.replaceChildren(...wallets.map(wallet=>{
      const button=document.createElement('button'),label=document.createElement('span'),name=document.createElement('b'),kind=document.createElement('small'),safeName=String(wallet.info.name||t('nonCustodialWallet'));
      button.type='button';button.className='wallet-option';name.textContent=safeName;kind.textContent=t('nonCustodialWallet');label.append(name,kind);
      if(typeof wallet.info.icon==='string'&&wallet.info.icon.startsWith('data:image/')){const image=document.createElement('img');image.src=wallet.info.icon;image.alt='';button.append(image)}
      else{const fallback=document.createElement('span');fallback.className='wallet-fallback';fallback.textContent=safeName.slice(0,1);button.append(fallback)}
      button.append(label);button.onclick=()=>{ui.walletDialog.close();connect(wallet.provider,true)};return button;
    }));
  }
  function chooseWallet(){
    if(wallets.length===0&&window.ethereum)addWallet({info:{uuid:'legacy-injected',name:t('browserWallet'),rdns:'legacy.injected'},provider:window.ethereum});
    if(wallets.length===1)return connect(wallets[0].provider,true);
    if(wallets.length>1)return ui.walletDialog.showModal();
    status(t('walletNotFound'),'error');
  }
  window.addEventListener('eip6963:announceProvider',event=>addWallet(event.detail));
  window.dispatchEvent(new Event('eip6963:requestProvider'));
  if(window.ethereum)setTimeout(()=>{if(wallets.length===0)addWallet({info:{uuid:'legacy-injected',name:t('browserWallet'),rdns:'legacy.injected'},provider:window.ethereum})},0);
  ui.connect.onclick=chooseWallet;ui.language.value=i18n.getLocale();ui.language.onchange=()=>i18n.setLocale(ui.language.value);window.addEventListener('lqc:localechange',()=>{ui.language.value=i18n.getLocale();setMode(mode,false);tokenList();renderWallets()});ui.buy.onclick=()=>setMode('buy');ui.sell.onclick=()=>setMode('sell');ui.quick.onclick=()=>setMode('buy');ui.close.onclick=()=>ui.order.classList.remove('open');ui.execute.onclick=swap;ui.tokenInButton.onclick=()=>{side='in';ui.tokenSearch.value='';tokenList();ui.dialog.showModal();ui.tokenSearch.focus()};ui.tokenOutButton.onclick=()=>{side='out';ui.tokenSearch.value='';tokenList();ui.dialog.showModal();ui.tokenSearch.focus()};ui.tokenSearch.oninput=()=>tokenList(ui.tokenSearch.value);ui.flip.onclick=()=>{[tokenIn,tokenOut]=[tokenOut,tokenIn];render();balances();quoteSoon()};ui.amountIn.oninput=quoteSoon;ui.slippage.oninput=quoteSoon;ui.settings.onclick=()=>{ui.settingsPanel.hidden=!ui.settingsPanel.hidden;ui.order.classList.add('open')};ui.max.onclick=async()=>{try{const b=await balance(tokenIn);if(b===null)return;const reserve=tokenIn.address==='native'?await nativeMaxReserve():0n;if(b<=reserve)return status(t('insufficientMaxGas'),'error');ui.amountIn.value=ethers.formatUnits(b-reserve,tokenIn.decimals);quoteSoon()}catch{return status(t('pendingCheckFailed'),'error')}};
  document.querySelectorAll('.slippage-option').forEach(b=>b.onclick=()=>{document.querySelectorAll('.slippage-option').forEach(x=>x.classList.remove('active'));b.classList.add('active');ui.slippage.value=b.dataset.value;quoteSoon()});document.querySelectorAll('.section-tabs button,.position-tabs button').forEach(b=>b.onclick=()=>{b.parentElement.querySelectorAll('button').forEach(x=>x.classList.remove('active'));b.classList.add('active')});
  i18n.apply();if(configured)status(t('contractsReady'));render();tokenList();setMode('buy',false);if(localStorage.getItem(walletMemoryKey)==='1')setTimeout(()=>{const remembered=wallets[0]?.provider||window.ethereum;if(remembered)connect(remembered,false)},100);
})();
