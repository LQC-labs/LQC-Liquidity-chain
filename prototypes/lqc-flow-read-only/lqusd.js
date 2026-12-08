(() => {
  "use strict";
  const translations = {
    skip:["본문으로 건너뛰기","Skip to content"],wallet:["지갑","Wallet"],rewards:["보상 내역","Rewards"],
    subtitle:["준비금, 공급량 및 서비스별 LQUSD 사용 현황","Reserves, supply and LQUSD usage by service"],
    scope:["합성 데이터 · 읽기 전용","Synthetic data · Read only"],status:["시나리오 상태","Scenario status"],
    scenario:["합성 시나리오","Synthetic scenario"],overview:["준비금 및 공급량","Reserves and supply"],
    usage:["서비스별 활용","Service usage"],redemption:["상환 현황","Redemption"],
    readOnly:["실제 발행·소각·상환 및 금융 실행은 제공되지 않습니다.","Issuance, burning, redemption and financial actions are unavailable."],
    normal:["정상 표본","Normal sample"],shortage:["준비금 부족","Reserve shortfall"],depeg:["디페깅","Depeg"],
    delayed:["가격 지연","Stale price"],unknown:["확인 불가","Unavailable"],paused:["상환 중단","Redemption paused"],
    reserve:["준비자산 총액","Total reserves"],outstanding:["발행 잔액","Outstanding issuance"],
    circulating:["유통량","Circulating supply"],ratio:["준비금 비율","Reserve ratio"],
    price:["참고 가격","Reference price"],age:["가격 경과 시간","Price age"],
    pending:["대기 상환량","Pending redemption"],settled:["누적 상환 완료량","Cumulative settled redemption"],
    redemptionMismatch:["상환 데이터 불일치","Redemption data mismatch"],
    queueCheck:["대기량 검증","Queue validation"],verified:["일치","Consistent"],
    mode:["상환 상태","Redemption state"],open:["정상 표본 · 요청 활성","Open in this sample"],
    dex:["DEX","DEX"],lending:["대출","Lending"],futures:["선물","Futures"],solver:["Solver","Solver"],
    dexUsage:["합성 풀 유동성","Synthetic pool liquidity"],lendingUsage:["합성 담보량","Synthetic collateral"],
    futuresUsage:["합성 증거금","Synthetic margin"],solverUsage:["합성 정산 잔액","Synthetic settlement balance"],
    balance:["합성 LQUSD 잔액","Synthetic LQUSD balance"],valuation:["합성 평가액","Synthetic valuation"],
    walletNote:["동일 보관처는 한 번만 계산합니다. 이 표본은 One LQC Account 합계와 별도로 표시됩니다.",
      "Each custody position is counted once. This sample is displayed separately from One LQC Account totals."],
    solverNote:["Solver 정산 잔액의 확인된 합성 표본이 없습니다.","No verified synthetic settlement balance is available for Solver."],
    openReview:["기존 검토 화면","Open existing review"]
  };
  const by = id => document.getElementById(id);
  const fixture = window.LQC_USD_FIXTURES;
  const params = new URLSearchParams(location.search);
  const integrations = {dex:"markets",lending:"lending",futures:"futures",wallet:"account",solver:null};
  const service = Object.hasOwn(integrations,params.get("service"))?params.get("service"):"dex";
  let scenario=fixture.cases.includes(params.get("case"))?params.get("case"):"normal";
  let language="ko";
  try { if(localStorage.getItem("lqc-flow-locale")==="en")language="en"; } catch {}
  const t = key => translations[key][language==="ko"?0:1];
  const node = (tag,text,className) => {
    const element=document.createElement(tag);
    if(text!==undefined)element.textContent=text;
    if(className)element.className=className;
    return element;
  };
  const withCommas = str => str.replace(/\B(?=(\d{3})+(?!\d))/g,",");
  function formatted(value,decimals,suffix,min=0){
    if(value===null)return t("unknown");
    const [whole,fraction=""]=window.LQC_DISPLAY_ADAPTER.decimal(value,decimals).split(".");
    const places=fraction.padEnd(min,"0");
    return withCommas(whole)+(places?"."+places:"")+suffix;
  }
  function facts(target,values){
    target.replaceChildren(...values.map(([key,value])=>{
      const row=node("div"), dd=node("dd",value);
      dd.dataset.metric=key;
      row.append(node("dt",t(key)),dd);
      return row;
    }));
  }
  function render(){
    document.documentElement.lang=language;
    document.querySelectorAll("[data-label]").forEach(el=>el.textContent=t(el.dataset.label));
    by("language").textContent=language==="ko"?"English":"한국어";
    by("language").lang=language==="ko"?"en":"ko";
    const model=window.LQC_USD_ADAPTER.adapt(fixture.get(scenario));
    const token=value=>formatted(value,model.decimals," LQUSD");
    const usd=value=>formatted(value,2," USD",2);
    by("scenario").replaceChildren(...fixture.cases.map(key=>{
      const option=node("option",t(key));option.value=key;return option;
    }));
    by("scenario").value=scenario;
    by("flags").replaceChildren(...model.flags.map(key=>{
      const flag=node("span",t(key),"lqusd-flag");flag.dataset.status=key;return flag;
    }));
    by("as-of").dateTime=model.asOf;
    by("as-of").textContent=model.asOf.replace("T"," ").replace("Z"," UTC");
    facts(by("metrics"),[
      ["reserve",usd(model.reserve)],["outstanding",token(model.outstanding)],["circulating",token(model.circulating)],
      ["ratio",formatted(model.ratioBps,2,"%",2)],
      ["price",formatted(model.price,6," USD",2)+(model.flags.includes("delayed")?" · "+t("delayed"):"")],
      ["age",model.age===null?t("unknown"):model.age+(language==="ko"?"초":" s")]
    ]);
    facts(by("redemptions"),[
      ["mode",model.redemption==="paused"?t("paused"):
        t(model.redemption===null||model.redemptionIntegrity!=="verified"?"unknown":model.redemption)],
      ["queueCheck",t(model.redemptionIntegrity)],
      ["pending",token(model.pending)],["settled",token(model.settled)]
    ]);
    const nav=by("integrations");
    nav.setAttribute("aria-label",t("usage"));
    nav.replaceChildren(...Object.keys(integrations).map(id=>{
      const link=node("a",t(id));
      link.href="?service="+id+"&case="+scenario;
      if(id===service)link.setAttribute("aria-current","page");
      return link;
    }));
    const details=node("dl",undefined,"lqusd-facts");
    const view=by("service");
    view.replaceChildren(node("h3",t(service)),details);
    if(service==="wallet"){
      facts(details,[["balance",token(model.wallet.units)],["valuation",usd(model.wallet.cents)]]);
      view.append(node("p",t("walletNote"),"lqusd-note"));
    }else{
      facts(details,[[service+"Usage",token(model.services[service])]]);
      if(service==="solver")view.append(node("p",t("solverNote"),"lqusd-note"));
    }
    if(integrations[service]){
      const link=node("a",t("openReview"));
      link.href="index.html#"+integrations[service];
      view.append(link);
    }
    window.dispatchEvent(new Event("lqc:localechange"));
  }
  by("language").addEventListener("click",()=>{
    language=language==="ko"?"en":"ko";
    try { localStorage.setItem("lqc-flow-locale",language); } catch {}
    render();
  });
  by("scenario").addEventListener("change",event=>{
    scenario=event.target.value;
    history.replaceState(null,"","?service="+service+"&case="+scenario);
    render();
  });
  render();
})();
