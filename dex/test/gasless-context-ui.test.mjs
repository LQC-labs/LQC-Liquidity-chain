import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const app = fs.readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const panelSource = fs.readFileSync(new URL("../../assets/gasless-costs.mjs", import.meta.url), "utf8");
const wallet = "0x" + "12".repeat(20);
const token = { address: "0x" + "34".repeat(20) };
const proof = "0x" + "56".repeat(32);

function fixture({dispatch=true, custom=true} = {}) {
  const elements = new Map(), events = [], listeners = new Map();
  const element = () => ({
    textContent: "", value: "", disabled: false, dataset: {}, style: {}, children: [],
    classList: {remove() {}}, append(...rows) { this.children.push(...rows); },
    replaceChildren(...rows) { this.children=rows; }, setAttribute() {}, hasAttribute() { return false; },
  });
  const document = {
    documentElement: {lang:"en"}, querySelector: () => null, createElement: element,
    getElementById(id) {
      if(!elements.has(id))elements.set(id,element());
      return elements.get(id);
    },
  };
  const window = {
    LQC_FLOW_CONFIG:{tokens:[],deploymentMode:"minimal-testnet-smoke",chainId:97,chainIdHex:"0x61"},
    ethers:{isAddress:value=>typeof value==="string"&&/^0x[0-9a-f]{40}$/i.test(value)},
    LQCRouterSDK:{isLatestQuote:(a,b)=>a===b},
    LQCI18N:{t:key=>key},
    addEventListener(type,handler) {
      if(!listeners.has(type))listeners.set(type,[]);
      listeners.get(type).push(handler);
    },
  };
  if(dispatch)window.dispatchEvent=event=>{
    events.push(event);
    for(const listener of listeners.get(event.type)??[])listener(event);
  };
  const Event=class {
    constructor(type, options){this.type=type;this.detail=options?.detail;}
  };
  const context=vm.createContext({window,document,clearTimeout,setTimeout,Event,...(custom?{CustomEvent:Event}:{})});
  const end=app.indexOf("  window.addEventListener('eip6963:announceProvider'");
  assert.ok(end>0);
  vm.runInContext(app.slice(0,end)+`
    globalThis.view={
      publishGaslessContext,clearWalletQuote,quoteSoon,
      set(input,output,scope){
        tokenIn=input; tokenOut=output; gaslessWallet=scope;
        displayedProof={proofHash:"${proof}"};
        ui.amountIn.value="1"; ui.slippage.value="0.5";
      },
      proof(){return displayedProof;}
    };
  })();`,context);
  return {view:context.view,events,window,document,context,element};
}

describe("Gasless DEX context initialization", function () {
  it("invalidates missing input or output token without a partially populated context", function () {
    const {view,events}=fixture();
    for(const pair of [[undefined,token],[token,undefined],[{},token]]){
      view.set(...pair,{wallet,chainId:97});
      view.publishGaslessContext();
    }
    assert.equal(events.length,3);
    assert.ok(events.every(event=>event.type==="lqc:gasless-context"&&event.detail===undefined));
  });

  it("does not publish incomplete wallet or mismatched network as supported context", function () {
    const {view,events}=fixture();
    for(const scope of [undefined,{wallet:"invalid",chainId:97},{wallet,chainId:1}]){
      view.set({address:"native"},token,scope);
      view.publishGaslessContext();
    }
    assert.ok(events.every(event=>event.detail===undefined));
    view.set({address:"native"},token,{wallet,chainId:"0x61"});
    view.publishGaslessContext();
    assert.equal(events.at(-1).detail.wallet,wallet);
    assert.deepEqual(JSON.parse(events.at(-1).detail.trade),["native",token.address,"1","0.5",proof]);
  });

  it("does not require CustomEvent or dispatchEvent for quote invalidation", function () {
    for(const [custom,dispatch] of [[false,true],[true,false]]){
      const {view,events,document}=fixture({custom,dispatch});
      view.set(undefined,token,{wallet,chainId:97});
      assert.doesNotThrow(()=>view.quoteSoon());
      view.clearWalletQuote("quoteWrongNetwork");
      assert.equal(document.getElementById("proofId").textContent,"—");
      assert.equal(events.length,0);
    }
  });

  it("removes the old proof and discards a late cost response after network invalidation", async function () {
    const {view,events,window,context,element}=fixture();
    const status=element(), facts=element(), panel=element();
    panel.querySelector=selector=>selector==="[data-fee-status]"?status:facts;
    vm.runInContext(panelSource.replace(/^export function /gm,"function ")+
      "\nglobalThis.panelApi={mountGaslessCosts,setSyntheticGaslessReader};",context);
    let scope, resolvePrevious;
    const response=new Promise(resolve=>{resolvePrevious=resolve;});
    window.addEventListener("lqc:gasless-context",event=>{scope=event.detail;});
    context.panelApi.setSyntheticGaslessReader(()=>response);
    context.panelApi.mountGaslessCosts(panel,()=>scope,"lqc:gasless-context");
    view.set({address:"native"},token,{wallet,chainId:97});
    view.publishGaslessContext();
    assert.equal(status.dataset.state,"loading");
    view.clearWalletQuote("quoteWrongNetwork");
    assert.equal(view.proof(),null);
    assert.equal(events.at(-1).detail,undefined);
    resolvePrevious({source:"SYNTHETIC",support:"reviewable"});
    await response;
    assert.equal(status.dataset.state,"disconnected");
    assert.ok(!status.textContent.includes("Synthetic"));
  });
});
