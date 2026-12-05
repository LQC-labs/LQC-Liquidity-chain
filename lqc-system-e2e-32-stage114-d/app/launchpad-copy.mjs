const messages = {
    creatorNetwork: ['Creator Network', 'Creator Network'],
    spaceNetwork: ['Space Network', 'Space Network'],
    networkNav: ['서비스', 'Services'],
    networkProject: ['연결된 Launchpad 프로젝트', 'Linked Launchpad project'],
    projectUnlinked: ['공개 연결을 확인할 수 없는 프로젝트입니다.', 'A published link for this project could not be confirmed.'],
    spaceProfile: ['Space 프로필', 'Space profile'],
    publicName: ['공개 이름', 'Public name'],
    profileLink: ['프로필 링크', 'Profile link'],
    communityRoles: ['커뮤니티 역할', 'Community roles'],
    manager: ['커뮤니티 운영자', 'Community manager'],
    participant: ['일반 참여자', 'Participant'],
    managerScope: ['커뮤니티 관리와 가입 검토', 'Community operations and membership review'],
    participantScope: ['커뮤니티 활동과 기여', 'Community activity and contributions'],
    roleHelp: ['역할 안내입니다. 현재 계정의 역할은 미확인입니다.', 'These are role descriptions. Your account role is unconfirmed.'],
    contributions: ['공개 기여 내역', 'Published contributions'],
    noContributions: ['공개된 기여 내역이 없습니다.', 'No contributions have been published.'],
    registered: ['등록됨', 'Registered'],
    inReview: ['검토 중', 'In review'],
    content: ['콘텐츠', 'Content'],
    promotion: ['프로젝트 홍보', 'Project promotion'],
    communityActivity: ['커뮤니티 활동', 'Community activity'],
    verifiedRewards: ['검증된 보상 조회', 'Verified rewards'],
    rewardUnavailable: ['이 화면에 연결된 검증 보상 출처가 없습니다.', 'No verified reward source is linked to this view.'],
    home: ['거래 서비스', 'Trading services'],
    language: ['언어', 'Language'],
    intro: ['프로젝트 심사, 출시 일정과 참여 상태를 확인하세요.', 'Review project decisions, launch schedules and participation status.'],
    projects: ['프로젝트', 'Projects'],
    selectProject: ['공개 프로젝트', 'Published project'],
    loading: ['공개 정보를 확인 중입니다.', 'Checking published information.'],
    empty: ['공개된 프로젝트 정보가 없습니다.', 'No project information has been published.'],
    unavailable: ['프로젝트 정보를 불러올 수 없습니다.', 'Project information could not be loaded.'],
    application: ['신청 상태', 'Application'],
    reviewState: ['심사 상태', 'Review'],
    opens: ['출시 시작', 'Launch opens'],
    closes: ['출시 종료', 'Launch closes'],
    unknown: ['미확인', 'Unconfirmed'],
    draft: ['초안', 'Draft'],
    submitted: ['제출됨', 'Submitted'],
    pending: ['심사 대기', 'Pending review'],
    approved: ['승인됨', 'Approved'],
    rejected: ['거절됨', 'Rejected'],
    participation: ['참여 상태', 'Participation'],
    paused: ['신규 판매 참여 보류', 'New sale participation is on hold'],
    eligibility: ['선택한 판매의 지갑 참여 자격', 'Wallet eligibility for selected sale'],
    saleReadiness: ['선택한 판매의 조건', 'Conditions for selected sale'],
    eligibilityHelp: ['검토된 판매의 지갑 정보를 갱신하면 판매 조건을 확인할 수 있습니다.', 'Refresh your wallet for a reviewed sale to check its conditions.'],
    eligible: ['자격 확인됨', 'Eligibility verified'],
    conditionsMet: ['판매 조건 충족', 'Sale conditions met'],
    conditionsUnmet: ['판매 조건 미충족', 'Sale conditions not met'],
    noCapacity: ['참여 가능 한도 없음', 'No available participation capacity'],
    connections: ['Creator 및 Space', 'Creator and Space'],
    profile: ['Creator 프로필', 'Creator profile'],
    activity: ['홍보 및 기여 내역', 'Promotion and contributions'],
    community: ['프로젝트 커뮤니티', 'Project community'],
    unlinked: ['연결 미확인', 'Link unconfirmed'],
    openLink: ['열기', 'Open'],
    claims: ['기존 판매 청구 및 환불', 'Claims and refunds for existing sales'],
    reviewedSales: ['검토된 판매', 'Reviewed sale'],
    connect: ['지갑 연결 / 갱신', 'Connect / refresh wallet'],
    payout: ['참여자 지급', 'Participant settlement'],
    operation: ['작업', 'Action'],
    claim: ['토큰 청구', 'Claim tokens'],
    refund: ['환불', 'Refund'],
    reviewTx: ['거래 검토', 'Review transaction'],
    submitTx: ['지갑에서 거래 제출', 'Submit in wallet'],
    history: ['거래 기록', 'Transaction history'],
    txHash: ['거래 해시 (선택)', 'Transaction hash (optional)'],
    salesEmpty: ['검토된 BSC97 판매가 등록되면 청구와 환불을 확인할 수 있습니다.', 'Claims and refunds become available when a reviewed BSC97 sale is configured.'],
    configError: ['BSC97 판매 설정을 확인할 수 없습니다.', 'The BSC97 sale configuration could not be verified.'],
    walletRequired: ['BSC97에 연결할 수 있는 지갑을 열어 주세요.', 'Open a wallet that can connect to BSC97.'],
    refreshWallet: ['지갑 연결 및 판매 상태를 다시 확인하세요.', 'Refresh to check wallet and sale status.'],
    sale: ['판매', 'Sale'],
    claimable: ['청구 가능', 'Claimable'],
    refundable: ['환불 가능', 'Refundable'],
    hashUnknown: ['거래 해시 미확인', 'Transaction hash unconfirmed'],
    checkTx: ['확정 거래 확인', 'Check confirmed transaction'],
    confirmed: ['거래 완료 · 영수증과 장부 일치', 'Transaction complete · receipt matches journal'],
    failed: ['확정 거래 실패', 'Confirmed transaction failed'],
    rejectedTx: ['지갑 요청 거부', 'Wallet request rejected'],
    recoveryPending: ['거래 상태를 확인할 수 없습니다.', 'Transaction status could not be verified.'],
    walletError: ['지갑 또는 판매 상태를 확인하세요.', 'Check your wallet or sale status.'],
    gas: ['예상 가스 비용', 'Estimated gas cost'],
    legacyFactory: ['기존 Factory', 'Legacy factory'],
    newFactory: ['신규 Factory', 'New factory'],
    projectName: ['프로젝트', 'Project'],
    rejectedWallet: ['지갑에서 요청을 취소했습니다.', 'The wallet request was cancelled.'],
    disconnectedWallet: ['지갑 연결이 끊겼습니다. 제출 여부를 먼저 확인하세요.', 'Wallet disconnected. Check whether the transaction was submitted first.'],
    wrongChain: ['BSC97 네트워크에 연결하세요.', 'Connect to BSC97.'],
    pendingTx: ['미확정 거래가 있습니다. 먼저 거래 기록을 확인하세요.', 'A transaction is pending. Check the transaction history first.'],
    submittedTx: ['제출됨 · 확정 대기', 'Submitted · awaiting confirmation'],
};
const key = 'lqc-flow-locale';

export const koreanCopy = id => messages[id][0];

export function mountCopy(doc, extra = {}) {
    const picker = doc.getElementById('language');
    try {
        picker.value = localStorage.getItem(key) === 'en' ? 'en' : 'ko';
    } catch {
        picker.value = 'ko';
    }
    const t = id => (extra[id] ?? messages[id])[picker.value === 'en' ? 1 : 0];
    function render() {
        doc.documentElement.lang = picker.value;
        for (const node of doc.querySelectorAll('[data-copy]')) node.textContent = t(node.dataset.copy);
        for (const node of doc.querySelectorAll('[data-copy-aria]')) node.setAttribute('aria-label', t(node.dataset.copyAria));
        window.dispatchEvent(new CustomEvent('lqc:localechange'));
    }
    picker.addEventListener('change', () => {
        try { localStorage.setItem(key, picker.value); } catch { /* Keep the current selection. */ }
        render();
    });
    render();
    return t;
}
