import { createHash, randomBytes } from "node:crypto";
import { rewardBreakdown, rewardHistory } from "./reward-breakdown.mjs";
import { payoutPlan, executionCalldata } from "./payout-request.mjs";
import { evidenceCipher } from "./private-evidence.mjs";
import { eraseEvidence, evidenceSlot, retention, sweepEvidence } from "./evidence-lifecycle.mjs";
import { DatabaseSync } from "node:sqlite";
import { ethers } from "../../dex/node_modules/ethers/lib.esm/index.js";

const sha = (value) => createHash("sha256").update(value).digest("hex");
const hash = (value) => `0x${sha(JSON.stringify(value))}`;
const secret = () => randomBytes(32).toString("hex");
const validHash = /^0x[a-f0-9]{64}$/;
const zero = ethers.ZeroHash;
const activityKinds = new Set(["platform", "referral", "project", "content", "community"]);
const account = (value) => ethers.getAddress(value).toLowerCase();
const deny = (message, status = 400) => { throw Object.assign(Error(message), { status }); };
function text(value, limit) {
  if (typeof value !== "string" || !value.trim() || value.length > limit) deny("입력 형식을 확인하세요.");
  return value.trim();
}
function digest(value) {
  if (!validHash.test(value) || value === zero) deny("유효한 해시가 필요합니다.");
  return value;
}
function uint(value) {
  if (typeof value !== "string" || !/^(0|[1-9]\d{0,38})$/.test(value) || BigInt(value) >= 2n ** 128n) deny("금액 형식 오류");
  return BigInt(value);
}
function channelUrl(platform, value) {
  let url;
  try { url = new URL(value); } catch { deny("채널 URL 오류"); }
  const domains = { YouTube: ["youtube.com", "www.youtube.com"], X: ["x.com", "www.x.com"],
    Telegram: ["t.me", "telegram.me"], Other: null };
  if (!Object.hasOwn(domains, platform) || url.protocol !== "https:" || url.username || url.password ||
      url.port || url.pathname === "/" || (domains[platform] && !domains[platform].includes(url.hostname))) deny("채널 URL 오류");
  url.hash = "";
  url.search = "";
  if (platform === "X" || platform === "Telegram" || (platform === "YouTube" && url.pathname.startsWith("/@"))) {
    url.pathname = url.pathname.toLowerCase();
  }
  return url.href.replace(/\/$/, "");
}

export const json = (value) => JSON.stringify(value, (_, v) => typeof v === "bigint" ? v.toString() : v);

export function createHub({ scope, snapshot, verifyWallet, verifyPayoutSignature, rewardSnapshot, checkPayoutRisk, roles, evidenceKey, database = ":memory:", clock = () => Date.now() }) {
  if (!roles.revenue || !roles.finance || account(roles.revenue) === account(roles.finance) ||
      !roles.content || !roles.appeal || account(roles.content) === account(roles.appeal)) {
    throw Error("Independent reporting, review and appeal roles required");
  }
  const cipher = evidenceCipher(evidenceKey, scope);
  const db = new DatabaseSync(database);
  db.exec("PRAGMA secure_delete = ON");
  db.exec("CREATE TABLE IF NOT EXISTS workspace (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL)");
  db.prepare("INSERT OR IGNORE INTO workspace VALUES (1, ?)").run(cipher.seal(json({
    scope, users: {}, identities: {}, channels: {}, entries: {}, evidence: {}, sources: {}, approvals: {}, payoutReceipts: {}, approvedContent: {}, payoutRequests: {}, audit: [], deletions: {},
  })));
  const load = () => JSON.parse(cipher.open(db.prepare("SELECT data FROM workspace WHERE id = 1").get().data));
  const write = (data) => db.prepare("UPDATE workspace SET data = ? WHERE id = 1").run(cipher.seal(json(data)));
  if (json(load().scope) !== json(scope)) throw Error("Database scope mismatch");
  const transient = new Map();
  const sessions = new Map();
  const limited = (map) => {
    for (const [key, value] of map) if (value.expires <= clock()) map.delete(key);
    if (map.size >= 1024) deny("세션 한도 초과", 429);
  };
  const save = (fn) => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const data = load();
      sweepEvidence(data, clock());
      const result = fn(data);
      write(data);
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const sweep = () => {
    db.exec("BEGIN IMMEDIATE");
    try {
      const data = load();
      if (sweepEvidence(data, clock())) write(data);
      db.exec("COMMIT");
      return data;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  };
  const supersede = (data, who, kind, record) => {
    if (!record || record.purged) return;
    if (Object.values(data.deletions).some((request) => request.record === record.id && request.status === "요청")) {
      deny("삭제 요청 처리 후 교체할 수 있습니다.", 409);
    }
    eraseEvidence(data, who, kind, record, who, clock(), "교체로 삭제");
  };
  const requireRole = (who, role, target) => {
    if (who !== roles[role]?.toLowerCase() || who === target) deny("심사 권한이 없습니다.", 403);
  };
  const owner = (data, who) => {
    if (!data.users[who]) deny("등록이 필요합니다.", 403);
    return data.users[who];
  };
  const verified = (data, who) => {
    if (owner(data, who).status !== "검증 완료") deny("활동 가능한 계정이 아닙니다.", 403);
  };
  const campaign = (value) => {
    const id = uint(value).toString();
    if (id === "0" || !scope.campaigns.includes(id)) deny("범위 밖의 캠페인", 404);
    return id;
  };
  const scopeKey = (id) => `${scope.chainId}:${scope.creator}:${id}`;
  const rewardCampaign = (id, project) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
    ["uint256", "address", "address", "uint256", "uint256"], [scope.chainId, scope.registry, scope.creator, project, id]));
  const userKey = (who, id) => `${scopeKey(id)}:${who}`;
  const subjectKey = (value) => sha(`${scope.creator}:${text(value, 128)}`);

  const matchesUse = (live, report) => {
    const use = live.usage?.[report.settlement];
    return use && use.intentHash === report.intent && use.receiptHash === report.receipt &&
      use.executedAt.toString() === report.executedAt && validHash.test(use.referredIdentity) &&
      use.referredIdentity !== zero && use.referredIdentity !== live.identity &&
      (!report.referredIdentity || report.referredIdentity === use.referredIdentity);
  };

  async function dashboard(who, id) {
    const data = sweep();
    verified(data, who);
    const current = data.entries[userKey(who, id)];
    if (!current) deny("참여 기록이 없습니다.", 404);
    const reports = Object.values(data.evidence).filter((report) => report.owner === who && report.campaign === id);
    const live = await snapshot(who, id, reports.map((report) => report.settlement));
    if (!live.joined || live.identity === zero || live.identity !== data.users[who].anchor) deny("확정 참여·신원 불일치", 409);
    let reconciled = 0n;
    let confirmedCount = 0n;
    const identities = new Set();
    const items = reports.map((report) => {
      const activity = live.activities[report.settlement];
      const reward = BigInt(report.net) * live.campaign.shareBps / 10_000n;
      const matches = activity && activity.campaignId === BigInt(id) && account(activity.creator) === who &&
        activity.revenueEvidence === report.commitment && activity.netRevenue === BigInt(report.net) &&
        activity.reward === reward && reward > 0n;
      const identity = report.referredIdentity;
      const confirmed = report.finance === "승인" && matches && matchesUse(live, report) && activity.status === 2n &&
        identity && !identities.has(identity);
      if (confirmed) { identities.add(identity); reconciled += reward; confirmedCount++; }
      return { settlement: report.settlement, finance: report.finance, status: confirmed ? "확정" : "검토 중" };
    });
    const balanced = reconciled === live.dashboard.confirmedRewards && confirmedCount === live.dashboard.qualifyingActivities &&
      reconciled <= live.campaign.rewardConfirmed && live.campaign.rewardConfirmed + live.campaign.rewardReserved <= live.campaign.rewardBudget;
    const contentAligned = current.content && live.content.contentHash === current.content.hash;
    const rewardScope = rewardCampaign(id, live.campaign.projectId);
    const approval = data.approvals[userKey(who, id)];
    const grants = rewardSnapshot ? (await rewardSnapshot(who, rewardScope, live.block)).map((grant) => {
      const reconciledGrant = grant.category !== 2n || (balanced && approval &&
        grant.source === approval.source && grant.amount === BigInt(approval.amount) &&
        grant.asset.toLowerCase() === approval.asset && grant.amount <= reconciled);
      return reconciledGrant ? grant : { id: grant.id, status: "대사 보류" };
    }) : [];
    const breakdown = rewardBreakdown(grants);
    return { campaign: scopeKey(id), rewardScope, project: `${scope.chainId}:${scope.registry}:${live.campaign.projectId}`,
      creator: `${scope.chainId}:${scope.creator}:${who}`, block: live.block,
      content: current.content ? { kind: current.content.kind, local: current.content.status, hash: current.content.hash,
        onChain: contentAligned ? live.content.contentStatus : null,
        reviewHash: contentAligned ? live.content.reviewHash : null } : null,
      referrals: live.dashboard.referrals, revoked: live.dashboard.revokedReferrals,
      activeReferrals: live.dashboard.referrals - live.dashboard.revokedReferrals,
      referralCode: contentAligned && current.content.status === "승인" ? live.referral : null,
      verifiedActivities: balanced ? confirmedCount : null, pendingActivities: live.dashboard.pendingActivities,
      productionCommitments: live.dashboard.productionCommitments, estimatedRewards: live.dashboard.estimatedRewards,
      confirmedRewards: balanced ? reconciled : null, reconciliation: balanced ? "MATCH" : "BLOCKED",
      unit: live.unit, reports: items.map((item) => balanced ? item : { ...item, status: "대사 보류" }),
      grants, rewardBreakdown: breakdown, rewardHistory: rewardHistory(grants), payout: { enabled: false,
        legacyCampaignPaid: live.dashboard.paidRewards === 0n ? 0n : null,
        approvals: Object.values(data.approvals).filter((payout) => payout.owner === who && payout.campaign === id),
        records: Object.values(data.payoutReceipts).filter((record) => record.owner === who && record.campaign === id) } };
  }

  async function dispatch(who, action, input, checkSession = () => {}) {
    const commit = (change) => { checkSession(); return save(change); };
    sweep();
    if (action === "prepare") {
      const id = campaign(input.campaign);
      const data = load();
      verified(data, who);
      const user = data.users[who];
      const live = await snapshot(who, id);
      if (!live.live || live.identity !== user.anchor) deny("확정 캠페인·신원 불일치", 409);
      const abi = new ethers.Interface(["function updateProfile(bytes32)", "function joinCampaign(uint256)",
        "function submitContent(uint256,bytes32)"]);
      const content = data.entries[userKey(who, id)]?.content;
      const allowed = {
        profile: user.profile && ["updateProfile", [user.profileHash]],
        join: !live.joined && live.profile !== zero && ["joinCampaign", [id]],
        content: live.joined && content?.status === "승인" && [0n, 3n].includes(live.content.contentStatus) &&
          ["submitContent", [id, content.hash]],
      };
      const call = Object.hasOwn(allowed, input.step) && allowed[input.step];
      if (!call) deny("준비할 수 없는 캠페인 단계", 409);
      checkSession();
      verified(load(), who);
      return { mode: "UNSIGNED_ONLY", chainId: scope.chainId, to: scope.creator,
        from: who, data: abi.encodeFunctionData(...call), block: live.block.hash };
    }
    if (action === "dashboard") {
      const result = await dashboard(who, campaign(input.campaign));
      checkSession();
      return result;
    }
    if (action === "join") {
      const id = campaign(input.campaign);
      verified(load(), who);
      const live = await snapshot(who, id);
      if (!live.live || !live.joined || live.identity === zero) deny("확정 캠페인 참여를 확인하세요.", 409);
      return commit((data) => {
        verified(data, who);
        if (live.identity !== data.users[who].anchor) deny("확정 신원 불일치", 409);
        const key = userKey(who, id);
        if (data.entries[key]) deny("이미 참여했습니다.", 409);
        data.entries[key] = { owner: who, campaign: id, project: live.campaign.projectId.toString(), content: null };
        return { campaign: scopeKey(id) };
      });
    }
    if (action === "prepareExecution") {
      const target = account(input.target);
      requireRole(who, "executor", target);
      const id = campaign(input.campaign);
      const rewardId = digest(input.rewardId);
      const summary = await dashboard(target, id);
      const grant = summary.grants.find((item) => item.id === rewardId);
      if (!grant?.asset || account(grant.recipient) !== target || grant.paid || grant.funded !== grant.amount) {
        deny("검증된 보상 재원이 없습니다.", 409);
      }
      const deadline = uint(input.deadline);
      if (deadline <= BigInt(Math.floor(clock() / 1000)) || deadline >= 2n ** 64n) deny("요청 만료 시간 오류", 409);
      const plan = payoutPlan(scope.chainId, grant.vault, grant, deadline);
      checkSession();
      const prior = load().payoutRequests?.[rewardId];
      if (grant.approval !== plan.digest || prior?.digest !== plan.digest ||
          prior.state !== "재무 심사 완료 · 온체인 승인 필요") deny("확정 온체인 승인과 요청이 다릅니다.", 409);
      if (!verifyPayoutSignature || !await verifyPayoutSignature(target, plan.digest, input.signature)) {
        deny("현재 수령 지갑이 승인된 지급 서명을 확인할 수 없습니다.", 409);
      }
      try {
        if (!checkPayoutRisk) throw Error("Payout risk policy missing");
        await checkPayoutRisk({ from: who, grant, block: summary.block });
      } catch (error) {
        checkSession();
        save((data) => data.audit.push({ owner: target, actor: who, kind: "payout-risk",
          status: "지급 보류", reference: rewardId, time: clock() }));
        deny("운영 정책·장부·트레이스 검증 보류", 409);
      }
      checkSession();
      return { mode: "UNSIGNED_ONLY", to: grant.vault, from: who, chainId: scope.chainId,
        data: executionCalldata(plan.request, input.signature), digest: plan.digest };
    }
    if (action === "payoutRequest" || action === "payoutReview") {
      const review = action === "payoutReview";
      const target = review ? account(input.target) : who;
      if (review) requireRole(who, "finance", target);
      const id = campaign(input.campaign);
      const rewardId = digest(input.rewardId);
      const summary = await dashboard(target, id);
      const grant = summary.grants.find((item) => item.id === rewardId);
      if (!grant?.asset || account(grant.recipient) !== target || grant.paid || grant.funded !== grant.amount) {
        deny("검증된 보상 재원이 없습니다.", 409);
      }
      const now = BigInt(Math.floor(clock() / 1000));
      const deadline = uint(input.deadline);
      if (deadline <= now || deadline > now + 3600n || deadline >= 2n ** 64n) deny("요청 만료 시간 오류", 409);
      const plan = payoutPlan(scope.chainId, grant.vault, grant, deadline);
      if (grant.approval !== zero && grant.approval !== plan.digest) deny("다른 지급 승인이 활성 상태입니다.", 409);
      return commit((data) => {
        verified(data, target);
        data.payoutRequests ??= {};
        const previous = data.payoutRequests[rewardId];
        if (!review) {
          if (previous && BigInt(previous.deadline) > now) deny("유효한 지급 요청이 있습니다.", 409);
          data.payoutRequests[rewardId] = { owner: who, campaign: id, digest: plan.digest,
            deadline: deadline.toString(), state: "재무 심사 대기" };
          return { ...plan, approvalCalldata: undefined, state: "재무 심사 대기", mode: "UNSIGNED_ONLY" };
        }
        if (!previous || previous.owner !== target || previous.campaign !== id ||
            previous.digest !== plan.digest || previous.state !== "재무 심사 대기") deny("요청 또는 nonce 불일치", 409);
        previous.state = "재무 심사 완료 · 온체인 승인 필요";
        return { ...plan, state: previous.state, mode: "UNSIGNED_ONLY" };
      });
    }
    if (action === "payoutApproval") {
      const target = account(input.target);
      requireRole(who, "finance", target);
      const id = campaign(input.campaign);
      const summary = await dashboard(target, id);
      return commit((data) => {
        verified(data, target);
        const key = userKey(target, id);
        if (summary.reconciliation !== "MATCH" || !summary.confirmedRewards || summary.payout.legacyCampaignPaid !== 0n ||
            data.approvals[key]) deny("승인 가능한 대사 잔액이 없습니다.", 409);
        const asset = account(input.asset);
        if (scope.rewardAssets?.[asset] !== summary.unit) deny("승인된 보상 자산·회계 단위 불일치", 409);
        const evidence = digest(input.reference);
        const source = hash([summary.rewardScope, target, asset, summary.confirmedRewards.toString(), evidence, summary.block.hash]);
        data.approvals[key] = { owner: target, recipient: target, chainId: scope.chainId, asset, category: 2,
          campaign: id, rewardScope: summary.rewardScope, amount: summary.confirmedRewards.toString(), source,
          evidence, state: "승인 기록 · 지급 비활성", block: summary.block.hash };
        return data.approvals[key];
      });
    }
    if (action === "financeReview") {
      const target = account(input.target);
      requireRole(who, "finance", target);
      const settlement = digest(input.settlement);
      const prior = load().evidence[settlement];
      const mayReview = (report) => report && (report.finance === "검토 중" ||
        (input.approve === true && report.finance === "승인" && !report.referredIdentity));
      if (prior?.owner !== target || !mayReview(prior)) deny("증빙을 확인하세요.", 409);
      const live = await snapshot(target, prior.campaign, [settlement]);
      const chain = live.activities[settlement];
      if (input.approve === true && (prior.reporter === who || !matchesUse(live, prior) || !chain || chain.status !== 2n || chain.revenueEvidence !== prior.commitment ||
          chain.campaignId !== BigInt(prior.campaign) || account(chain.creator) !== target ||
          chain.netRevenue !== BigInt(prior.net) || chain.reward !== BigInt(prior.net) * live.campaign.shareBps / 10_000n)) {
        deny("확정된 온체인 순수익 증빙 불일치", 409);
      }
      return commit((data) => {
        const report = data.evidence[settlement];
        if (!mayReview(report) || report.reporter === who) deny("이미 검토했습니다.", 409);
        if (input.approve === true) {
          const endorsed = data.entries[userKey(report.owner, report.campaign)]?.content;
          if (endorsed?.status !== "승인" || live.content.contentStatus !== 2n ||
              endorsed.hash !== live.content.contentHash || live.content.reviewHash === zero) {
            deny("콘텐츠 심사 결과가 확정 활동과 일치하지 않습니다.", 409);
          }
          const identity = live.usage[settlement].referredIdentity;
          if (Object.values(data.evidence).some((item) => item.finance === "승인" &&
              item.campaign === report.campaign && item.referredIdentity === identity)) {
            deny("이 캠페인에서 이미 보상한 추천 신원입니다.", 409);
          }
          report.referredIdentity = identity;
        }
        report.finance = input.approve === true ? "승인" : "반려";
        report.review = digest(input.reference);
        return { status: report.finance };
      });
    }
    return commit((data) => {
      switch (action) {
        case "register": {
          if (data.users[who]) deny("이미 등록된 계정입니다.", 409);
          data.users[who] = { status: "등록", profile: null, channels: {}, identityEvidence: null };
          return { fee: "0" };
        }
        case "profile": {
          const user = owner(data, who);
          if (user.status === "활동 정지") deny("정지된 계정", 403);
          user.profile = { name: text(input.name, 80), bio: text(input.bio, 1000),
            portfolio: text(input.portfolio, 1000) };
          user.profileHash = hash([who, secret(), user.profile]);
          return { profileHash: user.profileHash };
        }
        case "identitySubmit": {
          const user = owner(data, who);
          if (!["등록", "활동 정지", "재심사"].includes(user.status)) deny("신원 심사 상태 오류", 409);
          supersede(data, who, "identity", user.identityEvidence);
          user.identityEvidence = { id: secret(), value: text(input.evidence, 4000),
            expiresAt: clock() + retention.identity, status: "검토 중" };
          user.status = "재심사";
          return { status: user.status };
        }
        case "identityReview": {
          const target = account(input.target);
          requireRole(who, "identity", target);
          const user = owner(data, target);
          if (input.suspend === true) {
            if (user.status !== "검증 완료") deny("정지할 수 없는 상태", 409);
            user.status = "활동 정지";
          } else {
            if (user.status !== "재심사" || !user.identityEvidence?.value) deny("재심사 요청이 없습니다.", 409);
            const key = subjectKey(input.subject);
            const anchor = digest(input.anchor);
            if ((data.identities[key] && data.identities[key] !== target) || (user.subject && user.subject !== key) ||
                (user.anchor && user.anchor !== anchor) || Object.entries(data.users)
                  .some(([address, entry]) => address !== target && entry.anchor === anchor)) deny("동일인 중복 또는 변경", 409);
            data.identities[key] = target;
            user.subject = key;
            user.anchor = anchor;
            user.status = "검증 완료";
          }
          return { status: user.status };
        }
        case "channel": {
          const user = owner(data, who);
          if (user.status === "활동 정지") deny("정지된 계정", 403);
          const url = channelUrl(input.platform, input.url);
          const key = sha(url);
          const prior = user.channels[key];
          if ((prior && !prior.purged && prior.status !== "반려") ||
              (data.channels[key] && data.channels[key] !== who)) deny("이미 등록된 채널", 409);
          supersede(data, who, "channel", prior);
          const method = { YouTube: "channel-description", X: "profile-bio", Telegram: "pinned-message", Other: "public-profile" }[input.platform];
          const challenge = `lqc-creator-${secret()}`;
          user.channels[key] = { id: secret(), platform: input.platform, url, method, challenge, evidence: null,
            expiresAt: clock() + retention.challenge, status: "증명 대기" };
          data.channels[key] = who;
          return { id: key, method, challenge, expiresAt: user.channels[key].expiresAt };
        }
        case "channelProof": {
          const channel = owner(data, who).channels[input.id];
          if (!channel || channel.status !== "증명 대기" || input.challenge !== channel.challenge ||
              channelUrl(channel.platform, input.observedUrl) !== channel.url) deny("채널 증명 불일치", 409);
          channel.evidence = text(input.evidence, 4000);
          channel.status = "검토 중";
          return { status: channel.status };
        }
        case "channelReview": {
          const target = account(input.target);
          requireRole(who, "identity", target);
          const channel = owner(data, target).channels[input.id];
          if (!channel || channel.status !== "검토 중") deny("채널 검토 상태 오류", 409);
          if (input.approve === true && (input.challenge !== channel.challenge || input.method !== channel.method ||
              channelUrl(channel.platform, input.observedUrl) !== channel.url)) deny("관찰한 채널 증명이 다릅니다.", 409);
          channel.status = input.approve === true ? "검증 완료" : "반려";
          channel.expiresAt = clock() + retention.channel;
          if (channel.status === "반려") delete data.channels[input.id];
          return { status: channel.status, expiresAt: channel.expiresAt };
        }
        case "deleteRequest": {
          const id = input.kind === "content" ? campaign(input.id) : input.id;
          const record = evidenceSlot(data, who, input.kind, id, userKey(who, id));
          if (!record || record.purged || Object.values(data.deletions)
            .some((request) => request.record === record.id && request.status === "요청")) deny("삭제할 자료가 없습니다.", 409);
          const requestId = secret();
          data.deletions[requestId] = { owner: who, kind: input.kind, id, record: record.id, status: "요청", at: clock() };
          return { requestId, status: "요청" };
        }
        case "deleteProcess": {
          const request = data.deletions[input.requestId];
          if (!request || request.status !== "요청") deny("삭제 요청을 확인하세요.", 409);
          requireRole(who, "privacy", request.owner);
          const record = evidenceSlot(data, request.owner, request.kind, request.id, userKey(request.owner, request.id));
          if (!record || record.id !== request.record || record.purged) deny("증빙 버전이 다릅니다.", 409);
          eraseEvidence(data, request.owner, request.kind, record, who, clock(), "삭제 완료", digest(input.reference));
          request.status = "삭제 완료";
          request.processedAt = clock();
          return { status: request.status };
        }
        case "submit": {
          verified(data, who);
          const id = campaign(input.campaign);
          const entry = data.entries[userKey(who, id)];
          if (!entry || (entry.content && !["반려", "삭제 완료", "기간 만료"].includes(entry.content.status))) deny("참여 또는 제출 상태 오류", 409);
          const body = text(input.material, 8000);
          if (!activityKinds.has(input.kind)) deny("활동 유형을 확인하세요.");
          const contentHash = hash([scopeKey(id), who, input.kind, secret(), body]);
          supersede(data, who, "content", entry.content);
          entry.content = { id: secret(), body, kind: input.kind, hash: contentHash, status: "검토 중",
            expiresAt: clock() + retention.content };
          return { hash: contentHash };
        }
        case "appeal": {
          verified(data, who);
          const entry = data.entries[userKey(who, campaign(input.campaign))]?.content;
          if (!entry || entry.status !== "반려" || entry.appealed || entry.hash !== digest(input.hash)) deny("이의신청 대상 불일치", 409);
          entry.appealed = true;
          entry.appeal = text(input.evidence, 4000);
          entry.priorReview = entry.review;
          entry.status = "이의신청 검토 중";
          return { status: entry.status };
        }
        case "contentReview":
        case "appealReview": {
          const target = account(input.target);
          const appeal = action === "appealReview";
          requireRole(who, appeal ? "appeal" : "content", target);
          verified(data, target);
          const content = data.entries[userKey(target, campaign(input.campaign))]?.content;
          if (!content || !content.body || content.status !== (appeal ? "이의신청 검토 중" : "검토 중") ||
              content.hash !== digest(input.hash)) deny("제출 버전 불일치", 409);
          if (input.approve === true) {
            const fingerprint = sha(content.body.normalize("NFKC").trim().replace(/\s+/g, " "));
            if (data.approvedContent[fingerprint]) deny("이미 승인된 콘텐츠입니다.", 409);
            data.approvedContent[fingerprint] = content.hash;
          }
          content.status = input.approve === true ? "승인" : "반려";
          content.review = text(input.evidence, 4000);
          return { status: content.status };
        }
        case "report": {
          const target = account(input.target);
          requireRole(who, "revenue", target);
          verified(data, target);
          const id = campaign(input.campaign);
          const settlement = digest(input.settlement);
          const source = digest(input.source);
          const gross = uint(input.gross);
          const costs = uint(input.costs);
          if (!data.entries[userKey(target, id)] || data.evidence[settlement] || data.sources[source] || gross <= costs ||
              Object.values(data.evidence).filter((item) => item.owner === target && item.campaign === id).length >= 64) {
            deny("중복, 보고 한도 또는 순수익 오류", 409);
          }
          const net = gross - costs;
          const intent = digest(input.intent);
          const receipt = digest(input.receipt);
          if (Object.values(data.evidence).some((item) => item.intent === intent || item.receipt === receipt)) {
            deny("이미 보고한 실행 Intent 또는 영수증입니다.", 409);
          }
          const executedAt = uint(input.executedAt).toString();
          const commitment = hash(["LQC Creator Revenue V2", scopeKey(id), target, settlement, source, intent, receipt,
            executedAt, gross.toString(), costs.toString()]);
          data.evidence[settlement] = { owner: target, campaign: id, settlement, source, intent, receipt, executedAt, reporter: who, net: net.toString(),
            gross: gross.toString(), costs: costs.toString(), commitment, finance: "검토 중" };
          data.sources[source] = settlement;
          return { commitment };
        }
        default: deny("지원하지 않는 기능", 404);
      }
    });
  }

  function readWorkspace(who, query) {
    const data = sweep();
    const target = query.target ? account(query.target) : who;
    if (query.kind === "identity") {
      requireRole(who, "identity", target);
      const user = owner(data, target);
      return { evidence: user.identityEvidence?.value ?? null, expiresAt: user.identityEvidence?.expiresAt, status: user.status, channels: user.channels };
    }
    const id = query.campaign ? campaign(query.campaign) : null;
    if (["content", "appeal"].includes(query.kind)) {
      requireRole(who, query.kind, target);
      verified(data, target);
      const material = data.entries[userKey(target, id)]?.content;
      if (!material?.body || (query.kind === "appeal" && !material.appealed)) deny("열람할 자료가 없습니다.", 404);
      return material;
    }
    if (query.kind === "finance") {
      requireRole(who, "finance", target);
      verified(data, target);
      return Object.values(data.evidence).filter((report) => report.owner === target && report.campaign === id);
    }
    if (query.kind === "deletions") {
      if (target !== who) requireRole(who, "privacy", target);
      return { requests: Object.entries(data.deletions).filter(([, entry]) => entry.owner === target)
        .map(([requestId, entry]) => ({ requestId, ...entry })),
      audit: data.audit.filter((entry) => entry.owner === target) };
    }
    if (target !== who) deny("본인의 자료만 열람할 수 있습니다.", 403);
    if (query.kind === "own-content") {
      verified(data, who);
      const material = data.entries[userKey(who, id)]?.content;
      if (!material?.body) deny("열람할 자료가 없습니다.", 404);
      return material;
    }
    const user = data.users[who];
    if (!user) return { registered: false };
    return { registered: true, status: user.status, profile: user.profile, channels: Object.entries(user.channels)
      .map(([id, { platform, url, status, method, expiresAt }]) => ({ id, platform, url, status, method, expiresAt })),
      entries: Object.values(data.entries).filter((entry) => entry.owner === who).map(({ campaign, project, content }) =>
        ({ campaign, project, content: content ? { hash: content.hash, status: content.status } : null })) };
  }
  function read(who, query) {
    const result = readWorkspace(who, query);
    if (["identity", "content", "own-content", "appeal", "finance"].includes(query.kind)) {
      save((data) => data.audit.push({
        owner: query.target ? account(query.target) : who, actor: who, kind: query.kind,
        campaign: query.campaign || null, status: "접근 승인", time: clock(),
      }));
    }
    return result;
  }
  return {
    close: () => db.close(),
    purgeExpired: () => { sweep(); },
    challenge(address) {
      limited(transient);
      const who = account(address);
      const expires = clock() + 120_000;
      const nonce = secret();
      const message = `LQC Creator Hub sign-in\n${scope.origin}\nChain: ${scope.chainId}\nCreator: ${scope.creator}\nAccount: ${who}\nNonce: ${nonce}\nExpires: ${expires}\nThis message grants no transaction permission.`;
      transient.set(nonce, { who, expires, message });
      return { message, nonce, chainId: scope.chainId };
    },
    async login(address, nonce, signature) {
      const who = account(address);
      const challenge = transient.get(nonce);
      if (!challenge || challenge.who !== who) deny("인증에 실패했습니다.", 401);
      transient.delete(nonce);
      if (challenge.expires <= clock() || !(await verifyWallet(who, challenge.message, signature)) ||
          challenge.expires <= clock()) deny("인증에 실패했습니다.", 401);
      limited(sessions);
      const token = secret();
      sessions.set(sha(token), { who, expires: clock() + 900_000 });
      return token;
    },
    session(token) {
      const session = token && sessions.get(sha(token));
      if (!session || session.expires <= clock()) deny("로그인이 필요합니다.", 401);
      return session.who;
    },
    logout(token) { if (token) sessions.delete(sha(token)); },
    dispatch, read,
  };
}
