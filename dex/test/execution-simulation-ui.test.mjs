import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const app = fs.readFileSync(path.resolve(import.meta.dirname, "../app/app.js"), "utf8");
const html = fs.readFileSync(path.resolve(import.meta.dirname, "../app/index.html"), "utf8");
const css = fs.readFileSync(path.resolve(import.meta.dirname, "../app/styles.css"), "utf8");
const i18n = fs.readFileSync(path.resolve(import.meta.dirname, "../app/i18n.js"), "utf8");
const config = fs.readFileSync(path.resolve(import.meta.dirname, "../app/config.js"), "utf8");

describe("LQC DEX pre-submission simulation", function () {
  it("forwards interpolation values to translated status messages", function () {
    assert.match(app, /t=\(key,values\)=>i18n\.t\(key,values\)/);
    assert.match(app, /t\('tradeComplete',\{side:t\(mode\)\}\)/);
  });

  it("offers a keyboard-accessible mobile recovery action after blocked execution", function () {
    assert.match(html, /id="recoveryButton"[^>]+type="button"[^>]+hidden/);
    assert.match(css, /\.recovery-button/);
    assert.match(css, /@media\(max-width:480px\).*\.recovery-button/s);
    assert.match(app, /sdk\.recoveryActionForError\(e\)/);
    assert.match(app, /showRecovery\(e\)/);
    assert.match(app, /action==='SWITCH_NETWORK'.*connect\(walletProvider,true\)/);
    assert.match(app, /action==='REFRESH_QUOTE'.*quote\(\)/);
    assert.match(i18n, /refreshQuote: '최신 견적 다시 받기'/);
  });

  it("shows verified Best Execution Proof evidence and blocks invalid proof quotes", function () {
    assert.match(html, /id="proofStatus"/); assert.match(html, /id="proofId"/);
    assert.match(css, /\.proof-valid/); assert.match(css, /\.proof-invalid/);
    assert.match(app, /async function buildDisplayedProof\(plan,value,path,blockNumber\)/);
    assert.match(app, /sdk\.buildBestExecutionProof\(/); assert.match(app, /sdk\.verifyBestExecutionProof\(proof,ethers\)/);
    assert.match(app, /quoteSnapshot\.proofHash=proof\.proofHash/);
    assert.match(app, /displayedProof=proof/);
    assert.match(app, /sdk\.validateExecutionPlanProof\(displayedProof/);
    assert.match(app, /e\?\.message==='InvalidBestExecutionProof'\?t\('proofFailed'\)/);
    assert.match(i18n, /proofVerified: '검증 완료 · \{count\}개 후보'/);
  });

  it("builds every supported execution path without submitting it", function () {
    for (const method of ["swapExactNativeForToken", "swapExactTokenForNative", "swapOptimizedExactInput", "swapExactInput"])
      assert.match(app, new RegExp(`${method}\\.populateTransaction\\(`));
  });

  it("simulates and submits the exact same transaction request", function () {
    assert.match(app, /executionRpc\('call',\{\.\.\.transaction,from:account\}\)/);
    assert.match(app, /walletProvider\.request\(\{method:'eth_sendTransaction'/);
    assert.match(app, /const walletTransactionHash=response/);
    assert.match(app, /ethers\.isHexString\(hash,32\)/);
    assert.match(app, /provider\.waitForTransaction\(hash,confirmations,timeout\)/);
    assert.match(app, /executionTransaction=\{\.\.\.\(await buildExecutionTransaction\(/);
    assert.ok(app.indexOf("await simulateExecution(") < app.indexOf("await submitExecution("));
  });

  it("binds proof expiry, target, calldata, value, sender, and nonce before wallet submission", function () {
    assert.match(app, /deadline=displayedProof\.expiresAt/);
    assert.match(app, /const executionIntentFor=transaction=>sdk\.buildExecutionIntent\(displayedProof/);
    assert.match(app, /calldataHash:ethers\.keccak256\(transaction\.data\)/);
    assert.match(app, /pendingExecutionIntent=executionIntentFor\(transaction\)/);
    assert.match(app, /finalIntent\.intentHash\.toLowerCase\(\)!==pendingExecutionIntent\.intentHash\.toLowerCase\(\)/);
    assert.ok(app.indexOf("pendingExecutionIntent=executionIntentFor(transaction)") < app.indexOf("walletProvider.request({method:'eth_sendTransaction'"));
  });

  it("filters the token picker by symbol or name without changing configured tokens", function () {
    assert.match(app, /function tokenList\(query=''\)/);
    assert.match(app, /token\.symbol\.toLowerCase\(\)\.includes\(term\)/);
    assert.match(app, /token\.name\.toLowerCase\(\)\.includes\(term\)/);
    assert.match(app, /ui\.tokenSearch\.oninput=\(\)=>tokenList\(ui\.tokenSearch\.value\)/);
  });

  it("fails over read-only RPC calls without changing the wallet signer", function () {
    assert.match(app, /new ethers\.FallbackProvider\(cfg\.rpcUrls\.map/);
    assert.match(app, /new ethers\.FetchRequest\(url\)/);
    assert.match(app, /request\.timeout=Number\(cfg\.rpcTimeoutMs\|\|15000\)/);
    assert.match(app, /new ethers\.JsonRpcProvider\(request,cfg\.chainId,\{staticNetwork:true\}\)/);
    assert.match(app, /priority:index\+1,stallTimeout:2500,weight:1/);
    assert.match(app, /provider=createReadProvider\(\)/);
    assert.match(app, /walletRpcProvider=new ethers\.BrowserProvider\(target\)/);
    assert.match(app, /const executionProvider=\(\)=>walletRpcProvider\|\|provider/);
    assert.match(app, /async function executionRpc\(method,\.\.\.args\)/);
    assert.match(app, /return provider\[method\]\(\.\.\.args\)/);
  });

  it("retries deployment verification against each configured RPC endpoint", function () {
    assert.match(app, /async function verifyConfiguredDeployment\(\)/);
    assert.match(app, /for\(const url of cfg\.rpcUrls\)/);
    assert.match(app, /const verificationProvider=createRpcProvider\(url\)/);
    assert.match(app, /sdk\.verifyMinimalUiDeployment\(verificationProvider,cfg,ethers\)/);
    assert.match(app, /sdk\.verifyUiDeployment\(verificationProvider,cfg,ethers\)/);
    assert.match(app, /if\(configured\)\{await verifyConfiguredDeployment\(\);if\(requestVersion!==connectionVersion\)return;deploymentReady=true\}/);
  });

  it("rejects malformed and over-precision token amounts before wallet prompts", function () {
    assert.match(app, /const parseTradeAmount=/);
    assert.match(app, /parts\[1\]\?\.length>token\.decimals/);
    assert.match(app, /throw new Error\('InvalidAmount'\)/);
    assert.match(app, /try\{parseTradeAmount\(raw,tokenIn\)\}catch\{return status\(t\('invalidAmount'\),'error'\)\}/);
    assert.doesNotMatch(app, /ethers\.parseUnits\(raw,tokenIn\.decimals\)/);
  });

  it("blocks unsafe custom slippage before quoting or submitting", function () {
    assert.match(app, /value<0\.1\|\|value>5/);
    assert.match(app, /throw new Error\('InvalidSlippage'\)/);
    assert.match(app, /try\{validatedSlippage\(\)\}catch\{return status\(t\('invalidSlippage'\),'error'\)\}/);
    assert.doesNotMatch(app, /minimumAmountOut\([^\n]+ui\.slippage\.value/);
  });

  it("reserves live gas plus a buffer when MAX spends native BNB", function () {
    assert.match(app, /async function nativeMaxReserve\(\)/);
    assert.match(app, /BigInt\(cfg\.minimalRouterGasUnits\|\|180000\)\*gasPrice\*120n\/100n/);
    assert.match(app, /tokenIn\.address==='native'\?await nativeMaxReserve\(\):0n/);
    assert.match(app, /if\(b<=reserve\)return status\(t\('insufficientMaxGas'\),'error'\)/);
    assert.doesNotMatch(app, /ethers\.parseEther\('\.01'\)/);
  });

  it("shows a conservative numeric tBNB gas estimate in minimal mode", function () {
    assert.match(app, /async function reliableFeeData\(\)/);
    assert.match(app, /provider\.send\('eth_gasPrice',\[\]\)/);
    assert.match(app, /result=await minimalQuote\(value,path\);let gasPrice=0n/);
    assert.match(app, /try\{const feeData=await reliableFeeData\(\)/);
    assert.match(app, /BigInt\(cfg\.minimalRouterGasUnits\|\|180000\)\*gasPrice/);
    assert.match(app, /ethers\.formatEther\(gasWei\)/);
    assert.match(app, /\.toFixed\(6\)\} tBNB/);
    assert.doesNotMatch(app, /≈ 최소 Router 가스/);
  });

  it("revalidates a minimal testnet quote before execution and after token approval", function () {
    assert.match(app, /async function validatedMinimalExecutionPlan\(value,path\)/);
    assert.match(app, /sdk\.validateExecutionQuote\(quoteSnapshot/);
    assert.match(app, /async function freshExecutionPlan\(value,path\)/);
    assert.match(app, /let plan=await freshExecutionPlan\(value,path\)/);
    assert.match(app, /plan=await freshExecutionPlan\(value,path\)/);
    assert.match(app, /if\(!quoteNeedsRefresh\(e\)\)throw e/);
    assert.match(app, /await quote\(\);if\(!quoteSnapshot\)throw e;return validate\(\)/);
    assert.match(app, /if\(minimalMode\)\{const min=plan\.minimumOut/);
  });

  it("shows completion only after validating the mined transaction receipt", function () {
    const waitIndex = app.indexOf("const receipt=await waitForReceipt(tx)");
    const validateIndex = app.indexOf("sdk.validateSwapReceipt(receipt,tx.hash,ethers)", waitIndex);
    const completeIndex = app.indexOf("status(t('tradeComplete'", validateIndex);
    assert.ok(waitIndex >= 0 && waitIndex < validateIndex && validateIndex < completeIndex);
  });

  it("persists an unconfirmed swap and blocks accidental resubmission", function () {
    assert.match(app, /rememberPendingSwap\(tx\)/);
    assert.match(app, /if\(await blockIfPendingSwap\(\)\|\|await blockIfNetworkTransactionPending\(\)\)return/);
    assert.match(app, /canonicalRpc\('getTransactionReceipt',pending\.hash\)/);
    assert.match(app, /clearPendingSwap\(tradeAccount\)/);
    assert.match(app, /localStorage\.setItem\(pendingSwapKey\(account\)/);
  });

  it("blocks swaps when the network reports an earlier pending nonce", function () {
    assert.match(app, /canonicalRpc\('getTransactionCount',account,'latest'\)/);
    assert.match(app, /canonicalRpc\('getTransactionCount',account,'pending'\)/);
    assert.match(app, /async function canonicalRpc\(method,\.\.\.args\)\{try\{return await provider\[method\]/);
    assert.match(app, /pendingNonce>latestNonce/);
    assert.match(app, /blockIfPendingSwap\(\)\|\|await blockIfNetworkTransactionPending\(\)/);
    assert.match(app, /pendingCheckFailed/);
  });

  it("links submitted and pending transactions to the configured explorer", function () {
    assert.match(app, /cfg\.blockExplorerUrls\[0\].+\/tx\/\$\{hash\}/);
    assert.match(app, /link\.target='_blank'/);
    assert.match(app, /link\.rel='noopener noreferrer'/);
    assert.match(app, /viewTransaction/);
  });

  it("checks token input and native gas funds before simulation and submission", function () {
    assert.match(app, /async function validateFunds\(transaction,value\)/);
    assert.match(app, /executionRpc\('estimateGas',\{\.\.\.transaction,from:account\}\)/);
    assert.match(app, /sdk\.validateTransactionFunds\(\{nativeBalance,tokenBalance,amountIn:value,estimatedGas/);
    assert.ok(app.indexOf("await validateFunds(executionTransaction,value)") < app.indexOf("await simulateExecution(executionTransaction)"));
  });

  it("passes a buffered preflight gas limit to wallets that cannot estimate it", function () {
    assert.match(app, /return estimatedGas/);
    assert.match(app, /const estimatedGas=await validateFunds\(executionTransaction,value\)/);
    assert.match(app, /executionTransaction\.gasLimit=estimatedGas\*120n\/100n/);
    assert.match(app, /key==='gasLimit'\?'gas':key/);
  });

  it("uses exact token approvals and validates every approval receipt", function () {
    const approval=app.slice(app.indexOf("async function approveExact"),app.indexOf("const walletTransactionHash"));
    assert.match(approval,/async function approveExact\(token,spender,allowance,value,expectedAccount,checkRoute\)/);
    assert.match(approval,/for\(const amount of sdk\.exactApprovalAmounts\(allowance,value\)\)\{await checkRoute\(\);await validateWalletExecutionSession\(expectedAccount\)/);
    assert.match(approval,/sdk\.validateSwapReceipt\(receipt,tx\.hash,ethers\);const journal=await bsc97Recovery\(\);if\(journal&&\(await journal\.recover\(expectedAccount\)\)\?\.status!=='CONFIRMED'\)throw new Error\('ApprovalFinalityPending'\)/);
    assert.equal((app.match(/await approveExact\(token,spender,allowance,value,tradeAccount,checkRoute\)/g)||[]).length,2);
  });

  it("estimates funds and simulates each approval before asking the wallet to submit", function () {
    assert.match(app,/token\.approve\.populateTransaction\(spender,amount\)/);
    const approval=app.slice(app.indexOf("async function approveExact"),app.indexOf("async function submitExecution"));
    const sequence=[
      "await validateFunds(transaction,value)",
      "await simulateExecution(transaction)",
      "await validateWalletExecutionSession(expectedAccount)",
      "sdk.validatePendingNonce(nonce,await canonicalRpc('getTransactionCount',expectedAccount,'pending'))",
      "submitExecution(transaction,token.runner)"
    ];
    let position=0;
    for(const step of sequence){
      const found=approval.indexOf(step,position);
      assert.ok(found>=0,`Approval step missing or out of order: ${step}`);
      position=found+step.length;
    }
    assert.match(approval,/transaction\.gasLimit=estimatedGas\*120n\/100n/);
    assert.match(approval,/const tx=await submitExecution\(transaction,token\.runner\)/);
    assert.match(approval,/receipt=await waitForReceipt\(tx\)/);
  });

  it("blocks duplicate submissions and locks mutable trade controls in flight", function () {
    assert.match(app,/swapInFlight=false/);
    assert.match(app,/if\(swapInFlight\)return;swapInFlight=true;lockTradeControls\(true\)/);
    for(const control of["ui.amountIn","ui.slippage","ui.tokenInButton","ui.tokenOutButton","ui.flip","ui.max","ui.buy","ui.sell","ui.quick"])
      assert.match(app,new RegExp(control.replace(".","\\.")));
    assert.match(app,/finally\{swapInFlight=false;if\(quoteSnapshot&&Date\.now\(\)>=quoteExpiryAt\(\)\)expireQuoteDisplay\(\);lockTradeControls\(false\)\}/);
  });

  it("restores the pending guard before enabling trades after reconnect", function () {
    assert.match(app, /pendingGuardActive=false/);
    assert.match(app, /const disabled=v=>ui\.execute\.disabled=v/);
    assert.match(app, /const pendingBlocked=deploymentReady&&\(await blockIfPendingSwap\(\)\|\|await blockIfNetworkTransactionPending\(\)\)/);
    assert.match(app, /if\(!pendingBlocked\)quoteSoon\(\)/);
    assert.match(app, /pendingGuardActive=true;status\(t\('networkPendingTransaction'/);
    assert.match(app, /canonicalRpc\('getTransactionCount',account,'latest'\)/);
    assert.match(app, /canonicalRpc\('getTransactionCount',account,'pending'\)/);
  });

  it("offers an explicit pending-state recheck and retains the submit guard", function () {
    assert.match(app, /ui\.recovery\.onclick=async\(\)=>\{\s*if\(requestVersion!==connectionVersion\)return;\s*if\(await blockIfPendingSwap\(\)\|\|await blockIfNetworkTransactionPending\(\)\)return/);
    assert.match(app, /if\(await blockIfPendingSwap\(\)\|\|await blockIfNetworkTransactionPending\(\)\)return/);
    assert.match(app, /if\(!pendingGuardActive\)status\(t\('quoteReady'\),'success'\)/);
  });

  it("stops waiting after two minutes while preserving pending protection", function () {
    assert.match(app, /tx\.wait\(1,120000\)/);
    assert.match(app, /async function waitForReceipt\(tx\)/);
    assert.match(app, /code==='TIMEOUT'/);
    assert.match(app, /message\.includes\('wait for transaction timeout'\)/);
    assert.match(app, /const receipt=await waitForReceipt\(tx\)/);
    assert.match(app, /if\(!receipt\)\{status\(t\('transactionStillPending'\),'pending',tx\.hash\);return\}/);
    const timeoutIndex = app.indexOf("if(!receipt){status(t('transactionStillPending'");
    const clearIndex = app.indexOf("clearPendingSwap(tradeAccount)", timeoutIndex);
    assert.ok(timeoutIndex >= 0 && timeoutIndex < clearIndex);
  });

  it("clears a stale unconfirmed local record before checking the network pending nonce", function () {
    assert.match(app, /Date\.now\(\)-Number\(pending\.createdAt\|\|0\)>900000/);
    assert.match(app, /status\(t\('unpropagatedTransactionCleared'\)\)/);
    assert.match(app, /nonce:tx\.nonce/);
    assert.match(app, /blockIfPendingSwap\(\)\|\|await blockIfNetworkTransactionPending\(\)/);
  });

  it("pins the starting account, recipient, signer, and chain through execution", function () {
    assert.match(app,/const tradeAccount=account,tradeSigner=signer/);
    assert.match(app,/sdk\.validateExecutionSession\(expectedAccount,accounts,chainId,cfg\.chainIdHex,ethers\)/);
    assert.match(app,/buildExecutionTransaction\(plan,value,path,deadline,bps,tradeAccount\)/);
    assert.match(app,/submitExecution\(executionTransaction,tradeSigner\)/);
    assert.ok((app.match(/validateWalletExecutionSession\(tradeAccount\)/g)||[]).length>=3);
  });

  it("announces errors urgently without making normal status noisy", function () {
    assert.match(app, /const urgent=type==='error'/);
    assert.match(app, /setAttribute\('role',urgent\?'alert':'status'\)/);
    assert.match(app, /setAttribute\('aria-live',urgent\?'assertive':'polite'\)/);
  });

  it("announces status changes and exposes selected token accessibly", function () {
    assert.match(html, /id="statusBox" role="status" aria-live="polite" aria-atomic="true"/);
    assert.match(app, /setAttribute\('role','option'\)/);
    assert.match(app, /setAttribute\('aria-selected',String\(token===\(side==='in'\?tokenIn:tokenOut\)\)\)/);
  });

  it("shows tLQC on testnet while preserving the on-chain LQC symbol", function () {
    assert.match(config, /symbol: "BNB", displaySymbol: "tBNB"/);
    assert.match(config, /symbol: "LQC", displaySymbol: "tLQC"/);
    assert.match(app, /const displaySymbol=token=>token\.displaySymbol\|\|token\.symbol/);
    assert.match(app, /displaySymbol\(tokenIn\)/);
    assert.match(app, /displaySymbol\(tokenOut\)/);
    assert.match(html, />tLQC 매수</);
    assert.match(i18n, /buyLqc: 'tLQC 매수'/);
    assert.match(i18n, /buyLqc: 'Buy tLQC'/);
    assert.match(i18n, /marketDataUnavailable: '시장 데이터를 확인할 수 없습니다.'/);
    assert.match(html, /tBNB → tLQC/);
  });

  it("shows an accessible empty state for unmatched token searches", function () {
    assert.match(app, /if\(!options\.length\)/);
    assert.match(app, /empty\.className='token-empty'/);
    assert.match(app, /empty\.textContent=t\('noTokensFound'\)/);
    assert.match(app, /empty\.setAttribute\('role','status'\)/);
    assert.match(css, /\.token-empty\{/);
    assert.match(i18n, /noTokensFound: '등록된 토큰을 찾을 수 없습니다\.'/);
    assert.match(i18n, /noTokensFound: 'No listed tokens found\.'/);
  });

  it("labels configured allowlisted tokens as verified", function () {
    assert.match(app, /class="token-verified"/);
    assert.match(app, /t\('verifiedToken'\)/);
    assert.match(css, /\.token-verified\{/);
    assert.match(i18n, /verifiedToken: '검증됨'/);
    assert.match(i18n, /verifiedToken: 'Verified'/);
  });

  it("searches allowlisted tokens by contract address", function () {
    assert.match(app, /String\(token\.address\|\|''\)\.toLowerCase\(\)\.includes\(term\)/);
  });

  it("pins and revalidates the pending nonce for approvals and swaps", function () {
    assert.match(app,/canonicalRpc\('getTransactionCount',expectedAccount,'pending'\)/);
    assert.match(app,/canonicalRpc\('getTransactionCount',tradeAccount,'pending'\)/);
    assert.ok((app.match(/sdk\.validatePendingNonce\(nonce,await canonicalRpc\('getTransactionCount'/g)||[]).length>=2);
    assert.match(app,/executionTransaction=\{\.\.\.\(await buildExecutionTransaction\(.+\),nonce\}/);
  });
});

describe("DEX quote presentation with local DOM fixtures", function () {
  function fixture() {
    const elements = new Map();
    const timers = new Map();
    let timerId = 0;
    function getElementById(id) {
      if (!elements.has(id)) elements.set(id, {
        textContent: "previous", value: "", disabled: false,
        classList: { remove() {} }, dataset: {}, setAttribute() {},
      });
      return elements.get(id);
    }
    const context = vm.createContext({
      window: {
        LQC_FLOW_CONFIG: { tokens: [], deploymentMode: "minimal-testnet-smoke" },
        ethers: { isAddress: () => false },
        LQCRouterSDK: { isLatestQuote: (a, b) => a === b, recoveryActionForError: () => "REFRESH_QUOTE" },
        LQCI18N: { t: key => key },
      },
      document: { getElementById },
      setTimeout: (callback, delay) => (timers.set(++timerId, { callback, delay }), timerId),
      clearTimeout: id => timers.delete(id),
      Date: { now: () => 1000 },
    });
    const start = app.indexOf("  window.addEventListener('eip6963:announceProvider'");
    vm.runInContext(app.slice(0, start) + `
      globalThis.view = {
        quote, quoteSoon, clearWalletQuote, showQuotedPath,
        prime() {
          deploymentReady = true;
          quoteSnapshot = { quotedAt: 1000 };
          ui.amountOut.textContent = '42';
          ui.selectedPath.textContent = 'Previous route';
        },
      };
    })();`, context);
    return { view: context.view, getElementById, timers };
  }

  it("clears the previous amount and best route immediately when inputs change", async function () {
    const { view, getElementById: el, timers } = fixture();
    view.prime();
    view.quoteSoon();
    assert.equal(el("amountOut").textContent, "—");
    assert.equal(el("selectedPath").textContent, "—");
    assert.equal(el("executeButton").disabled, true);
    await [...timers.values()][0].callback();
    assert.equal(el("preflightState").textContent, "quoteMissing");
  });

  it("clears route and proof on network mismatch and ignores a queued quote", async function () {
    const { view, getElementById: el, timers } = fixture();
    view.prime();
    view.quoteSoon();
    const queued = [...timers.values()][0];
    view.clearWalletQuote("quoteWrongNetwork");
    await queued.callback();
    assert.equal(el("preflightState").textContent, "quoteWrongNetwork");
    assert.equal(el("proofId").textContent, "—");
    assert.equal(el("executeButton").disabled, true);
  });

  it("expires the displayed minimal quote at the configured validation boundary", function () {
    const { view, getElementById: el, timers } = fixture();
    view.prime();
    view.showQuotedPath();
    const expiry = [...timers.values()][0];
    assert.equal(expiry.delay, 300001);
    expiry.callback();
    assert.equal(el("amountOut").textContent, "—");
    assert.equal(el("preflightState").textContent, "quoteExpiredDisplay");
    assert.equal(el("recoveryButton").hidden, false);
    assert.equal(el("executeButton").disabled, true);
  });

  it("shows market-data absence without sample price or fabricated portfolio value", function () {
    assert.match(html, /data-i18n="marketDataUnavailable"/);
    assert.match(html, /id="amountOut">—<\/output>/);
    assert.doesNotMatch(html, /0\.091138|191\.39M|id="candles"/);
    assert.doesNotMatch(app, /\.091348/);
  });
});
