window.LQC_REWARD_FIXTURES = {
  "scope": "synthetic-ui-design-only",
  "projects": [
    {
      "projectId": "demo-p1",
      "title": {
        "ko": "예시 프로젝트",
        "en": "Example project"
      },
      "stage": "development",
      "verification": "reviewed",
      "verifiedProgress": null,
      "homepage": null,
      "publicCommunity": null,
      "category": "community",
      "summary": {
        "ko": "공개 콘텐츠와 커뮤니티 협업을 검토하는 합성 프로젝트입니다.",
        "en": "A synthetic project for reviewing public content and community collaboration."
      },
      "milestone": {
        "ko": "공개 자료 초안 검토",
        "en": "Review of draft public materials"
      },
      "lastUpdate": "2026-12-08"
    },
    {
      "projectId": "demo-p2",
      "title": {
        "ko": "개발 문서 카탈로그",
        "en": "Developer documentation catalog"
      },
      "summary": {
        "ko": "자료 검증을 기다리는 합성 프로젝트입니다.",
        "en": "A synthetic project awaiting source verification."
      },
      "category": "documentation",
      "stage": "review",
      "verification": "unknown",
      "milestone": null,
      "lastUpdate": null,
      "homepage": null,
      "publicCommunity": null
    }
  ],
  "profiles": [
    {
      "profileId": "demo-public-profile",
      "displayName": {
        "ko": "예시 기여자",
        "en": "Demo contributor"
      },
      "visibility": "approved-synthetic",
      "roles": [
        "creator",
        "spaceOperator"
      ],
      "publicChannels": [],
      "bio": {
        "ko": "프로젝트 문서와 커뮤니티 활동에 참여합니다.",
        "en": "Contributes to project documentation and community activities."
      }
    }
  ],
  "activities": [
    {
      "activityId": "demo-content-1",
      "projectId": "demo-p1",
      "profileId": "demo-public-profile",
      "roleId": "creator",
      "category": "content",
      "status": "published-synthetic",
      "title": {
        "ko": "공개 가이드 초안",
        "en": "Public guide draft"
      },
      "participantCount": null,
      "contentCount": 1,
      "period": "2026-12"
    },
    {
      "activityId": "demo-space-1",
      "projectId": "demo-p1",
      "profileId": "demo-public-profile",
      "roleId": "spaceOperator",
      "category": "community",
      "status": "published-synthetic",
      "growthMetric": null,
      "title": {
        "ko": "문서 검토 모임",
        "en": "Documentation review session"
      },
      "participantCount": 24,
      "contentCount": 3,
      "period": "2026-12"
    },
    {
      "activityId": "demo-content-2",
      "projectId": "demo-p1",
      "profileId": "demo-public-profile",
      "roleId": "creator",
      "category": "promotion",
      "status": "published-synthetic",
      "period": "2026-12",
      "title": {
        "ko": "프로젝트 소개 콘텐츠",
        "en": "Project introduction"
      }
    },
    {
      "activityId": "demo-content-3",
      "projectId": "demo-p1",
      "profileId": "demo-public-profile",
      "roleId": "creator",
      "category": "marketing",
      "status": "published-synthetic",
      "period": "2026-12",
      "title": {
        "ko": "공개 캠페인 회고",
        "en": "Campaign retrospective"
      }
    },
    {
      "activityId": "demo-content-4",
      "projectId": "demo-p1",
      "profileId": "demo-public-profile",
      "roleId": "creator",
      "category": "community",
      "status": "published-synthetic",
      "period": "2026-12",
      "title": {
        "ko": "프로젝트 질의응답",
        "en": "Project Q&A"
      }
    }
  ],
  "tokens": [
    {
      "assetId": "demo-token-6",
      "decimals": 6,
      "symbol": "DEMO-6"
    },
    {
      "assetId": "demo-token-18",
      "decimals": 18,
      "symbol": "DEMO-18"
    }
  ],
  "sources": [
    {
      "originKey": "demo-book:origin-1",
      "projectId": "demo-p1",
      "assetId": "demo-token-6",
      "capUnits": "9000000",
      "allocations": [
        {
          "allocationId": "demo-creator-1",
          "recipientId": "demo-recipient",
          "roleId": "creator"
        },
        {
          "allocationId": "demo-space-1",
          "recipientId": "demo-recipient",
          "roleId": "spaceOperator"
        }
      ]
    },
    {
      "originKey": "demo-book:origin-2",
      "projectId": "demo-p1",
      "assetId": "demo-token-18",
      "capUnits": "1000000000000000001",
      "allocations": [
        {
          "allocationId": "demo-paid-1",
          "recipientId": "demo-recipient",
          "roleId": "creator"
        }
      ]
    },
    {
      "originKey": "demo-book:estimate",
      "projectId": "demo-p2",
      "assetId": "demo-token-18",
      "capUnits": null,
      "allocations": [
        {
          "allocationId": "demo-estimate-1",
          "recipientId": "demo-recipient",
          "roleId": "creator"
        }
      ]
    }
  ],
  "rewardRecords": [
    {
      "rewardId": "demo-r1",
      "projectId": "demo-p1",
      "originKey": "demo-book:origin-1",
      "allocationId": "demo-creator-1",
      "recipientId": "demo-recipient",
      "roleId": "creator",
      "assetId": "demo-token-6",
      "revision": 1,
      "state": "EXPECTED",
      "units": "7000001",
      "evidenceRef": "synthetic-estimate"
    },
    {
      "rewardId": "demo-r1",
      "projectId": "demo-p1",
      "originKey": "demo-book:origin-1",
      "allocationId": "demo-creator-1",
      "recipientId": "demo-recipient",
      "roleId": "creator",
      "assetId": "demo-token-6",
      "revision": 2,
      "state": "CONFIRMED",
      "units": "6000001",
      "evidenceRef": "synthetic-confirmation"
    },
    {
      "rewardId": "demo-r2",
      "projectId": "demo-p1",
      "originKey": "demo-book:origin-1",
      "allocationId": "demo-space-1",
      "recipientId": "demo-recipient",
      "roleId": "spaceOperator",
      "assetId": "demo-token-6",
      "revision": 1,
      "state": "CONFIRMED",
      "units": "2000000",
      "evidenceRef": "synthetic-space-confirmation"
    },
    {
      "rewardId": "demo-r3",
      "projectId": "demo-p1",
      "originKey": "demo-book:origin-2",
      "allocationId": "demo-paid-1",
      "recipientId": "demo-recipient",
      "roleId": "creator",
      "assetId": "demo-token-18",
      "revision": 1,
      "state": "CONFIRMED",
      "units": "1000000000000000001",
      "evidenceRef": "synthetic-paid-entitlement"
    },
    {
      "rewardId": "demo-r3",
      "projectId": "demo-p1",
      "originKey": "demo-book:origin-2",
      "allocationId": "demo-paid-1",
      "recipientId": "demo-recipient",
      "roleId": "creator",
      "assetId": "demo-token-18",
      "revision": 2,
      "state": "PAID",
      "units": "1000000000000000001",
      "evidenceRef": "synthetic-paid-example"
    },
    {
      "rewardId": "demo-r4",
      "projectId": "demo-p1",
      "originKey": "demo-book:unknown",
      "allocationId": "demo-unknown",
      "recipientId": "demo-recipient",
      "roleId": "spaceOperator",
      "assetId": "demo-token-18",
      "revision": 1,
      "state": "UNKNOWN",
      "units": null,
      "evidenceRef": null
    },
    {
      "rewardId": "demo-r5",
      "projectId": "demo-p2",
      "originKey": "demo-book:estimate",
      "allocationId": "demo-estimate-1",
      "recipientId": "demo-recipient",
      "roleId": "creator",
      "assetId": "demo-token-18",
      "revision": 1,
      "state": "EXPECTED",
      "units": "0",
      "evidenceRef": "synthetic-zero-estimate"
    }
  ],
  "designExpectations": {
    "confirmedUnpaidByAsset": {
      "demo-token-6": "8000001"
    },
    "displayedPaidHistory": {
      "demo-token-18": "1000000000000000001"
    },
    "walletDelta": "0",
    "activePayouts": 0
  },
  "recipientScope": "demo-recipient",
  "workspace": [
    {
      "taskId": "task-1",
      "projectId": "demo-p1",
      "state": "review",
      "title": {
        "ko": "공개 안내 문서 검토",
        "en": "Review public guide"
      }
    }
  ],
  "evidence": [
    {
      "evidenceRef": "synthetic-estimate",
      "rewardId": "demo-r1",
      "originKey": "demo-book:origin-1",
      "allocationId": "demo-creator-1",
      "recipientId": "demo-recipient",
      "roleId": "creator",
      "projectId": "demo-p1",
      "assetId": "demo-token-6",
      "revision": 1,
      "state": "EXPECTED",
      "units": "7000001"
    },
    {
      "evidenceRef": "synthetic-confirmation",
      "rewardId": "demo-r1",
      "originKey": "demo-book:origin-1",
      "allocationId": "demo-creator-1",
      "recipientId": "demo-recipient",
      "roleId": "creator",
      "projectId": "demo-p1",
      "assetId": "demo-token-6",
      "revision": 2,
      "state": "CONFIRMED",
      "units": "6000001"
    },
    {
      "evidenceRef": "synthetic-space-confirmation",
      "rewardId": "demo-r2",
      "originKey": "demo-book:origin-1",
      "allocationId": "demo-space-1",
      "recipientId": "demo-recipient",
      "roleId": "spaceOperator",
      "projectId": "demo-p1",
      "assetId": "demo-token-6",
      "revision": 1,
      "state": "CONFIRMED",
      "units": "2000000"
    },
    {
      "evidenceRef": "synthetic-paid-entitlement",
      "rewardId": "demo-r3",
      "originKey": "demo-book:origin-2",
      "allocationId": "demo-paid-1",
      "recipientId": "demo-recipient",
      "roleId": "creator",
      "projectId": "demo-p1",
      "assetId": "demo-token-18",
      "revision": 1,
      "state": "CONFIRMED",
      "units": "1000000000000000001"
    },
    {
      "evidenceRef": "synthetic-paid-example",
      "rewardId": "demo-r3",
      "originKey": "demo-book:origin-2",
      "allocationId": "demo-paid-1",
      "recipientId": "demo-recipient",
      "roleId": "creator",
      "projectId": "demo-p1",
      "assetId": "demo-token-18",
      "revision": 2,
      "state": "PAID",
      "units": "1000000000000000001"
    },
    {
      "evidenceRef": "synthetic-zero-estimate",
      "rewardId": "demo-r5",
      "originKey": "demo-book:estimate",
      "allocationId": "demo-estimate-1",
      "recipientId": "demo-recipient",
      "roleId": "creator",
      "projectId": "demo-p2",
      "assetId": "demo-token-18",
      "revision": 1,
      "state": "EXPECTED",
      "units": "0"
    }
  ],
  "verifiedAt": "2026-12-08"
};
