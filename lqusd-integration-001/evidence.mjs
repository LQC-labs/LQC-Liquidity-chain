// Generated from preserved synthetic audit fixtures by generate-fixture.py.
export default {
  "source": "SYNTHETIC",
  "wallet": {
    "account": "alpha",
    "chains": [
      {
        "chain": 19001,
        "decimals": 6,
        "gross": "1050001",
        "available": "1049880"
      },
      {
        "chain": 19002,
        "decimals": 8,
        "gross": "234567899",
        "available": "234567749"
      }
    ],
    "subtotal": "339567999",
    "decimals": 8
  },
  "backing": {
    "decimals": 2,
    "reserve": "1000",
    "liability": "1000",
    "unpaid": "30",
    "requested": 1,
    "supplies": [
      {
        "chainId": 19001,
        "decimals": 2,
        "issued": "1000",
        "outstanding": "950",
        "circulating": "850"
      },
      {
        "chainId": 19002,
        "decimals": 2,
        "issued": "70",
        "outstanding": "70",
        "circulating": "70"
      }
    ]
  },
  "settlementServices": {
    "SPOT": 1,
    "FUTURES": 1,
    "LENDING": 1,
    "INTENT": 1
  }
};
