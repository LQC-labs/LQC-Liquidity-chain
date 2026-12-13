import {currentAccount} from '../account-model.mjs';
import {grants,rewardRecordsFor,rewardTotals} from '../reward-model.mjs';
import {rewardHistory} from '../../lqc-creator-core-04-continuity-isolated.xxvvr0/app/reward-breakdown.mjs';
import {previewState,demoAccounts,capabilities,registered,reserved,capacity,applyPreviewAction} from '../../lqc-creator-space-06/app/workspace-preview.mjs';

const copy = {
  synthetic:['합성 모드','Synthetic mode'], local:['로컬 합성 데이터 · 실제 참여 및 지급 작업 없음','Local synthetic data · No real participation or payouts'],
  launchpad:['프로젝트 탐색','Explore projects'], creator:['Creator 활동','Creator activity'], space:['Space 운영','Space operations'],
  projects:['프로젝트 목록','Projects'], project:['프로젝트','Project'], open:['검토 가능 · 합성','Review available · Synthetic'],
  draft:['심사 중 · 합성','Under review · Synthetic'], closed:['종료 · 합성','Closed · Synthetic'],
  review:['참여 검토','Review participation'], reviewOnly:['참여 조건을 살펴보는 예시입니다. 참여 신청이나 배정은 발생하지 않습니다.','Review sample terms. This preview creates no application or allocation.'],
  restricted:['이 프로젝트는 참여 검토를 제공하지 않습니다.','Participation review is unavailable for this project.'],
  asset:['예시 참여 자산','Sample contribution asset'], minimum:['최소 예시 수량','Sample minimum'],
  maximum:['최대 예시 수량','Sample maximum'], allocation:['조건상 예시 배정량','Illustrative allocation'],
  sampleAmount:['예시 수량 (tUSDT)','Sample amount (tUSDT)'], invalid:['10~250 사이 정수를 입력하세요.','Enter a whole amount from 10 to 250.'],
  status:['상태','Status'], terms:['배정·지급 조건','Allocation and release terms'],
  schedule:['예시 종료 후 자격·배정을 검토하며 지급 조건은 별도입니다.','Eligibility and allocation are reviewed after the sample window. Release terms are separate.'],
  projectRewards:['프로젝트별 보상','Rewards by project'], all:['모든 프로젝트','All projects'],
  rewardNote:['예정액은 미확정 추정치입니다. 세 항목은 합성 기록이며 수익이나 지급을 보장하지 않습니다.','Expected amounts are unconfirmed estimates. All three categories are synthetic and do not guarantee earnings or payment.'],
  expected:['예정액 · 미확정','Expected · Unconfirmed'], confirmed:['확정액 · 미지급','Confirmed · Unpaid'], paid:['지급 완료액 · 합성','Paid · Synthetic'],
  activity:['활동','Activity'], history:['보상·수익 이력','Reward & earnings history'], amount:['기록 금액','Recorded amount'], date:['기록일','Record date'],
  submitted:['검토 중','In review'], accepted:['검토 완료','Review complete'], pending:['가입 심사 대기','Application pending'],
  approved:['승인 · 활성화 대기','Approved · Awaiting activation'], rejected:['거절','Rejected'], active:['활성','Active'],
  exiting:['탈퇴 처리 중','Exit pending'], exited:['탈퇴 완료','Exited'],
  community:['커뮤니티 관리','Community management'], managerNote:['선택 계정의 합성 운영자 역할입니다.','Synthetic manager role for the selected account.'],
  members:['회원·신청 관리','Members & applications'], statusRewards:['Space 보상 현황','Space reward status'],
  occupied:['예약 좌석','Reserved seats'], registered:['등록 회원','Registered members'], applications:['심사 대기','Pending applications'],
  approve:['승인','Approve'], reject:['거절','Reject'], noManage:['이 Space는 현재 운영자 역할의 관리 범위 밖입니다.','This Space is outside the current manager role.'],
  register:['프로젝트 등록','Register project'], search:['프로젝트 검색','Search projects'],
  projectName:['프로젝트 이름','Project name'], projectSummary:['프로젝트 소개','Project summary'],
  saveDraft:['합성 초안 저장','Save simulated draft'], localDraft:['등록 초안 · 합성','Registration draft · Synthetic'],
  draftNote:['현재 세션에 합성 초안으로 저장합니다. 등록 심사 또는 참여는 진행되지 않습니다.','Saves a synthetic draft for this session. No registration review or participation is initiated.'],
  invalidDraft:['이름과 소개를 입력하고 고유한 이름을 사용하세요.','Enter a unique project name and a description.'],
  allCycles:['전체 검토 주기','All review cycles'], cycle:['보상 검토 주기','Reward review cycle'], rewardRef:['합성 보상 참조','Synthetic reward reference'],
  cycleNote:['월별 검토 예시입니다. 각 주기의 적격 활동과 증빙을 별도로 검토하며, 활동이 다음 주기의 보상이나 지급을 확정하지 않습니다.','Illustrative monthly review. Eligible activity and evidence are reviewed each cycle. Activity does not establish a future reward or payment.'],
  wallet:['현물 Wallet 보기','Open Spot Wallet'], walletNote:['이 합성 보상 이력은 Wallet 잔액에 합산되지 않습니다.','These synthetic reward records are excluded from Wallet balances.'],
  close:['닫기','Close'], empty:['해당 조건의 기록이 없습니다.','No matching records.']
};

const projects = [
  {id:'atlas',name:'Atlas Research',status:'open',description:['멀티체인 데이터 연구 및 교육 자료 프로젝트','Multichain data research and education'], token:'tATLAS'},
  {id:'studio',name:'Mint Studio',status:'draft',description:['Creator용 콘텐츠 검토와 번역 협업 프로젝트','Content review and translation for creators']},
  {id:'garden',name:'Open Garden',status:'closed',description:['커뮤니티 리서치 기록을 모으는 프로젝트','Community research archive']}
];


const $ = id => document.getElementById(id);
const i18n = window.LQCI18N;
const lang = () => i18n.getLocale()==='ko'?0:1;
const t = key => copy[key][lang()];
const formatted = value => i18n.number(value)+' tLQC';
const state = previewState(), manager = currentAccount()==='alpha'?demoAccounts.manager:demoAccounts.other;
const views = ['launchpad','creator','space'];
let selected = projects[0];
const currentView = () => views.includes(location.hash.slice(1)) ? location.hash.slice(1) : views[0];
const dialog = $('participation'), registration = $('registration');
let nextProjectId = 1;
const rewardContext = {asset:'tLQC',chainId:'synthetic',category:'creator',claimable:0n};
const projectName = id => projects.find(project=>project.id===id).name;
const normalizeSearch = value => value.normalize('NFKC').trim().toLowerCase();
const cycleFor = row => row.date.slice(0,7);

function element(tag,text) {
  const node = document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  return node;
}
function fields(root,rows) {
  root.replaceChildren(...rows.map(([key,value])=>{
    const row=element('div'), detail=element('dd',value);
    detail.dir='auto';
    row.append(element('dt',t(key)),detail);
    return row;
  }));
}
function totals(records) {
  return Object.entries(rewardTotals(records)).map(([key,value])=>[key,formatted(value)]);
}
function projectTerms() {
  return [['asset','tUSDT'],['minimum','10 tUSDT'],['maximum','250 tUSDT'],['terms',t('schedule')]];
}
function renderLaunchpad() {
  const query=normalizeSearch($('projectSearch').value);
  const matching=projects.filter(project=>[project.name,...project.description].some(value=>normalizeSearch(value).includes(query)));
  $('projects').replaceChildren(...matching.map(project=>{
    const button=element('button');
    button.type='button';
    button.dataset.project=project.id;
    button.setAttribute('aria-pressed',String(project===selected));
    button.append(element('strong',project.name),element('span',t(project.status)));
    return button;
  }));
  if(!matching.length)$('projects').append(element('p',t('empty')));
  $('projectTitle').textContent=selected.name;
  $('description').textContent=selected.description[lang()];
  const available=selected.status==='open';
  fields($('projectFacts'),[['status',t(selected.status)],...(available?projectTerms():[])]);
  $('review').disabled=!available;
  $('reviewNotice').textContent=t(available?'reviewOnly':selected.status==='localDraft'?'draftNote':'restricted');
}
function renderReview() {
  const input=$('participationAmount');
  const amount=input.valueAsNumber;
  const valid=input.validity.valid&&Number.isInteger(amount)&&amount>=10&&amount<=250;
  fields($('participationFacts'),[
    ['project',selected.name],...projectTerms(),['allocation',valid?`${amount*2} ${selected.token}`:t('invalid')]
  ]);
}
function list(container,rows,render) {
  container.replaceChildren(...rows.map(render));
  if(!rows.length)container.append(element('p',t('empty')));
}
function entry(title,pairs) {
  const row=element('article'), facts=element('dl');
  row.className='list-row';
  facts.className='estimate';
  fields(facts,pairs);
  row.append(element('strong',title),facts);
  return row;
}
function renderCreator() {
  const filter=$('creatorFilter').value, cycle=$('cycleFilter').value;
  const records=rewardRecordsFor(currentAccount()).filter(row=>(!filter||row.project===filter)&&(!cycle||cycleFor(row)===cycle));
  fields($('creatorTotals'),totals(records));
  list($('activities'),records,row=>entry(row.activity[lang()],[
    ['project',projectName(row.project)],['status',t(row.stage)],['date',row.date],['cycle',cycleFor(row)]
  ]));
  const accountingHistory = rewardHistory(records.map(row=>({
    ...rewardContext,id:row.id,amount:row.paidAmount??row.amount??row.estimate,
    status:row.paidAmount?'paid':row.amount?'confirmed':'expected'
  })));
  list($('history'),accountingHistory,(item)=> {
    const row=records.find(record=>record.id===item.rewardId);
    return entry(projectName(row.project),[
      ['date',row.date],['cycle',cycleFor(row)],['rewardRef',item.rewardId],
      ['status',t(item.status)],['amount',formatted(item.amount)]
    ]);
  });
}
function renderSpace() {
  const id=Number($('spaceSelect').value);
  const allowed=capabilities(state,manager,id).manage;
  const members=state.members.filter(member=>member.space===id);
  fields($('spaceTotals'),[
    ['occupied',`${reserved(state,id)} / ${capacity}`],['registered',String(registered(state,id))],
    ['applications',String(members.filter(member=>member.status==='pending').length)]
  ]);
  $('spaceRewards').hidden=$('spaceCycle').hidden=!allowed;
  if(!allowed){
    $('spaceRewards').replaceChildren();
    $('members').replaceChildren(element('p',t('noManage')));
    return;
  }
  fields($('spaceRewards'),totals(grants.filter(grant=>grant.space===id)));
  list($('members'),members,member=>{
    const row=element('div'), identity=element('div'), controls=element('div');
    row.className='list-row member-row';
    identity.append(element('strong','Creator '+member.wallet.slice(-4)),element('p',t(member.status)));
    if(member.status==='pending'){
      for(const action of ['approve','reject']){
        const button=element('button',t(action));
        button.type='button';
        button.dataset.memberAction=action;
        button.onclick=()=>{
          applyPreviewAction(state,manager,id,{type:action,target:member.wallet,round:member.round});
          renderSpace();
          ($('members').querySelector('button') ?? $('spaceSelect')).focus();
        };
        controls.append(button);
      }
    }
    row.append(identity,controls);
    return row;
  });
}
function showView() {
  const view=currentView();
  $('title').textContent=t(view);
  for(const name of views){
    $(name).hidden=name!==view;
    const link=document.querySelector(`[data-tab="${name}"]`);
    if(name===view)link.setAttribute('aria-current','page');
    else link.removeAttribute('aria-current');
  }
}
function applyLocale() {
  i18n.apply();
  for(const node of document.querySelectorAll('[data-copy]')){
    node.textContent=t(node.dataset.copy);
    if(i18n.isPreview())node.lang='en';
    else node.removeAttribute('lang');
  }
  for(const node of document.querySelectorAll('[data-copy-aria]'))node.setAttribute('aria-label',t(node.dataset.copyAria));
  $('creatorFilter').options[0].text=t('all');
  $('cycleFilter').options[0].text=t('allCycles');
  if($('registrationError').textContent)$('registrationError').textContent=t('invalidDraft');
  showView();
  renderLaunchpad();
  renderCreator();
  renderSpace();
  if(dialog.open)renderReview();
}

$('projects').onclick=event=>{
  const button=event.target.closest('[data-project]');
  if(!button)return;
  selected=projects.find(project=>project.id===button.dataset.project);
  renderLaunchpad();
  document.querySelector(`[data-project="${selected.id}"]`).focus();
};
$('projectSearch').oninput=renderLaunchpad;
$('register').onclick=()=>{
  $('projectForm').reset();
  $('registrationError').textContent='';
  registration.showModal();
  $('projectName').focus();
};
$('cancelRegistration').onclick=()=>registration.close();
$('projectForm').onsubmit=event=>{
  event.preventDefault();
  const name=$('projectName').value.trim(), summary=$('projectSummary').value.trim();
  if(!name||!summary||projects.some(project=>normalizeSearch(project.name)===normalizeSearch(name))){
    $('registrationError').textContent=t('invalidDraft');
    return;
  }
  selected={id:'draft-'+nextProjectId++,name,status:'localDraft',description:[summary,summary]};
  projects.push(selected);
  $('projectSearch').value='';
  renderLaunchpad();
  registration.close();
  document.querySelector(`[data-project="${selected.id}"]`).focus();
};
$('review').onclick=()=>{
  if(selected.status!=='open')return;
  $('participationAmount').value='25';
  renderReview();
  dialog.showModal();
};
$('closeReview').onclick=()=>dialog.close();
$('participationAmount').oninput=renderReview;
$('creatorFilter').replaceChildren(new Option('', ''),...projects.map(project=>new Option(project.name,project.id)));
$('creatorFilter').onchange=renderCreator;
$('cycleFilter').replaceChildren(new Option('',''),...[...new Set(grants.map(cycleFor))].map(cycle=>new Option(cycle,cycle)));
$('cycleFilter').onchange=renderCreator;
$('spaceSelect').replaceChildren(...state.spaces.map(space=>new Option('Space '+String(space.id).padStart(2,'0'),space.id)));
$('spaceSelect').value=currentAccount()==='alpha'?'1':'2';
$('spaceSelect').onchange=renderSpace;
i18n.bindSelect($('languageSelect'));
window.addEventListener('lqc:localechange',applyLocale);
window.addEventListener('hashchange',showView);
applyLocale();
