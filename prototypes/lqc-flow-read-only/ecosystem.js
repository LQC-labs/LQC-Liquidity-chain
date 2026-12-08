(() => {
  "use strict";
  const data=window.LQC_REWARD_FIXTURES;
  const params=new URLSearchParams(location.search);
  const view=["launchpad","creator","space","rewards"].includes(params.get("view"))?params.get("view"):"launchpad";
  const selected=params.get("project");
  let project=data.projects.find(p=>p.projectId===selected)??data.projects[0];
  let lang="ko",query="",category="",rewardProject="",rewardRole="";
  try { if(localStorage.getItem("lqc-flow-locale")==="en")lang="en"; } catch {}
  const t=(ko,en)=>lang==="ko"?ko:en;
  const text=field=>field?.[lang]??t("확인 불가","Unavailable");
  const tr={
    EXPECTED:["예상 보상","Estimated rewards"],CONFIRMED:["확정 미지급 보상","Confirmed unpaid rewards"],
    PAID:["지급 완료 이력","Paid history"],UNKNOWN:["확인 불가 보상","Unverified rewards"],
    creator:["Creator","Creator"],spaceOperator:["Space 운영자","Space operator"],
    development:["개발 중","In development"],review:["검토 중","In review"],
    reviewed:["공개 정보 검토됨","Public information reviewed"],unknown:["미확인","Unverified"],
    community:["커뮤니티","Community"],documentation:["문서","Documentation"],
    content:["콘텐츠 제작","Content production"],promotion:["홍보","Promotion"],marketing:["마케팅","Marketing"],
    identity:["식별자·배분 불일치","Identity or allocation mismatch"],evidence:["출처 증거를 확인할 수 없음","Evidence could not be verified"],
    conflict:["상충하는 기록","Conflicting records"],transition:["지원되지 않는 상태 전환","Unsupported state transition"],
    cap:["원천 한도 미확인 또는 초과","Source cap unavailable or exceeded"],duplicate:["중복 배분 기록","Duplicate allocation record"],
    unverified:["미확인 기록","Unverified record"],scope:["원천 내 상충 기록","Conflicting source scope"]
  };
  const label=k=>tr[k]?t(...tr[k]):k;
  const by=id=>document.getElementById(id);
  function el(tag,value,cls){
    const n=document.createElement(tag);
    if(value!==undefined)n.textContent=value;
    if(cls)n.className=cls;
    return n;
  }
  function link(text,href){
    const a=el("a",text);a.href=href;return a;
  }
  function route(name,id){
    return "ecosystem.html?view="+name+(id?"&project="+encodeURIComponent(id):"");
  }
  function renderNav(){
    const routes=[
      ["마켓","Markets","index.html#markets"],["사전검증","Preflight",null],["선물","Futures","index.html#futures"],
      ["대출","Lending","index.html#lending"],["지갑","Wallet","index.html#account"],["포트폴리오","Portfolio","index.html#portfolio"],
      ["런치패드","Launchpad",route("launchpad"),"launchpad"],["Creator","Creator",route("creator"),"creator"],
      ["Space","Space",route("space"),"space"],["LQUSD","LQUSD","lqusd.html"]
    ];
    by("wallet-menu").replaceChildren(...routes.map(([ko,en,href,id])=>{
      const n=href?link(t(ko,en),href):el("span",t(ko,en));
      if(!href)n.setAttribute("aria-disabled","true");
      if(id===view)n.setAttribute("aria-current","location");
      return n;
    }));
  }
  function panel(title){
    const s=el("section",undefined,"panel");
    s.append(el("h2",title));return s;
  }
  function facts(rows){
    const dl=el("dl",undefined,"facts");
    for(const [key,value] of rows){
      const d=el("div");d.append(el("dt",key),el("dd",value));dl.append(d);
    }
    return dl;
  }
  function disabled(...labels){
    const p=el("div",undefined,"actions");
    for(const title of labels){
      const b=el("button",title);b.type="button";b.disabled=true;p.append(b);
    }
    return p;
  }
  function selectField(title,options,value,change){
    const l=el("label",title), select=el("select");
    for(const [id,text] of options){
      const option=el("option",text);option.value=id;select.append(option);
    }
    select.value=value;
    select.addEventListener("change",()=>change(select.value));
    l.append(select);
    return l;
  }
  function activityList(items){
    const list=el("div",undefined,"tiles");
    for(const a of items){
      const tile=el("article",undefined,"tile");
      tile.append(el("strong",text(a.title)),el("small",label(a.category)+" · "+a.period));
      if(a.roleId==="spaceOperator")tile.append(facts([
        [t("참여자 수","Participants"),a.participantCount==null?t("미확인","Unverified"):String(a.participantCount)],
        [t("콘텐츠 수","Content items"),a.contentCount==null?t("미확인","Unverified"):String(a.contentCount)]
      ]));
      list.append(tile);
    }
    if(!items.length)list.append(el("p",t("공개 활동 자료 없음","No public activity records")));
    return list;
  }

  function launchpad(){
    const outer=el("div",undefined,"directory-layout");
    const list=panel(t("프로젝트 목록","Projects"));
    const detail=panel(t("프로젝트 상세","Project details"));
    const searchLabel=el("label",t("프로젝트 검색","Search projects"));
    const search=el("input");search.type="search";search.value=query;searchLabel.append(search);
    const filters=el("div",undefined,"filters"), cards=el("div",undefined,"tiles");
    filters.append(searchLabel,selectField(t("분류","Category"),[["",t("전체 분류","All categories")],["community",label("community")],
      ["documentation",label("documentation")]],category,value=>{category=value;refresh();}));
    list.append(filters,cards);
    search.addEventListener("input",()=>{query=search.value;refresh();});
    function refresh(){
      const matches=data.projects.filter(p=>(!category||p.category===category)&&
        [p.title.ko,p.title.en,p.summary.ko,p.summary.en].some(x=>x.toLowerCase().includes(query.trim().toLowerCase())));
      if(!matches.includes(project))project=matches[0]??null;
      cards.replaceChildren(...matches.map(p=>{
        const b=el("button",undefined,"tile");b.type="button";b.dataset.project=p.projectId;
        b.setAttribute("aria-pressed",String(p===project));
        b.append(el("strong",text(p.title)),el("small",label(p.stage)+" · "+label(p.verification)));
        b.addEventListener("click",()=>{
          project=p;refresh();cards.querySelector('[aria-pressed="true"]').focus();
        });
        return b;
      }));
      detail.replaceChildren(el("h2",t("프로젝트 상세","Project details")));
      if(!project){detail.append(el("p",t("조건에 맞는 프로젝트가 없습니다.","No projects match.")));return;}
      detail.append(el("h3",text(project.title)),el("p",text(project.summary)),facts([
        [t("개발 단계","Development stage"),label(project.stage)],[t("진행 현황","Progress"),text(project.milestone)],
        [t("공개 정보 검증","Public information verification"),label(project.verification)],
        [t("최근 업데이트","Last update"),project.lastUpdate??t("미확인","Unverified")],
        [t("홈페이지","Website"),t("미확인","Unverified")],[t("공개 커뮤니티","Public community"),t("미확인","Unverified")]
      ]));
      const related=el("div",undefined,"related");
      related.append(link(t("Creator 활동","Creator activity"),route("creator",project.projectId)),
        link(t("Space 활동","Space activity"),route("space",project.projectId)));
      detail.append(related,el("p",t("합성 검토 · 프로젝트 참여는 지원하지 않습니다.","Synthetic review · project participation unavailable.")),
        disabled(t("프로젝트 참여","Participate"),t("투자","Invest"),t("토큰 구매","Buy tokens")));
    }
    outer.append(list,detail);refresh();return outer;
  }

  function network(){
    const role=view==="space"?"spaceOperator":"creator";
    const profile=data.profiles.find(p=>p.visibility==="approved-synthetic"&&p.roles.includes(role));
    const outer=el("div",undefined,"directory-layout");
    const person=panel(t("공개 프로필","Public profile"));
    person.append(el("h3",text(profile?.displayName)),el("p",text(profile?.bio)),facts([
      [t("현재 표시 역할","Displayed role"),label(role)],
      [t("공개 채널","Public channels"),t("미확인","Unverified")],
      [t("참여 프로젝트","Participating project"),text(project?.title)]
    ]),el("p",t("표시 역할은 관리·자산 접근 권한을 부여하지 않습니다.","Displayed roles do not confer administrative or asset access rights.")));
    const picker=el("div",undefined,"filters");
    picker.append(selectField(t("프로젝트","Project"),data.projects.map(p=>[p.projectId,text(p.title)]),
      project?.projectId,value=>{location.href=route(view,value);}));
    person.append(picker);
    const activities=panel(role==="creator"?t("Creator 기여 활동","Creator contributions"):t("Space 활동","Space activity"));
    activities.append(activityList(data.activities.filter(a=>a.projectId===project?.projectId&&a.roleId===role&&
      a.profileId===profile?.profileId&&a.status==="published-synthetic")));
    if(role==="creator"){
      const workspace=el("section");
      workspace.append(el("h3",t("Creator Workspace · 읽기 전용","Creator Workspace · read only")));
      const tasks=data.workspace.filter(task=>task.projectId===project?.projectId);
      for(const task of tasks)workspace.append(el("p",text(task.title)+" · "+label(task.state)));
      if(!tasks.length)workspace.append(el("p",t("공개 작업 표본 없음","No public workspace fixtures")));
      activities.append(workspace);
    }
    const related=el("div",undefined,"related");
    related.append(link(t("프로젝트 상세","Project details"),route("launchpad",project?.projectId)));
    activities.append(related);
    outer.append(person,activities);return outer;
  }

  function rewardView(){
    const book=window.LQC_REWARDS.adapt(data);
    const wrap=panel(t("계정별 보상 · 합성 예시","Account rewards · synthetic example"));
    wrap.append(el("p",t("확정 미지급은 가용 잔액과 분리합니다. 지급 이력은 Wallet 잔액에 다시 더하지 않습니다.",
      "Confirmed unpaid rewards are separate from available assets. Payout history is not added back to Wallet balances.")));
    const filters=el("div",undefined,"filters");
    const output=el("div");
    const format=(units,asset)=>{
      const token=book.tokens.get(asset);
      return units===null||!token?t("확인 불가","Unavailable"):window.LQC_REWARDS.decimal(units,token.decimals)+" "+token.symbol;
    };
    const draw=()=>{
      const selected=book.rows.filter(row=>row.state==="UNKNOWN"||
        ((!rewardProject||row.projectId===rewardProject)&&(!rewardRole||row.roleId===rewardRole)));
      const totals=window.LQC_REWARDS.totals(selected);
      output.replaceChildren();
      for(const state of ["EXPECTED","CONFIRMED","PAID","UNKNOWN"]){
        const section=el("section",undefined,"reward-state");section.dataset.state=state;
        section.append(el("h3",label(state)));
        for(const total of totals.filter(x=>x.state===state&&state!=="UNKNOWN")){
          const p=el("p",format(total.units,total.assetId));p.dataset.total=total.assetId;section.append(p);
        }
        const list=el("div",undefined,"record-list");
        for(const row of selected.filter(row=>row.state===state)){
          const item=el("article",undefined,"record");item.dataset.reward=row.rewardId;
          if(row.state==="UNKNOWN"){
            item.append(el("strong",t("보상 기록","Reward record")),
              el("span",t("확인 불가","Unavailable"),"record-amount"));
            list.append(item);
            continue;
          }
          const title=data.projects.find(p=>p.projectId===row.projectId)?.title;
          item.append(el("strong",title&&row.roleId?text(title)+" · "+label(row.roleId):t("보상 기록","Reward record")),el("span",format(row.units,row.assetId),"record-amount"),
            el("small",row.reason?label(row.reason):t("합성 근거 · ","Synthetic evidence · ")+data.verifiedAt));
          if(row.units!==null&&book.tokens.has(row.assetId)){
            const amount=window.LQC_REWARDS.decimal(row.units,book.tokens.get(row.assetId).decimals);
            item.append(window.LQC_QUANTITY_DETAILS(amount,lang));
          }
          list.append(item);
        }
        if(!list.children.length)list.append(el("p",t("표시할 기록 없음","No records to show")));
        section.append(list);output.append(section);
      }
    };
    filters.append(selectField(t("프로젝트","Project"),[["",t("전체 프로젝트","All projects")],...data.projects.map(p=>[p.projectId,text(p.title)])],
      rewardProject,value=>{rewardProject=value;draw();}),selectField(t("역할","Role"),[["",t("전체 역할","All roles")],["creator",label("creator")],["spaceOperator",label("spaceOperator")]],
      rewardRole,value=>{rewardRole=value;draw();}));
    wrap.append(filters,output,el("p",t("실제 지급 및 출금은 지원하지 않습니다.","Payout and withdrawal are unavailable.")),
      disabled(t("지급","Pay"),t("보상 수령","Claim"),t("출금","Withdraw")));
    draw();return wrap;
  }

  function render(){
    document.documentElement.lang=lang;
    by("skip").textContent=t("본문으로 건너뛰기","Skip to content");
    by("language").textContent=t("English","한국어");
    by("language").lang=t("en","ko");
    renderNav();
    const title={launchpad:"Launchpad",creator:"Creator Network",space:"Space Network",rewards:t("One LQC Account 보상","One LQC Account rewards")}[view];
    const heading=el("div");
    heading.append(el("h1",title));
    if(view==="rewards")heading.append(link(t("Wallet로 돌아가기","Back to Wallet"),"index.html#account"));
    by("heading").replaceChildren(heading,el("span",t("합성 데이터 · 읽기 전용","Synthetic data · Read only"),"scope"));
    by("content").replaceChildren(view==="launchpad"?launchpad():view==="rewards"?rewardView():network());
    window.dispatchEvent(new Event("lqc:localechange"));
  }
  by("language").addEventListener("click",()=>{
    lang=t("en","ko");
    try{localStorage.setItem("lqc-flow-locale",lang);}catch{}
    render();
  });
  render();
})();
