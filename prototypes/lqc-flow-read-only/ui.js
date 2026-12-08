(() => {
  "use strict";
  const data = window.LQC_DISPLAY_ADAPTER.adapt(window.LQC_FIXTURES);
  const copy = {
    relationUnknown:["중복 여부 확인 불가","Holding relationship unverified"],
    includedReserve:["가용 구획에 포함된 예약","Reservation already included"],
    containsReserve:["가용 · 예약분 포함","Available · includes reservation"],
    rewardEntry:["보상 내역","Reward history"],
    walletNav:["지갑","Wallet"], accountLink:["One LQC Account 보기","View One LQC Account"],
    skip:["본문으로 건너뛰기","Skip to content"],
    subtitle:["지갑과 서비스 자산을 한곳에서 검토하세요.","Review wallet balances and service assets in one place."],
    synthetic:["합성 데이터 · 읽기 전용","Synthetic data · Read only"],
    summary:["자산 요약","Portfolio summary"],
    total:["총자산","Total assets"], net:["순자산","Net assets"], debt:["총부채","Total debt"],
    assets:["자산 구성","Asset allocation"], sampleChain:["예시 네트워크 · BSC97","Sample network · BSC97"],
    wallet:["연결 지갑 예시","Connected wallet example"], account:["Smart Account 예시","Smart Account example"],
    liabilities:["Lending 부채","Lending debt"],
    available:["가용","Available"], reserved:["예약","Reserved"], collateral:["Lending 담보","Lending collateral"],
    margin:["Futures 가용 증거금","Futures available margin"], review:["거래 검토","Transaction review"],
    serviceNav:["거래 서비스","Trading services"], statusExample:["상태 예시","Example status"],
    footnote:["이 화면은 합성 데이터만 사용하며 지갑에 연결하지 않습니다.","This prototype uses synthetic data and does not connect to a wallet."],
    sampleQuote:["합성 견적","Synthetic quote"], expected:["예상 교환 수령량","Expected swap output"],
    minimum:["최소 수령량","Minimum output"], slippage:["슬리피지 허용치","Slippage tolerance"],
    fee:["DEX 수수료 · 견적에 포함","DEX fee · included in quote"], gas:["예상 네트워크 가스","Estimated network gas"],
    unknown:["확인 불가","Unavailable"], deposit:["교환 후 예치 예정","Planned deposit after swap"],
    remainder:["교환 후 예상 잔여량","Estimated amount left after swap"],
    market:["시장","Market"], lendingBalance:["현재 담보","Current collateral"], loan:["대출 잔액","Outstanding loan"],
    repayPreview:["상환 예정 예시","Example repayment"], credit:["현재 가용 증거금","Available margin"],
    position:["포지션 규모 예시","Example position size"], pnl:["미실현 손익","Unrealized P&L"],
    risk:["위험 수준 예시","Example risk level"], moderate:["중간","Moderate"],
    swap:["Swap 실행","Execute swap"], lendingDeposit:["담보 예치","Deposit collateral"], borrow:["대출 실행","Borrow"],
    repay:["상환 실행","Repay"], futuresDeposit:["증거금 예치","Deposit margin"],
    open:["포지션 개설","Open position"], increase:["포지션 증가","Increase position"], liquidate:["청산 실행","Liquidate"],
    disabled:["읽기 전용 예시에서 실행할 수 없습니다.","Execution is disabled in this read-only example."],
    futureBlock:["Oracle 검증 대기 · 증거금 통합 경로 미지원","Oracle verification pending · integrated margin route unsupported"],
    lendingBlock:["교환 후 담보 예치 통합 경로 미지원","Integrated swap and collateral deposit is unsupported"],
    dexBlock:["합성 견적 전용 · Swap 실행 미지원","Synthetic quote only · swap execution unsupported"]
  };
  const states = {
    ready: { kind:"info", label:["거래 준비","Ready"], detail:["수량과 비용을 검토할 수 있는 예시입니다.","Example with amounts and costs ready for review."] },
    approval: { kind:"warn", label:["승인 대기","Awaiting approval"], detail:["지갑 승인을 기다리는 상태의 예시입니다.","Example awaiting wallet approval."] },
    processing: { kind:"warn", label:["처리 중","Processing"], detail:["제출 이후 결과를 기다리는 상태의 예시입니다.","Example waiting for a result after submission."] },
    completed: { kind:"info", label:["완료 · 합성 예시","Completed · synthetic example"], detail:["완료 화면의 예시이며 실제 거래 기록은 없습니다.","Example completion screen. No on-chain transaction exists."] },
    failed: { kind:"error", label:["실패","Failed"], detail:["견적 만료 실패 예시입니다. 자산 변동은 없습니다.","Example of an expired quote. No assets changed."] },
    unavailable: { kind:"warn", label:["서비스 이용 불가","Service unavailable"], detail:null }
  };
  const root = document.documentElement;
  const get = id => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const readLocale = () => {
    try { return localStorage.getItem("lqc-flow-locale"); } catch { return null; }
  };
  const localeOverride = params.get("lang");
  let language = ["ko","en"].includes(localeOverride) ? localeOverride : readLocale()==="en" ? "en" : "ko";
  let service = ["dex", "lending", "futures"].includes(params.get("service")) ? params.get("service") : "dex";
  let state = "unavailable";
  const serviceRoute = {markets:"dex",lending:"lending",futures:"futures"};
  const menu = [
    ["markets","마켓","Markets"],["preflight","사전검증","Preflight"],["futures","선물","Futures"],
    ["lending","대출","Lending"],["wallet","지갑","Wallet"],["portfolio","포트폴리오","Portfolio"],
    ["launchpad","런치패드","Launchpad"],["creator","Creator","Creator"],["space","Space","Space"]
  ];
  const supported = new Set(["markets","futures","lending","wallet","portfolio","launchpad","creator","space"]);
  const ecosystem = new Set(["launchpad","creator","space"]);
  const lang = () => language === "ko" ? 0 : 1;
  const t = key => copy[key][lang()];
  const locale = () => language === "ko" ? "ko-KR" : "en-US";
  const number = (n, options = {}) => new Intl.NumberFormat(locale(), { maximumFractionDigits:8, ...options }).format(n);
  function money(cents) {
    if (cents === null) return t("unknown");
    const exact = cents;
    const magnitude = exact < 0n ? -exact : exact;
    const value = (exact < 0n ? "-" : "") + (magnitude / 100n) + "." +
      String(magnitude % 100n).padStart(2, "0");
    return number(value, {style:"currency", currency:"USD"});
  }

  function quantity(amount) {
    const value = String(amount);
    const fractionalDigits = value.match(/^[+-]?\d+\.(\d+)$/)?.[1].length ?? 0;
    return number(value, {minimumFractionDigits:fractionalDigits, maximumFractionDigits:100});
  }

  const qty = (amount, token) => amount == null ? t("unknown") : quantity(amount) + " " + token;

  function el(tag, text, className) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function renderAssets() {
    const holdings = data.assets;
    const sum = window.LQC_DISPLAY_ADAPTER.total;
    const heading = el("h2", t("summary"));
    heading.id = "summary-heading";
    const metrics = el("dl", undefined, "metrics");
    for (const [name, value] of [["net", data.totals.net], ["total", data.totals.gross], ["debt", data.totals.debt]]) {
      const row = el("div");
      const amount = el("dd", money(value));
      amount.dataset.metric = name;
      row.append(el("dt", t(name)), amount);
      metrics.append(row);
    }
    get("summary").replaceChildren(heading, metrics);
    const groups = [
      ["wallet", data.wallet, holdings.filter(row => row.holder === "wallet")],
      ["account", data.account, holdings.filter(row => row.holder === "account")],
      ["liabilities", "", data.debt]
    ];
    const container = get("asset-list");
    container.replaceChildren();
    for (const [name, identifier, rows] of groups) {
      const header = el("div", undefined, "group-heading");
      const title = el("div");
      title.append(el("h3", t(name)));
      if (identifier) title.append(el("small", identifier, "muted"));
      header.append(title, el("strong", money(sum(rows))));
      container.append(header);
      for (const row of rows) {
        const item = el("div", undefined, "asset-row");
        const label = el("div", undefined, "asset-name");
        const mark = el("span", row.asset.slice(0,1), "asset-mark");
        mark.setAttribute("aria-hidden", "true");
        const name = el("div");
        const bucket = row.relationship==="included" ? "includedReserve" : row.relationship==="contains" ? "containsReserve" :
          row.bucket==="debt" ? "liabilities" : row.bucket;
        name.append(el("strong",row.asset),el("small",t(bucket)));
        if (row.relationship==="unknown") name.append(el("small",t("relationUnknown")));
        label.append(mark, name);
        const amount = el("div", undefined, "asset-value");
        const holding = el("strong");
        if (row.quantity == null) {
          holding.textContent = t("unknown");
        } else {
          const length = quantity(row.quantity).length;
          holding.append(el("span",quantity(row.quantity),length>24 ? "asset-quantity long-quantity" : "asset-quantity")," ",el("span",row.asset));
        }
        amount.append(holding,el("small",money(row.relationship==="unknown" ? null : row.usdCents)));
        if (row.quantity!==null && quantity(row.quantity).length>24) amount.append(window.LQC_QUANTITY_DETAILS(row.quantity,language));
        item.append(label, amount);
        container.append(item);
      }
    }
  }

  function renderStatus() {
    const model = states[state];
    const output = get("status");
    output.dataset.kind = model.kind;
    output.dataset.state = state;
    output.replaceChildren(el("strong", model.label[lang()]),
      el("p", model.detail ? model.detail[lang()] : t(service === "dex" ? "dexBlock" : service === "lending" ? "lendingBlock" : "futureBlock")));
  }

  function renderService() {
    document.querySelectorAll("[data-service]").forEach(button => button.setAttribute("aria-pressed", String(service === button.dataset.service)));
    const q = data.quote;
    const card = el("div", undefined, "quote-card");
    const pair = el("div", undefined, "token-pair");
    pair.append(el("strong", qty(q.amountIn,q.tokenIn)), el("span","→"), el("strong",qty(q.expected,q.tokenOut)));
    card.append(el("p",t("sampleQuote"),"muted"), pair);
    const common = [
      ["expected",qty(q.expected,q.tokenOut)],["minimum",qty(q.minimum,q.tokenOut)],
      ["slippage",quantity(q.slippage) + "%"],["fee",qty(q.fee,q.tokenOut)]
    ];
    const deposit = [["deposit",qty(q.deposit,q.tokenOut)],["remainder",qty(q.remainder,q.tokenOut)]];
    let details = [];
    let actions = ["swap"];
    if (service === "lending") {
      const l = data.lending;
      details = [["market",l.market],["lendingBalance",qty(l.collateral,l.collateralAsset)],
        ["loan",qty(l.debt,"USDC")],["repayPreview",qty(l.repayment,"USDC")],...deposit];
      actions = ["lendingDeposit","borrow","repay"];
    } else if (service === "futures") {
      const f = data.futures;
      details = [["market",f.market],["credit",qty(f.margin,f.marginAsset)],["position",qty(f.position,"USDC")],
        ["pnl",qty(f.pnl,"USDC")],["risk",t(f.risk)],...deposit];
      actions = ["futuresDeposit","open","increase","liquidate"];
    }
    const gas = service === "dex" ? q.gas : service === "lending" ? q.lendingGas : q.futuresGas;
    const facts = el("dl", undefined, "facts");
    for (const [label,value] of [...details,...common,["gas",qty(gas,"tBNB")]]) {
      const row = el("div");
      row.dataset.field = label;
      row.append(el("dt",t(label)),el("dd",value));
      facts.append(row);
    }
    const lqusd = el("a","LQUSD","scope");
    lqusd.href="lqusd.html?service="+service;
    const gasless = el("a","Gasless","scope");
    gasless.href="gasless.html?service="+service;
    get("review-details").replaceChildren(card,facts,lqusd,gasless);
    get("actions").replaceChildren(...actions.map(key => {
      const button = el("button",t(key));
      button.type = "button";
      button.disabled = true;
      button.title = t("disabled");
      return button;
    }));
    renderStatus();
  }

  function render() {
    root.lang = language;
    const active = location.hash.slice(1);
    get("wallet-menu").replaceChildren(...menu.map(([key,ko,en])=>{
      const item=el(supported.has(key)?"a":"span",language==="ko"?ko:en);
      if(supported.has(key)) item.href=ecosystem.has(key)?"ecosystem.html?view="+key:"#"+key;
      else item.setAttribute("aria-disabled","true");
      if(active===key || ((!active||active==="account")&&key==="wallet")) item.setAttribute("aria-current","location");
      return item;
    }));
    get("language").textContent = language === "ko" ? "English" : "한국어";
    get("language").lang = language === "ko" ? "en" : "ko";
    get("services").setAttribute("aria-label",t("serviceNav"));
    document.querySelectorAll("[data-copy]").forEach(node => node.textContent = t(node.dataset.copy));
    get("state").replaceChildren(...Object.entries(states).map(([key,value]) => {
      const option = el("option",value.label[lang()]);
      option.value = key;
      return option;
    }));
    get("state").value = state;
    renderAssets();
    renderService();
    window.dispatchEvent(new Event("lqc:localechange"));
  }
  get("language").addEventListener("click",() => {
    language = language === "ko" ? "en" : "ko";
    try { localStorage.setItem("lqc-flow-locale",language); } catch { /* Embedded wallet storage can be unavailable. */ }
    render();
  });
  function syncRoute() {
    const route=location.hash.slice(1);
    if(Object.hasOwn(serviceRoute,route)) {
      service=serviceRoute[route]; state="unavailable";
    }
    render();
    if(route==="account" || route==="portfolio") get("account").focus();
    if(Object.hasOwn(serviceRoute,route)) get("review-heading").focus();
  }
  window.addEventListener("hashchange",syncRoute);
  get("state").addEventListener("change",event => { state = event.target.value; renderStatus(); });
  get("services").addEventListener("click",event => {
    const control = event.target.closest("[data-service]");
    if (!control) return;
    service = control.dataset.service;
    state = "unavailable";
    get("state").value = state;
    renderService();
  });
  syncRoute();
})();
