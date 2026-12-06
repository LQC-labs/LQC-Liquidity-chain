// SPDX-License-Identifier: MIT
import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {once} from 'node:events';
import {walletAccess,unauthorized} from './wallet-access.mjs';
import {productionPayoutStatus} from '../a06-6-4/payout-service.mjs';

const hub='../../lqc-creator-core-04-continuity-isolated.xxvvr0/app/';
const workspace='../../lqc-creator-space-06/';
const pages=new Map([
  ['/creator-hub.html',[hub+'creator-hub.html','text/html']],
  ['/space.html',[workspace+'index.html','text/html']],
  ['/creator.css',[hub+'creator.css','text/css']],
  ['/workspace.css',[workspace+'workspace.css','text/css']],
  ['/creator-page.mjs',[hub+'creator-page.mjs','text/javascript']],
  ['/wallet-session.mjs',[hub+'wallet-session.mjs','text/javascript']],
  ['/app/main.mjs',[workspace+'app/main.mjs','text/javascript']],
  ['/app/workspace.mjs',[workspace+'app/workspace.mjs','text/javascript']],
  ['/lqc-system-e2e-32-stage117-e-13-14/app/creator-menu.mjs',['../../lqc-system-e2e-32-stage117-e-13-14/app/creator-menu.mjs','text/javascript']],
  ['/lqc-creator-space-04/app/scheduler.mjs',['../../lqc-creator-space-04/app/scheduler.mjs','text/javascript']],
  ['/lqc-creator-space-03/app/daily-accounting.mjs',['../../lqc-creator-space-03/app/daily-accounting.mjs','text/javascript']],
  ['/lqc-token-symbol.png',['../../lqc-token-symbol.png','image/png']],
  ['/payout-panel.mjs',['../a05-5-4/payout-panel.mjs','text/javascript']],
  ['/payout-panel.css',['../a05-5-3/payout-panel.css','text/css']],
]);
const panel=`<section class="card" id="payout-panel" aria-labelledby="payout-title">
  <h2 id="payout-title">보상 지급</h2>
  <label>지급 장부 <select data-scope><option value="space">Space V3</option><option value="legacy">Legacy V2</option></select></label>
  <button type="button" data-connect>지갑 인증</button>
  <button type="button" data-disconnect>지갑 연결 해제</button>
  <section><h3>Legacy V2</h3><p data-legacy>확정 내역 확인 중</p><p data-legacy-grant></p></section>
  <section><h3>Space V3</h3><dl data-fields></dl>
    <p role="status">확정 상태 조회 중</p>
    <button type="button" data-review disabled>로컬 승인 검토 요청</button>
    <button type="button" data-refresh>상태 다시 조회</button>
    <p>격리 검증 · 운영 지급 차단</p>
  </section>
</section>`;

function pageWithPanel(html,path) {
  const assets='<link rel="stylesheet" href="/payout-panel.css"><script type="module" src="/payout-panel.mjs"></script>';
  if(path==='/creator-hub.html'){
    // Retain the legacy surface and mark legacy writes unavailable in this local server.
    html=html.replace('<h2>보상 지급 요청</h2>','<h2>Legacy V2 지급 요청</h2>')
      .replace('<form data-action="payoutRequest">','<form data-action="payoutRequest"><fieldset disabled>')
      .replace('<button>지급 요청 데이터 준비</button></form>','<button>지급 요청 데이터 준비</button></fieldset></form>');
  }
  return html.replace('</head>',assets+'</head>').replace('</main>',panel+'</main>');
}

export async function startLocalApp({sdk,rewardId,legacyRewardId,vaults,verifyWallet,legacyMembership,clock}) {
  let access;
  async function rolesFor(scope,account){
    if(scope==='space')return sdk.resolveSpaceAuthority(account,rewardId);
    const live=await sdk.roleSnapshot(scope);
    const privileged=Object.values(live).filter(address=>address!=='0x0000000000000000000000000000000000000000');
    if(new Set(privileged).size!==privileged.length)throw unauthorized();
    const members=await legacyMembership(account,legacyRewardId);
    if(members.length&&privileged.includes(account))throw unauthorized();
    const roles=[...new Set([...members.filter(role=>role==='creator'),
      ...Object.keys(live).filter(role=>live[role]===account)])];
    return {roles,fingerprint:JSON.stringify([roles,live])};
  }
  function tokenFor(req,scope){
    const name='lqc_payout_'+scope;
    return req.headers.cookie?.match(new RegExp('(?:^|;\\s*)'+name+'=([a-f0-9]{64})(?:;|$)'))?.[1];
  }
  async function payload(req,host){
    if(req.headers.origin!=='http://'+host||req.headers['content-type']!=='application/json')throw unauthorized();
    let raw='';
    for await(const chunk of req){
      raw+=chunk;
      if(Buffer.byteLength(raw)>4096)throw unauthorized();
    }
    return JSON.parse(raw);
  }
  const server=createServer(async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Content-Security-Policy',"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const reply=(status,data)=>res.writeHead(status,{'content-type':'application/json; charset=utf-8'}).end(JSON.stringify(data));
    const host='127.0.0.1:'+server.address().port;
    try {
      if(req.headers.host!==host)return reply(403,{error:'격리 호스트 불일치'});
      const path=new URL(req.url,'http://'+host).pathname;
      if(req.method==='GET'&&pages.has(path)){
        const [file,mime]=pages.get(path);
        const bytes=await readFile(new URL(file,import.meta.url));
        const html=mime==='text/html';
        return res.writeHead(200,{'content-type':mime+(html?'; charset=utf-8':'')})
          .end(html?pageWithPanel(bytes.toString(),path):bytes);
      }
      const route=path.match(/^\/(wallet|payout-api)\/(space|legacy)(?:\/([a-z]+))?$/);
      if(!route)return reply(404,{error:'격리 경로 없음'});
      const [,kind,scope,action]=route;
      const token=tokenFor(req,scope);
      if(kind==='wallet'){
        if(req.method!=='POST')return reply(405,{error:'허용되지 않은 방식'});
        const input=await payload(req,host);
        if(action==='challenge')return reply(200,access.challenge(scope,input.account));
        if(action==='login'||action==='logout'){
          access.logout(scope,token);
          const value=action==='login'?await access.login(scope,input.account,input.nonce,input.signature):'';
          res.setHeader('Set-Cookie',`lqc_payout_${scope}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${value?900:0}`);
          return reply(200,{authenticated:!!value});
        }
        if(action==='approve'){
          if(sdk.reviewOnly)throw unauthorized();
          if(input.context?.id!==rewardId)throw unauthorized();
          return reply(200,await access.issueApproval(scope,token,input.context));
        }
        return reply(404,{error:'격리 경로 없음'});
      }
      if(action)return reply(404,{error:'격리 경로 없음'});
      const session=await access.authorize(scope,token);
      const allowed=session.roles.some(role=>['creator','operator','finance'].includes(role));
      if(!allowed)throw unauthorized();
      if(scope==='legacy'){
        if(req.method!=='GET')return reply(405,{error:'Legacy 조회 전용'});
        const legacy=await sdk.inspectLegacy(legacyRewardId);
        if(legacy.recipient!==session.account)throw unauthorized();
        await access.authorize(scope,token);
        return reply(200,{legacy,canRequest:false,execution:productionPayoutStatus()});
      }
      const current=await sdk.inspect(rewardId);
      const owns=current.context.recipient===session.account;
      if(!owns&&!session.roles.includes('operator')&&!session.roles.includes('finance'))throw unauthorized();
      let space=current;
      if(req.method==='POST'){
        const {context,proof}=await payload(req,host);
        if(context?.id!==rewardId)throw unauthorized();
        const verified=await access.verifyApproval(scope,token,context,proof);
        space=await sdk.requestApproval(context,Math.floor(Date.now()/1000)+90,async()=>{
          const fresh=await access.authorize(scope,token);
          if(!fresh.roles.includes('finance')||fresh.held||!fresh.enabled)throw unauthorized();
          return fresh;
        },verified.account,verified.fingerprint);
      } else if(req.method!=='GET')return reply(405,{error:'허용되지 않은 방식'});
      await access.authorize(scope,token);
      return reply(200,{space,canRequest:!sdk.reviewOnly&&space.status==='UNPAID'&&session.roles.includes('finance')&&!session.held&&session.enabled,
        execution:productionPayoutStatus()});
    } catch(error) {
      if(error.status===401)return reply(401,{error:error.message});
      const mismatch=/문맥 불일치|이미 지급 승인/.test(error.message);
      if(req.method==='POST')return reply(mismatch?409:503,{error:mismatch?'지급 요청 문맥 불일치':
        '지급 차단 · RPC 또는 지급 인증을 확인한 뒤 상태를 다시 조회하세요.'});
      return reply(200,{space:{status:'BLOCKED',reason:'RPC 또는 지급 인증 검증 실패'},
        canRequest:false,execution:productionPayoutStatus()});
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  access=walletAccess({origin:url,chainId:31337,vaults,verifyWallet,rolesFor,clock});
  return {url,close:()=>new Promise(resolve=>server.close(resolve))};
}
