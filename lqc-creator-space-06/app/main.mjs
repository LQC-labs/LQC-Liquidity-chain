// SPDX-License-Identifier: MIT
import { creatorWorkspaceMenu } from '../../lqc-system-e2e-32-stage117-e-13-14/app/creator-menu.mjs';
import { nextLondonMidnight } from '../../lqc-creator-space-04/app/scheduler.mjs';
import { previewState,demoAccounts,capabilities,applyPreviewAction,registered,reserved,capacity } from './workspace.mjs';

const $ = (id) => document.getElementById(id);
const state = previewState();
const status = {pending:'심사 대기',approved:'승인 · 활성화 대기',rejected:'거절',active:'활성',
  exiting:'탈퇴 정산 대기',exited:'탈퇴 완료'};
const dateFormat = new Intl.DateTimeFormat('ko-KR',{
  timeZone:'Europe/London',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZoneName:'short',
});
const label = (space) => 'Space ' + String(space).padStart(2,'0');
const shorten = (wallet) => wallet ? wallet.slice(0,8)+'…'+wallet.slice(-4) : '미등록';
const metric = (name,value) => `<div class="metric"><dt>${name}</dt><dd>${value}</dd></div>`;
const button = (action,title,round='',target='') =>
  `<button type="button" data-action="${action}" data-round="${round}" data-target="${target}">${title}</button>`;

let selected = 1;
let registration;
let theme = localStorage.getItem('lqc-creator-space-preview-theme') ?? 'light';
function renderTheme() {
  document.documentElement.dataset.theme = theme;
  $('theme').textContent = theme==='dark'?'라이트 모드':'다크 모드';
  $('theme').setAttribute('aria-pressed',String(theme==='dark'));
}
$('theme').addEventListener('click',()=>{
  theme = theme==='dark'?'light':'dark';
  localStorage.setItem('lqc-creator-space-preview-theme',theme);
  renderTheme();
});
$('location').textContent = creatorWorkspaceMenu.parent + ' / ' + creatorWorkspaceMenu.label;
const session = () => demoAccounts[$('role').value];

function render() {
  const current = session();
  const space = state.spaces.find((s)=>s.id===selected);
  const rights = capabilities(state,current,selected);
  const member = rights.member;
  $('spaces').innerHTML = state.spaces.map((item)=>
    `<button class="space" type="button" data-space="${item.id}" aria-pressed="${item.id===selected}">
      <strong>${label(item.id)}</strong><small>관리자 ${shorten(item.manager)}</small>
      <small>등록 ${registered(state,item.id)}/${capacity}명</small></button>`).join('');
  const rows = rights.manage ? state.members.filter((m)=>m.space===selected).map((m)=>
    `<div class="member"><div><code title="${m.wallet}">${shorten(m.wallet)}</code><br><small>${status[m.status]}</small></div>
      <div class="actions">${m.status==='pending'?
        button('approve','승인',m.round,m.wallet)+button('reject','거절',m.round,m.wallet):''}</div></div>`).join('') : '';
  const examples = selected===1 ? [975,5525] : selected===2 ? [450,2550] : null;
  const next = nextLondonMidnight(Math.floor(Date.now()/1000));
  const lifecycle = [
    rights.canApply && button('apply','지갑 인증 및 가입 신청'),
    rights.requestManager && button('registerManager','관리자 지갑 인증'),
    rights.activate && button('activate','가입 활성화',member.round),
    rights.exit && button('exit','탈퇴 신청',member.round),
    member?.status==='exiting' && (rights.complete ? button('complete','등록 해제',member.round) :
      '<button disabled>최종 확인 후 등록 해제</button>'),
  ].filter(Boolean).join('');
  const pendingManager = state.managerRequests.find((r)=>r.wallet===current.wallet&&r.space===selected);
  const activeProfile = member && member.scores;
  $('detail').innerHTML = `
    <section class="card">
      <h2 id="detail-title">${label(selected)}</h2>
      <dl class="grid">${metric('관리자 지갑',shorten(space.manager))}${metric('사용 중인 자리',reserved(state,selected)+' / 25')}</dl>
      <p>${current.role==='approver'?'Launchpad 승인자 · Space 관리 권한 없음':
        rights.manage?'이 Space의 관리자':member?status[member.status]:pendingManager?'관리자 등록 · Governance 승인 대기':'선택한 역할로 등록된 정보 없음'}</p>
      ${lifecycle?`<div class="actions">${lifecycle}</div>`:''}
    </section>
    ${rights.manage?`<section class="card"><h3>소속 Creator 관리</h3>${rows||'<p>등록 신청이 없습니다.</p>'}</section>`:''}
    <section class="card"><h3>일일 정산</h3>
      <dl class="grid">${metric('관리자 배정','15%')}${metric('Creator 성과 배정','85%')}${metric('다음 영국 자정',dateFormat.format(next*1000))}${metric('정산 상태','격리 미리보기')}
      ${examples?metric('예시 관리자 정산액',examples[0].toLocaleString('ko-KR')+' 단위')+
        metric('예시 Creator 정산액',examples[1].toLocaleString('ko-KR')+' 단위'):''}</dl>
    </section>
    ${activeProfile?`<section class="card"><h3>내 성과 및 일일 수익</h3>
      <dl class="grid">${member.scores.map((score,index)=>metric('성과 항목 '+(index+1),score+'점')).join('')}
      ${metric('예시 일일 수익',new Intl.NumberFormat('ko-KR').format(member.amount)+' 단위')}${metric('지급 상태',member.paid?'지급 완료':'지급 대기')}</dl>
    </section>`:''}
    ${member?.status==='exiting'?`<section class="card"><h3>탈퇴 처리</h3><p>${rights.complete?
      '최종 지급 및 탈퇴 증명 확인 완료 · 등록 해제 가능':'신규 성과 적립 중단 · 최종 지급 및 탈퇴 증명 확인 중'}</p></section>`:''}`;
  if (rights.manage && reserved(state,selected)>=capacity) {
    $('detail').querySelectorAll('[data-action="approve"]').forEach((b)=>{b.disabled=true;});
  }
}

$('role').addEventListener('change',()=>{
  selected = {other:2,exiting:2,settled:2,newManager:10}[$('role').value] ?? 1;
  $('feedback').textContent = '';
  render();
});
$('spaces').addEventListener('click',(event)=>{
  const item=event.target.closest('[data-space]');
  if(!item)return;
  selected=Number(item.dataset.space);
  $('feedback').textContent='';
  render();
  $('spaces').querySelector('[aria-pressed="true"]').focus();
});
function update(action, verified=false){
  try {
    applyPreviewAction(state,session(),selected,action,verified);
    $('feedback').textContent=action.type==='complete'?'등록이 해제되고 자리가 반환됐습니다.':'미리보기 상태가 갱신됐습니다.';
    render();
  } catch(error) { $('feedback').textContent=error.message; }
}
$('detail').addEventListener('click',(event)=>{
  const item=event.target.closest('[data-action]');
  if(!item)return;
  const action={type:item.dataset.action,round:Number(item.dataset.round),target:item.dataset.target||undefined};
  if(['apply','registerManager'].includes(action.type)){
    registration={action,wallet:session().wallet,space:selected};
    $('review-detail').textContent=label(selected)+' · 예시 지갑 '+registration.wallet;
    $('review').returnValue='';
    $('review').showModal();
    return;
  }
  update(action);
});
$('review').addEventListener('close',()=>{
  if($('review').returnValue==='confirm'&&registration?.wallet===session().wallet&&registration.space===selected){
    update(registration.action,true);
  }
  registration=null;
});
renderTheme();
render();
