(() => {
  "use strict";
  const labels={
    skip:["본문으로 건너뛰기","Skip to content"],subtitle:["One LQC Account의 수수료 지원과 예상 지불 내역","One LQC Account fee sponsorship and estimated payments"],
    scope:["합성 데이터 · 읽기 전용","Synthetic data · Read only"],support:["지원 상태","Sponsorship status"],
    scenario:["합성 시나리오","Synthetic scenario"],account:["합성 계정","Synthetic account"],
    cost:["예상 수수료","Fee estimate"],network:["예상 네트워크 수수료","Estimated network fee"],
    payer:["부담 주체","Fee payer"],userFee:["사용자 부담액","User pays"],max:["거래당 지원 한도","Per-operation limit"],
    remaining:["남은 지원 예산","Remaining allowance"],allowance:["적용 지원 한도","Applicable sponsorship limit"],
    policyNote:["이 합성 표본은 한도 내에서 전액 지원합니다. 합성 예상액은 Wallet 합계에 반영하지 않습니다.",
      "This sample covers the full fee within its limit. Estimates are kept separate from Wallet totals."],
    nonGuarantee:["지원 가능 표시는 거래의 실행 또는 성공을 보장하지 않습니다.",
      "Sponsorship eligibility does not guarantee execution or success."],
    services:["서비스별 지원","Service coverage"],binding:["Smart Account 및 지원 채널","Smart Account and sponsor channel"],
    smart:["Smart Account 상태","Smart Account status"],qualification:["계정·서비스 자격","Account and service eligibility"],
    provider:["지원 채널","Sponsor channel"],providerState:["채널 상태","Channel status"],back:["기존 검토 화면","Open existing review"],
    eligible:["지원 가능","Eligible"],unavailable:["지원 불가","Not supported"],limit:["한도 초과","Limit exceeded"],
    expired:["유효기간 만료","Expired"],paused:["서비스 중단","Service paused"],unknown:["확인 불가","Unavailable"],
    stale:["가격 지연","Stale price"],mismatch:["계정·체인 또는 수수료 데이터 불일치","Account, chain or fee data mismatch"],
    compound:["복합 위험","Compound risk"],zero:["수수료 0 표본","Zero-fee sample"],
    active:["활성 표본","Active sample"],inactive:["비활성 표본","Inactive sample"],
    paymaster:["Paymaster","Paymaster"],relay:["Relay","Relay"],available:["사용 가능 표본","Available sample"],
    sponsor:["지원 채널 부담","Sponsor pays"],user:["사용자 부담","User pays"],none:["부담 없음","No fee"],
    dex:["DEX","DEX"],lending:["Lending","Lending"],futures:["Futures","Futures"],lqusd:["LQUSD","LQUSD"],
    "account-a":["계정 A","Account A"],"account-b":["계정 B","Account B"]
  };
  const get=id=>document.getElementById(id);
  const params=new URLSearchParams(location.search);
  const samples=window.LQC_GASLESS_FIXTURES;
  const adapter=window.LQC_GASLESS_ADAPTER;
  const sessions=new Map(samples.services.map(id=>[id,adapter.createSession()]));
  window.addEventListener("pagehide",()=>sessions.forEach(session=>session.end()));
  window.addEventListener("pageshow",event=>{
    if(event.persisted)render();
  });
  const select=(key,options)=>options.includes(params.get(key))?params.get(key):options[0];
  const service=select("service",samples.services);
  let account=select("account",samples.accounts), scenario=select("case",samples.candidates);
  let language="ko";
  try { if(localStorage.getItem("lqc-flow-locale")==="en")language="en"; } catch {}
  const t=key=>labels[key][language==="ko"?0:1];
  const node=(tag,text,cls)=>{
    const element=document.createElement(tag);
    if(text!==undefined)element.textContent=text;
    if(cls)element.className=cls;
    return element;
  };
  const value=key=>t(key??"unknown");
  const href=(id)=>"?"+new URLSearchParams({service:id,account,case:scenario});
  function updateText(element,text){
    if(element.textContent!==text)element.textContent=text;
  }
  function metrics(id,list){
    const group=get(id);
    for(const [key,text] of list){
      let detail=group.querySelector('[data-metric="'+key+'"]');
      if(!detail){
        const row=node("div");
        detail=node("dd");
        detail.dataset.metric=key;
        row.append(node("dt"),detail);
        group.append(row);
      }
      updateText(detail.previousElementSibling,t(key));
      updateText(detail,text);
    }
  }
  function render() {
    document.documentElement.lang=language;
    document.querySelectorAll("[data-label]").forEach(el=>el.textContent=t(el.dataset.label));
    get("language").textContent=language==="ko"?"English":"한국어";
    get("language").lang=language==="ko"?"en":"ko";
    for(const [id,choices,active] of [["scenario",samples.candidates,scenario],["account",samples.accounts,account]]){
      get(id).replaceChildren(...choices.map(key=>{const item=node("option",t(key));item.value=key;return item;}));
      get(id).value=active;
    }
    sessions.forEach(session=>session.end());
    const queries=samples.services.map(id=>{
      const request=sessions.get(id).begin(id,account);
      const input=samples.createJSON(id,scenario,account);
      return {id,request,input};
    });
    const models=new Map(queries.map(({id,request,input})=>[
      id,request?request.evaluate(input):adapter.adapt(undefined)
    ]));
    paintModels(models);
    for(const {id,request,input} of queries){
      if(!request)continue;
      samples.deliverEvidence?.(id,scenario,account,evidence=>{
        if(!request.accept(evidence))return false;
        models.set(id,request.evaluate(input));
        paintResponse(id,models.get(id));
        return true;
      });
    }
    window.dispatchEvent(new Event("lqc:localechange"));
  }

  function paintResponse(id,current){
    if(id===service)paintCurrent(current);
    const status=get("services").querySelector('[data-service="'+id+'"] .service-status');
    updateText(status,current.warnings.map(t).join(" · "));
  }
  function paintCurrent(current){
    const fee=amount=>amount===null?t("unknown"):window.LQC_DISPLAY_ADAPTER.decimal(amount,current.decimals)+" "+current.token;
    const flags=get("flags");
    const labels=current.warnings.map(t);
    if(flags.children.length!==labels.length ||
       current.warnings.some((key,index)=>flags.children[index].dataset.status!==key ||
         flags.children[index].textContent!==labels[index])){
      flags.replaceChildren(...current.warnings.map((key,index)=>{
        const label=node("span",labels[index],"lqusd-flag");label.dataset.status=key;return label;
      }));
    }
    metrics("costs",[["network",fee(current.network)],["payer",value(current.payer)],["userFee",fee(current.user)],
      ["max",fee(current.max)],["remaining",fee(current.remaining)],["allowance",fee(current.allowance)]]);
    metrics("account-facts",[["smart",value(current.accountStatus)],["qualification",value(current.eligible===null?null:current.eligible?"eligible":"unavailable")],
      ["provider",value(current.providerType)],["providerState",value(current.providerStatus)]]);
  }
  function paintModels(models){
    paintCurrent(models.get(service));
    get("services").setAttribute("aria-label",t("services"));
    get("services").replaceChildren(...samples.services.map(id=>{
      const link=node("a");
      link.href=href(id);
      link.dataset.service=id;
      if(id===service)link.setAttribute("aria-current","page");
      link.append(node("span",t(id)),node("span",models.get(id).warnings.map(t).join(" · "),"service-status"));
      return link;
    }));
    get("service-review").href={dex:"index.html#markets",lending:"index.html#lending",futures:"index.html#futures",lqusd:"lqusd.html"}[service];
  }
  get("language").addEventListener("click",()=>{
    language=language==="ko"?"en":"ko";
    try { localStorage.setItem("lqc-flow-locale",language); } catch {}
    render();
  });
  for(const id of ["account","scenario"])get(id).addEventListener("change",event=>{
    if(id==="account")account=event.target.value;
    else scenario=event.target.value;
    history.replaceState(null,"",href(service));
    render();
  });
  render();
})();
