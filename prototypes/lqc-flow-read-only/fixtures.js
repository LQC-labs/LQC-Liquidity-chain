window.LQC_FIXTURES = {
  "scope": "synthetic",
  "chainId": 97,
  "valuation": {
    "currency": "USD",
    "at": "2026-12-08T00:00:00Z",
    "source": "fixture-v1"
  },
  "wallet": "Demo Wallet 01",
  "account": "Demo Account 01",
  "tokens": [
    {
      "id": "USDC",
      "symbol": "USDC",
      "address": "0x0000000000000000000000000000000000000011",
      "decimals": 6
    },
    {
      "id": "tBNB",
      "symbol": "tBNB",
      "address": "native",
      "decimals": 18
    },
    {
      "id": "A",
      "symbol": "TOKEN A",
      "address": "0x0000000000000000000000000000000000000012",
      "decimals": 18
    },
    {
      "id": "B",
      "symbol": "TOKEN B",
      "address": "0x0000000000000000000000000000000000000013",
      "decimals": 18
    }
  ],
  "assets": [
    {
      "id": "wallet-usdc",
      "holder": "wallet",
      "bucket": "available",
      "token": "USDC",
      "units": "1500000000",
      "usdCents": "150000"
    },
    {
      "id": "wallet-tbnb",
      "holder": "wallet",
      "bucket": "available",
      "token": "tBNB",
      "units": "1200000000000000000",
      "usdCents": "48000"
    },
    {
      "id": "account-usdc",
      "holder": "account",
      "bucket": "available",
      "token": "USDC",
      "units": "3420000000",
      "usdCents": "342000"
    },
    {
      "id": "account-reserved",
      "holder": "account",
      "bucket": "reserved",
      "token": "USDC",
      "units": "810500000",
      "usdCents": "81050"
    },
    {
      "id": "lending-usdc",
      "holder": "account",
      "bucket": "collateral",
      "token": "USDC",
      "units": "4400000000",
      "usdCents": "440000"
    },
    {
      "id": "futures-usdc",
      "holder": "account",
      "bucket": "margin",
      "token": "USDC",
      "units": "1000000000",
      "usdCents": "100000"
    }
  ],
  "debt": [
    {
      "id": "lending-debt",
      "token": "USDC",
      "units": "620000000",
      "usdCents": "62000"
    }
  ],
  "quote": {
    "tokenIn": "A",
    "tokenOut": "B",
    "amountIn": "10000000000000000000",
    "expected": "10000000000000000000",
    "minimum": "9800000000000000000",
    "deposit": "7000000000000000000",
    "fee": "30000000000000000",
    "gas": "420000000000000",
    "lendingGas": null,
    "futuresGas": null,
    "slippageBps": "200"
  },
  "lending": {
    "market": "TOKEN B / USDC",
    "collateralAsset": "USDC",
    "collateral": "4400000000",
    "debt": "620000000",
    "repayment": "120000000"
  },
  "futures": {
    "market": "TOKEN B–USDC",
    "marginAsset": "USDC",
    "margin": "1000000000",
    "position": "250000000",
    "pnl": "-12500000",
    "risk": "moderate"
  }
};
