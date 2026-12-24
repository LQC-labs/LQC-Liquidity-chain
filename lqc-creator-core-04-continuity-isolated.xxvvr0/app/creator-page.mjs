import { walletSession } from "./wallet-session.mjs";
const notice = document.querySelector("#notice");
const output = document.querySelector("#result");
const summary = document.querySelector("#summary");
const labels = {
  activeReferrals: "유효 동의 유입", revoked: "철회된 유입", verifiedActivities: "확정 활동",
  pendingActivities: "검토 중 활동", productionCommitments: "제작비 약정",
  estimatedRewards: "예상 보상", confirmedRewards: "확정 보상",
};
function showDashboard(view) {
  const list = document.createElement("dl");
  for (const [key, label] of Object.entries(labels)) {
    const name = document.createElement("dt");
    const value = document.createElement("dd");
    name.textContent = label;
    value.textContent = view[key] ?? "대사 보류";
    list.append(name, value);
  }
  summary.append(list);
  for (const row of view.rewardBreakdown ?? []) {
    const line = document.createElement("p");
    line.textContent = `${["제작비", "활동 보상", "순수익 배분"][Number(row.category)]} · ${row.asset} · 확정 ${row.confirmed} · 청구 가능 ${row.claimable} · 지급 예정 ${row.scheduled} · 지급 완료 ${row.paid} · 영수증 확인 대기 ${row.evidencePending}`;
    summary.append(line);
  }
  for (const entry of view.rewardHistory ?? []) {
    const line = document.createElement("p");
    line.textContent = `${entry.status} · 보상 ID ${entry.rewardId}${entry.transactionHash ?
      " · 거래 " + entry.transactionHash + " · 로그 " + entry.logIndex : ""}`;
    summary.append(line);
  }
  for (const grant of view.grants ?? []) {
    const line = document.createElement("p");
    line.textContent = grant.asset ?
      `${["제작비", "활동 보상", "순수익 배분"][Number(grant.category)]} · 체인 ${grant.chainId} · ${grant.asset} · 확정 ${grant.amount} · 재원 확보 ${grant.funded} · 청구 가능 ${grant.claimable} · 지급 완료 ${grant.paidAmount ?? 0} · ${grant.status ?? "확정"} · 지급 지갑 ${grant.recipient} · ID ${grant.id}` :
      `${grant.status} · ID ${grant.id}`;
    summary.append(line);
  }
  summary.hidden = false;
}
const show = async (run) => {
  output.textContent = "";
  summary.replaceChildren();
  summary.hidden = true;
  notice.textContent = "처리 중";
  try {
    const epoch = wallet?.generation();
    const result = await run();
    if (epoch !== wallet?.generation()) return;
    if (result.reconciliation) showDashboard(result);
    output.textContent = JSON.stringify(result, null, 2);
    notice.textContent = "완료";
  } catch (error) { notice.textContent = error.message; }
};
async function transport(path, data) {
  if (!["challenge", "login", "logout"].includes(path) && !wallet?.current()) throw Error("지갑 연결이 필요합니다.");
  const response = await fetch(`/api/${path}`, data ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data),
  } : undefined);
  const result = await response.json();
  if (!response.ok) throw Error(result.error);
  return result;
}
async function api(path, data) {
  if (["challenge", "login", "logout", "register"].includes(path)) return transport(path, data);
  if (!wallet?.current()) throw Error("지갑 연결이 필요합니다.");
  const [name, query] = path.split("?", 2);
  const action = name === "workspace" ? "readWorkspace" : name;
  const payload = name === "workspace" ? Object.fromEntries(new URLSearchParams(query)) : data;
  const challenge = await transport("stepUp", { action, payload });
  const signature = await wallet.signOperation(challenge);
  return transport(action, { payload, proof: { nonce: challenge.nonce, signature } });
}
const refresh = () => api("workspace");
document.querySelector("#refresh").onclick = () => show(refresh);
document.querySelector("#register").onclick = () => show(async () => { await api("register", {}); return refresh(); });
const clear = () => {
  output.textContent = "";
  summary.replaceChildren();
  summary.hidden = true;
  notice.textContent = "지갑을 다시 연결하세요.";
};
const wallet = window.ethereum ? walletSession({ provider: window.ethereum, api, clear }) : null;
document.querySelector("#logout").onclick = () => wallet?.reset().catch(() => {});
document.querySelector("#login").onclick = async () => {
  try {
    if (!wallet) throw Error("로컬 테스트 지갑이 필요합니다.");
    await wallet.connect();
    notice.textContent = "지갑 연결 완료. 내 활동 조회 시 작업 서명이 필요합니다.";
  } catch (error) { notice.textContent = error.message; }
};
const formData = (form) => Object.fromEntries(Array.from(new FormData(form), ([key, value]) =>
  [key, key === "approve" || key === "suspend" ? value === "on" : value]));
for (const form of document.querySelectorAll("form[data-action]")) {
  form.onsubmit = (event) => { event.preventDefault(); show(() => api(form.dataset.action, formData(form))); };
}
document.querySelector("#review-read").onsubmit = (event) => {
  event.preventDefault();
  show(() => api("workspace?" + new URLSearchParams(formData(event.currentTarget))));
};
document.querySelector("#own-content").onsubmit = (event) => {
  event.preventDefault();
  const query = new URLSearchParams({ ...formData(event.currentTarget), kind: "own-content" });
  show(() => api("workspace?" + query));
};
document.querySelector("#deletion-history").onclick = () => show(() => api("workspace?kind=deletions"));
const review = document.querySelector("#review");
const operations = {
  identityReview: [["subject", "검증기관의 불투명 식별자"], ["anchor", "온체인 검증 식별자"], ["suspend", "활동 정지"]],
  channelReview: [["id", "채널 ID"], ["method", "관찰 방식"], ["observedUrl", "관찰 채널 주소"],
    ["challenge", "관찰 코드"], ["approve", "승인"]],
  appealReview: [["campaign", "캠페인 ID"], ["hash", "제출 해시"], ["evidence", "이의신청 검토 근거"], ["approve", "승인"]],
  deleteProcess: [["requestId", "삭제 요청 ID"], ["reference", "처리 근거 해시"]],
  contentReview: [["campaign", "캠페인 ID"], ["hash", "제출 해시"], ["evidence", "검토 근거"], ["approve", "승인"]],
  report: [["campaign", "캠페인 ID"], ["settlement", "정산 ID"], ["source", "정산 근거 해시"], ["intent", "실행 Intent 해시"], ["receipt", "영수증 해시"], ["executedAt", "실행 시각 (Unix 초)"], ["gross", "총수익"], ["costs", "직접 비용"]],
  financeReview: [["settlement", "정산 ID"], ["reference", "검토 근거 해시"], ["approve", "승인"]],
  prepareExecution: [["campaign", "캠페인 ID"], ["rewardId", "보상 ID"], ["deadline", "만료 시각 (Unix 초)"], ["signature", "수령 지갑의 EIP-712 서명"]],
  payoutReview: [["campaign", "캠페인 ID"], ["rewardId", "보상 ID"], ["deadline", "만료 시각 (Unix 초)"]],
  payoutApproval: [["campaign", "캠페인 ID"], ["reference", "승인 근거 해시"], ["asset", "승인 보상 토큰 주소"]],
};
function fields() {
  const area = document.querySelector("#review-fields");
  area.replaceChildren();
  const operation = review.elements.operation.value;
  const target = operation === "deleteProcess" ? [] : [["target", "참여자 주소"]];
  for (const [key, title] of [...target, ...operations[operation]]) {
    const label = document.createElement("label");
    const input = document.createElement("input");
    label.textContent = title + " ";
    input.name = key;
    input.type = ["approve", "suspend"].includes(key) ? "checkbox" : "text";
    label.append(input);
    area.append(label);
  }
}
review.elements.operation.onchange = fields;
review.onsubmit = (event) => {
  event.preventDefault();
  const { operation, ...data } = formData(review);
  show(() => api(operation, data));
};
fields();
