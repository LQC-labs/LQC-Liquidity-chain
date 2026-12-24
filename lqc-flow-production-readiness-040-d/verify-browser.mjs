import {spawn} from "node:child_process";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {once} from "node:events";
import {setTimeout as delay} from "node:timers/promises";
import {tmpdir} from "node:os";
import {extname, join, resolve} from "node:path";
import assert from "node:assert/strict";

const root = resolve(process.argv[2] ?? ".");
const evidenceFile = process.env.UI_TEST_RESULT ?? join(tmpdir(), "synthetic-ui-browser.json");
const executable = process.env.UI_CHROMIUM;
assert.ok(executable, "UI_CHROMIUM must point to the installed Chromium executable");

const assets = new Set([
  "dex/app/futures/account-engine.js",
  "dex/app/futures/market-data-adapter.js",
  "dex/app/futures/markets.js",
  "dex/app/futures/oracle-guard.js",
  "dex/app/futures/order-engine.js",
  "dex/app/futures/position-book.js",
  "dex/app/futures/position-engine.js",
  "dex/app/futures/risk-engine.js",
  "futures-ui-001/product/futures.css",
  "futures-ui-001/product/i18n.js",
  "futures-ui-001/product/locale-catalog.js",
  "futures-ui-001/product/spot-locale.css",
  "futures-ui-001/product/spot-theme.js",
  "futures-ui-001/product/spot-ui.css",
  "intent-solver-integration-001/intent-model.mjs",
  "launchpad-ui-001/workspace.css",
  "lending-ui-001/lending.css",
  "lending-ui-001/model.js",
  "lqc-creator-core-04-continuity-isolated.xxvvr0/app/reward-breakdown.mjs",
  "lqc-creator-space-06/app/workspace-preview.mjs",
  "lqc-flow-production-readiness-002-a/review.mjs",
  "lqc-flow-production-readiness-002/cost.mjs",
  "lqc-flow-production-readiness-002/oracle.mjs",
  "lqc-flow-production-readiness-003/oracle-panel.mjs",
  "lqc-flow-production-readiness-003/route-review.mjs",
  "lqc-flow-production-readiness-004/data-status.mjs",
  "lqc-flow-production-readiness-004/futures-price-review.mjs",
  "lqc-flow-production-readiness-005/lending-panel.mjs",
  "lqc-flow-production-readiness-005/lending-price-review.mjs",
  "lqc-flow-production-readiness-008/quote-binding/quote-cost.mjs",
  "lqc-flow-production-readiness-012/read-interface.mjs",
  "lqc-flow-production-readiness-025/snapshot.mjs",
  "lqc-flow-production-readiness-026/panel.mjs",
  "lqc-flow-production-readiness-038-a/fixtures/favicon.ico",
  "lqc-oracle-independence-001/rehearsal.mjs",
  "lqc-oracle-independence-002/observation.mjs",
  "one-account-ui-001/account-model.mjs",
  "one-account-ui-001/account.css",
  "one-account-ui-001/account.mjs",
  "one-account-ui-001/index.html",
  "one-account-ui-001/reward-model.mjs",
  "one-account-ui-001/services/embed.css",
  "one-account-ui-001/services/futures.html",
  "one-account-ui-001/services/futures.js",
  "one-account-ui-001/services/lending.html",
  "one-account-ui-001/services/lending.js",
  "one-account-ui-001/services/spot-synthetic.mjs",
  "one-account-ui-001/services/spot.html",
  "one-account-ui-001/services/workspace.html",
  "one-account-ui-001/services/workspace.mjs",
  "spot-ui-010-b/dex/app/spot-market-data.js",
  "spot-ui-010-f/dex/app/router-sdk.js",
  "spot-ui-010-f/dex/app/spot-chart.js",
  "spot-ui-010-f/dex/app/spot-market-fixture.js",
  "spot-ui-010-f/dex/app/spot-smart-route.js",
  "spot-ui-010-f/dex/app/styles.css"
]);
const favicon = "lqc-flow-production-readiness-038-a/fixtures/favicon.ico";
assets.add(favicon);
const types = {
  ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".ico": "image/x-icon",
};
const origin = "http://lqc-product.invalid";
const profile = await mkdtemp(join(tmpdir(), "lqc-synthetic-ui-"));
const browser = spawn(executable, [
  "--headless", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=0", "--disable-background-networking", "--disable-component-update",
  "--disable-sync", "--disable-extensions", "--disable-gpu", "--no-first-run",
  "--host-resolver-rules=MAP * ~NOTFOUND", "--user-data-dir=" + profile, "about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });
browser.stderr.on("data", (chunk) => process.stderr.write(chunk));

const jobs = new Map(), blocked = [], errors = [], missing = [];
let closed = false;
let shutdown;
const stop = (error) => {
  shutdown ??= error;
  for (const job of jobs.values()) {
    clearTimeout(job.timer);
    job.reject(shutdown);
  }
  jobs.clear();
};
browser.on("error", stop);
browser.on("close", (code, signal) => {
  closed = true;
  stop(new Error("Chromium closed: " + (code ?? signal)));
});
function browserEndpoint(content) {
  const [port, target] = content.trim().split(/\r?\n/);
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535 ||
      !/^\/devtools\/browser\/[0-9a-f-]+$/i.test(target)) {
    throw new Error("Invalid Chromium DevToolsActivePort file");
  }
  return "ws://127.0.0.1:" + port + target;
}

async function discoverEndpoint() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (shutdown) throw new Error("Chromium exited before DevTools became ready: " + shutdown.message);
    let content;
    try {
      content = await readFile(join(profile, "DevToolsActivePort"), "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (content?.trim().split(/\r?\n/).length >= 2) return browserEndpoint(content);
    await delay(100);
  }
  throw new Error("Chromium did not publish a loopback DevTools endpoint within 30s");
}

let socket, id = 0, fulfilled = 0, session;
async function connectBrowser() {
  const endpoint = await discoverEndpoint();
  socket = new WebSocket(endpoint);
  const signal = AbortSignal.timeout(8_000);
  try {
    await once(socket, "open", { signal });
  } catch (error) {
    throw new Error("Chromium DevTools WebSocket connection failed: " + error.message);
  }
  socket.addEventListener("message", ({ data }) => receive(JSON.parse(data)));
  socket.addEventListener("error", () => stop(new Error("Chromium DevTools WebSocket error")));
  socket.addEventListener("close", () => stop(new Error("Chromium DevTools WebSocket closed")));
}

function call(method, params = {}, sessionId = session) {
  if (shutdown) return Promise.reject(shutdown);
  const key = ++id;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      jobs.delete(key);
      reject(new Error("CDP timeout: " + method));
    }, 12_000);
    jobs.set(key, { resolve, reject, timer });
    try {
      socket.send(JSON.stringify({ id: key, method, params, sessionId }));
    } catch (error) {
      stop(error);
    }
  });
}

function receive(msg) {
    if(msg.id&&jobs.has(msg.id)){
      const job=jobs.get(msg.id);jobs.delete(msg.id);clearTimeout(job.timer);
      if(msg.error)job.reject(new Error(msg.error.message));else job.resolve(msg.result);
    }
    if(msg.method==="Runtime.exceptionThrown")errors.push(msg.params.exceptionDetails.text);
    if(msg.method==="Fetch.requestPaused") void (async () => {
      const {request,requestId}=msg.params;
      if(new URL(request.url).origin===origin){
        fulfilled++;
        const pathname = new URL(request.url).pathname;
        const asset = pathname === "/favicon.ico" ? favicon : pathname.slice(1);
        const type = assets.has(asset) ? types[extname(asset)] : undefined;
        const file = type ? await readFile(join(root, asset)).then(bytes => [type, bytes], () => null) : null;
        if(!file) missing.push(request.url);
        const response = file
          ? {responseCode:200,responseHeaders:[{name:"Content-Type",value:file[0]}],body:file[1].toString("base64")}
          : {responseCode:404};
        call("Fetch.fulfillRequest",{requestId,...response},msg.sessionId).catch(e=>errors.push(e.message));
      }else{
        blocked.push(request.url);
        call("Fetch.failRequest",{requestId,errorReason:"BlockedByClient"},msg.sessionId).catch(e=>errors.push(e.message));
      }
    })().catch(error => errors.push(error.message));
}
async function evaluate(expression){
  const result=await call("Runtime.evaluate",{expression,awaitPromise:true,returnByValue:true});
  if(result.exceptionDetails)throw new Error(result.exceptionDetails.exception?.description??result.exceptionDetails.text);
  return result.result.value;
}
async function waitFor(expression){
  for(let attempt=0;attempt<100;attempt++){
    if(await evaluate(expression))return;
    await new Promise(resolve=>setTimeout(resolve,30));
  }
  throw new Error("Document did not reach capture condition");
}
async function navigate(file, condition) {
  await call("Page.navigate",{url:origin+"/"+file});
  await waitFor(condition);
}
async function language(id) {
  await evaluate(`(() => {
    const select=document.querySelector("#languageSelect");
    select.value=${JSON.stringify(id)};
    select.dispatchEvent(new Event("change"));
  })()`);
}
async function theme(name) {
  if(await evaluate('document.documentElement.dataset.spotTheme')!==name)
    await evaluate('document.querySelector("#spotTheme").click()');
  await waitFor(`document.documentElement.dataset.spotTheme===${JSON.stringify(name)}`);
  assert.equal(await evaluate('document.documentElement.dataset.spotTheme'),name);
}
const viewport = (width,height=900) => call("Emulation.setDeviceMetricsOverride",{width,height,deviceScaleFactor:1,mobile:false});
const cases = [];
async function check(name, test) {
  try {
    await test();
    cases.push({name,result:"PASS"});
  } catch(error) {
    cases.push({name,result:"FAIL",message:error.message});
  }
}


const text = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).textContent.replace(/[\u2066-\u2069]/g,'')`);
const open = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).open`);
const visible='document.querySelector("#workspace iframe:not([hidden])")';
async function go(view){
  await press(`[data-view="${view}"]`);
  await waitFor(`document.querySelector('[data-view="${view}"]').getAttribute('aria-current')==='page'`);
}
async function inFrame(code) {
  return evaluate(`(()=>{const d=${visible}?.contentDocument;return d?(${code}):false})()`);
}
async function frameReady(selector) {
  await waitFor(`${visible}?.contentDocument.querySelector(${JSON.stringify(selector)})`);
}
async function chooseAccount(id){
  await evaluate(`(()=>{const el=document.getElementById('accountSelect');el.value='${id}';el.dispatchEvent(new Event('change'))})()`);
}
const press = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
const measure = () => evaluate(`({
  width:innerWidth, viewport:document.documentElement.clientWidth,
  content:document.documentElement.scrollWidth, theme:document.documentElement.dataset.spotTheme
})`);

try {
  await connectBrowser();
  const version = await call("Browser.getVersion");
  console.log("DevTools ready:", version.product, "protocol", version.protocolVersion);
  const {targetId}=await call("Target.createTarget",{url:"about:blank"});
  ({sessionId:session}=await call("Target.attachToTarget",{targetId,flatten:true}));
  for(const domain of ['Page','Runtime'])await call(domain+'.enable');
  await call("Fetch.enable",{patterns:["http","https","ws","wss"].map(protocol=>({urlPattern:protocol+"://*"}))});
  await call("Page.addScriptToEvaluateOnNewDocument",{source:`
    Object.defineProperty(window,"ethereum",{get(){throw new Error("Unexpected wallet access");}});
    window.addEventListener("eip6963:requestProvider",()=>{throw new Error("Unexpected wallet discovery");});
  `});
  await viewport(1280,960);
  await navigate('one-account-ui-001/index.html','document.querySelectorAll("#walletRows article").length===3');
  await language('ko');
  await check('Wallet and Portfolio isolate partitions and exclude rewards',async()=>{
    assert.match(await text('#walletRows [data-balance="spot:LQC"]'),/20 tLQC/);
    assert.equal(await evaluate('document.querySelectorAll("#walletRows [data-balance]").length'),8);
    await go('portfolio');
    assert.equal(await evaluate('document.querySelectorAll("#portfolioRows [data-bucket]").length'),5);
    assert.equal(await evaluate('document.querySelectorAll("#portfolioRows [data-balance]").length'),15);
    assert.doesNotMatch(await text('#portfolioRows'),/105 tLQC|120 tLQC/);
    assert.match(await text('#portfolio [data-bucket="debt"]'),/300 USDT.*400 USDC/s);
    assert.equal(await evaluate('Array.from(document.querySelectorAll("#valuationRows dd"), node => node.textContent).every(value => value === "미확인")'),true);
    assert.match(await text('#rewardRows'),/48 tLQC.*120 tLQC.*80 tLQC/s);
    await chooseAccount('beta');
    assert.match(await text('#portfolioRows [data-balance="spot:LQC"]'),/50 tLQC/);
    assert.match(await text('#portfolio [data-bucket="debt"]'),/600 USDT.*800 USDC/s);
    await chooseAccount('alpha');
  });
  await check('Spot entry uses selected account, existing chart and execution guard',async()=>{
    await go('spot');
    await waitFor(`${visible}?.contentDocument.querySelector("#chartStatus")?.dataset.state==="ready"`);
    assert.equal(await inFrame('d.querySelector("#executeButton").disabled'),true);
    const first=await inFrame('d.querySelector("#balanceIn").textContent');
    await chooseAccount('beta');
    await waitFor(`${visible}?.contentDocument.querySelector("#chartStatus")?.dataset.state==="ready"`);
    assert.notEqual(await inFrame('d.querySelector("#balanceIn").textContent'),first);
    await chooseAccount('alpha');
  });
  await check('Futures reservation updates Portfolio and is isolated across accounts',async()=>{
    await go('futures');
    await waitFor(`${visible}?.contentDocument.querySelectorAll("#chart rect").length===80`);
    await inFrame('d.querySelector("#review").click()');
    await inFrame('d.querySelector("#confirm").click()');
    assert.match(await inFrame('d.querySelector("#positions").textContent'),/LONG/);
    await go('portfolio');
    await waitFor('document.querySelector("#portfolioRows [data-balance=\'futures:margin\']").textContent.includes("1.854")');
    assert.match(await text('#portfolioRows [data-balance="futures:cash"]'),/99,998\.146 USDT/);
    await chooseAccount('beta');
    assert.match(await text('#portfolioRows [data-balance="futures:margin"]'),/0 USDT/);
    await go('futures');
    await waitFor(`${visible}?.contentDocument.querySelectorAll("#chart rect").length===80`);
    assert.doesNotMatch(await inFrame('d.querySelector("#positions").textContent'),/LONG/);
    await chooseAccount('alpha');
    assert.match(await inFrame('d.querySelector("#positions").textContent'),/LONG/);
  });
  await check('Lending repayment publishes debt and available balances only to the selected account',async()=>{
    await go('lending');
    await waitFor(`${visible}?.contentDocument.querySelectorAll("[data-market]").length===2`);
    await inFrame('d.querySelector("[data-action=repay]").click()');
    await inFrame('d.querySelector("#repayAll").click()');
    await inFrame('d.querySelector("#confirm").click()');
    assert.match(await inFrame('d.querySelector("#healthInfo").textContent'),/미상환 대출 없음/);
    await go('portfolio');
    await waitFor('document.querySelector("#portfolioRows [data-balance=\'wbnb-usdt:debt\']").textContent.includes("0")');
    assert.match(await text('#portfolioRows [data-balance="wbnb-usdt:debt"]'),/0 USDT/);
    assert.match(await text('#portfolioRows [data-balance="wbnb-usdt:wallet"]'),/9,700 USDT/);
  });
  await check('Launchpad, Creator and Space retain account-scoped selection and rewards',async()=>{
    await go('launchpad');
    await waitFor(`${visible}?.contentDocument.querySelectorAll("[data-project]").length===3`);
    assert.equal(await inFrame('d.querySelector("#projectTitle").textContent'),'Atlas Research');
    await inFrame('d.querySelector("[data-project=studio]").click()');
    await go('creator');
    await waitFor(`!${visible}?.contentDocument.querySelector("#creator").hidden`);
    assert.match(await inFrame('d.querySelector("#creatorTotals").textContent'),/48 tLQC.*80 tLQC/s);
    await go('space');
    await waitFor(`!${visible}?.contentDocument.querySelector("#space").hidden`);
    assert.equal(await inFrame('d.querySelector("#spaceSelect").value'),'1');
    await chooseAccount('beta');
    await waitFor(`${visible}?.contentDocument.querySelector("#spaceSelect")?.value==="2"`);
    await go('creator');
    await waitFor(`!${visible}?.contentDocument.querySelector("#creator").hidden`);
    assert.match(await inFrame('d.querySelector("#creatorTotals").textContent'),/0 tLQC.*0 tLQC.*25 tLQC/s);
    await chooseAccount('alpha');
    await go('launchpad');
    await waitFor(`!${visible}?.contentDocument.querySelector("#launchpad").hidden`);
    assert.equal(await inFrame('d.querySelector("#projectTitle").textContent'),'Mint Studio');

  });
  for(const [width,mode] of [[1280,'light'],[1280,'dark'],[390,'light'],[390,'dark']]){
    await check(`Account layout ${width} ${mode}`,async()=>{
      await viewport(width,width===1280?960:900);
      await theme(mode);
      for(const view of ['wallet','portfolio']){
        await go(view);
        await evaluate('scrollTo(0,0)');
        const layout=await measure();
        assert.equal(layout.theme,mode);
        assert.ok(layout.content<=layout.viewport,JSON.stringify(layout));

      }
    });
  }
  await check('Shared 21-locale selection and theme propagate to service frames',async()=>{
    assert.equal(await evaluate('document.querySelector("#languageSelect").options.length'),22);
    await language('ar');
    await go('futures');
    assert.equal(await inFrame('d.documentElement.dir'),'rtl');
    assert.equal(await inFrame('d.documentElement.dataset.spotTheme'),'dark');
    assert.equal(await inFrame('d.querySelector("#orderTitle").textContent'),'Order');
    await language('ko');
  });
  await check('No outside requests, missing local assets or page exceptions',async()=>{
    const iconSize = await evaluate(`(async () => {
      const icon = new Image();
      icon.src = '/favicon.ico';
      await icon.decode();
      return [icon.naturalWidth, icon.naturalHeight];
    })()`);
    assert.deepEqual(iconSize, [16, 16], "Local favicon must decode as a 16 × 16 icon");
    assert.deepEqual(blocked,[]);
    assert.deepEqual(missing,[]);
    assert.deepEqual(errors,[]);
  });
} catch (error) {
  errors.push(error.message);
} finally {
  socket?.close();
  if (!closed) {
    const done = once(browser, "close").catch(() => {});
    browser.kill();
    await done;
  }
  await rm(profile, { recursive: true, force: true });
  const passed = cases.filter((row) => row.result === "PASS").length;
  const failed = cases.filter((row) => row.result === "FAIL").length;
  const skipped = 11 - cases.length;
  await writeFile(evidenceFile, JSON.stringify({ fulfilled, blocked, errors, missing, cases, passed, failed, skipped }, null, 2) + "\n");
  for (const row of cases) console.log(row.result, row.name, row.message ?? "");
  for (const error of errors) console.error(error);
  console.log(`${passed} PASS / ${failed} FAIL / ${skipped} SKIP`);
  if (passed !== 11 || failed || skipped || errors.length) process.exitCode = 1;
}
