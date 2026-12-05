export default {
  "chainId": 97,
  "authorization": "READ_ONLY_CANDIDATE",
  "governanceSafe": "0x5235e26EE4D511aE8ba1FB1cff2619Fc1D90C02A",
  "services": {
    "dex": {
      "LQCDexRegistry": "0xae2B729de88769b7925A1eD35166bC52DFc5Db71",
      "LQCExecutionRouter": "0xe6c0b23dAEf7462E66f78B9953343F3C84754Cbf",
      "LQCQuoteRouter": "0x7b6626D8478A5Ff5B599897e96977231377db4F7",
      "LQCSplitOptimizer": "0xecb434418086266Ae7613f05f9Bfff72779C5065",
      "LQCPinnedFlowPoolAdapter": "0x35AeEbc12d062171d7d9AE88764dF7A90C47688f"
    },
    "futures": {
      "LQCFuturesMarketRegistry": "0x00Fe01A44962DDb864cBC646AD7a6eFC421D4c1a",
      "LQCFuturesVault": "0xe29B5818E4e5DB46C707cca57963d1dDD8a0E913",
      "LQCPerpEngine": "0x7F543B389a375E530b50c4f40e33f918957C259b"
    },
    "lending": {
      "LQCOracleManager": "0x59169397011C800f6D43F3ff8b7ACC99686496a9",
      "LQCLendingMarketRegistry": "0x9aab778E645Bef658b033ee4d2286aB65e5B88E1",
      "LQCInterestRateModel": "0x5E3e361F069a1c41e53713aBb90A3754F21e82cf",
      "LQCLendingInterestIndex": "0xaF2D6ef93F0D04b1e8E4139b195aAEA8472e5834",
      "LQCLendingCore": "0xB9D23e346a9f6d4D328D0abfeD2995852e1c25E4",
      "LQCLiquidationEngine": "0xC76c0912D4801653c0c910d6003e13400E6975dF"
    },
    "staking": {
      "LQCStakingVault": "0xFbDA9c0AE7eD5c47ee89A9eb9206596cF71249bC",
      "LQCStakingRewards": "0x10C2B149FF801c538FEAEad6B429C2d33159979b"
    },
    "intent": {
      "LQCSignedIntentEscrow": "0x214619CA343C3381b43567BF3f25a415c545aC87",
      "LQCIntentSolverBinding": "0x6Ab8bfd2D1fe0653A170C9Ac08466a228190b8fe",
      "LQCCompetitiveIntentHub": "0x3988f61cEc87fA11321C9e676e8bE67136027616"
    },
    "solver": {
      "LQCInternalSolver": "0x4AcAA0EA3e6C57696a425Cf5735DE88bAC82Ba0C",
      "LQCSolverBondVault": "0xb742fB56723D17cAAA57aCe082Ff88c858653768",
      "LQCSolverAssignment": "0x546750381C21620C271a9121507b1f2698E3B8ca",
      "LQCSolverRegistry": "0xEa36b551ed93aD22F18bFEe27592B604Bdf2067c",
      "LQCSolverReputation": "0x9f2bEDcb8048926515BC0F2802B80A04dcF973F8",
      "LQCSettlementReputationReporter": "0xCfEB130Ad089636417281721228314F467cA2aBE"
    },
    "settlement": {
      "LQCExecutionReceipt": "0x7afE5e06D13434eBd974C971d880E6D0c6038275"
    },
    "launchpad": {
      "LQCLaunchProjectRegistry": "0xf976A440E824D551224c3076dcc3F8933634D567",
      "LQCRelayLaunchSaleFactory": "0x378B11364a1A2bBf5825e039574300a25C19320F"
    },
    "creator": {
      "LQCCreatorRewardVault": "0x3cdED9aB89598b97321Ee26dbEd51A6dbE182cb1"
    },
    "risk": {
      "LQCRiskRegistry": "0x492cE6ef0b116C938A5fB1D17E7cD1F70bbf4083"
    }
  },
  "internalCandidates": [
    {
      "contract": "LQCFuturesFundingMath",
      "address": "0xF0faFB3252F3809AD40D088E4F629FCF90e89F09",
      "creation": "INTERNAL_CREATE",
      "creator": "0x7F543B389a375E530b50c4f40e33f918957C259b",
      "creatorNonce": 1,
      "parentTransaction": "0x8bedd68c4fc312faa3045ec0ea826e3d922fb94db12a930905e8a9337a2425fb",
      "constructorArgs": [],
      "runtimeHash": "0x19f6cfa2caef66aea5e53522b0c6f93c1328dcffe15093537df9ff0e5ea2369d",
      "runtimeBytes": 1875,
      "addressLink": "https://testnet.bscscan.com/address/0xF0faFB3252F3809AD40D088E4F629FCF90e89F09",
      "transactionLink": "https://testnet.bscscan.com/tx/0x8bedd68c4fc312faa3045ec0ea826e3d922fb94db12a930905e8a9337a2425fb"
    },
    {
      "contract": "LQCAtomicSettlementVerifier",
      "address": "0xf6BEbCD5d61cC93Bf1E8c83B473157Ba10b1c831",
      "runtimeBytes": 3833,
      "runtimeHash": "0x4c3ffe8ba6dc25508fe2c0cf883d051628ed3cf1d2a7dae674a3c101e66abe8c",
      "parent": "0x3988f61cEc87fA11321C9e676e8bE67136027616",
      "binding": {
        "hub": "0x3988f61cEc87fA11321C9e676e8bE67136027616"
      }
    },
    {
      "contract": "LQCSolverQuoteBook",
      "address": "0x786a9774ef580B822Efe6369D15587d7280E3c11",
      "runtimeBytes": 13986,
      "runtimeHash": "0x1b68af8c9745c009496ab7f2bd2b34ae45124a1dc01da2bb290777428ea5d2f3",
      "parent": "0x3988f61cEc87fA11321C9e676e8bE67136027616",
      "binding": {
        "hub": "0x3988f61cEc87fA11321C9e676e8bE67136027616",
        "assignments": "0x546750381C21620C271a9121507b1f2698E3B8ca",
        "registry": "0xEa36b551ed93aD22F18bFEe27592B604Bdf2067c",
        "vault": "0xb742fB56723D17cAAA57aCe082Ff88c858653768",
        "reputation": "0x9f2bEDcb8048926515BC0F2802B80A04dcF973F8",
        "router": "0xe6c0b23dAEf7462E66f78B9953343F3C84754Cbf",
        "risk": "0x492cE6ef0b116C938A5fB1D17E7cD1F70bbf4083",
        "stablecoin": "0xae13d989daC2f0dEbFf460aC112a837C89BAa7cd"
      }
    }
  ],
  "inventory": [
    {
      "contract": "LQCDexRegistry",
      "address": "0xae2B729de88769b7925A1eD35166bC52DFc5Db71",
      "runtimeHash": "0xb86d3ad8491c93185a4b328d76f22d2a29a7e6c05e9d121add78984344fbbd41",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCRiskRegistry",
      "address": "0x492cE6ef0b116C938A5fB1D17E7cD1F70bbf4083",
      "runtimeHash": "0x40126788442b530f0f76c56db58ca6b23f29a107e7e34a165e086a6a2dc4e18a",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCFlowAdapter",
      "address": "0x5bc68ece31c426Ca316461fE0985A2d49A5b6D9d",
      "runtimeHash": "0x012ee565196a19994341eaa306ae2cc25492a83a6da9cddbb345b837dfabf261",
      "selection": "HISTORICAL_OR_ALTERNATIVE"
    },
    {
      "contract": "LQCQuoteRouter",
      "address": "0x7b6626D8478A5Ff5B599897e96977231377db4F7",
      "runtimeHash": "0xc8d653171d9f3ccfbe3a8b4a70421487b6f23c1cfe1fd31dc9ccdfb25bb14576",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCSplitOptimizer",
      "address": "0xecb434418086266Ae7613f05f9Bfff72779C5065",
      "runtimeHash": "0xaa170ef70ff3e996d74956de6228a69c3db066ca619035c468103362ed09e40f",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCExecutionRouter",
      "address": "0xe6c0b23dAEf7462E66f78B9953343F3C84754Cbf",
      "runtimeHash": "0x3019c3d2e502231ccff8d7104eaa118eb13e7ed8d8c89c7af36e41ceabfc446d",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCStakingVault",
      "address": "0xFbDA9c0AE7eD5c47ee89A9eb9206596cF71249bC",
      "runtimeHash": "0xf82c8de240ea6122ff9b8a272c1105794b9fe657eafe680d72f7916d99fbfc7b",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCStakingRewards",
      "address": "0x10C2B149FF801c538FEAEad6B429C2d33159979b",
      "runtimeHash": "0x59ed08eeef019f0003c1e9d890d5a2a778f8ff406ec604b3dcd23aeea306231a",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCLaunchProjectRegistry",
      "address": "0xf976A440E824D551224c3076dcc3F8933634D567",
      "runtimeHash": "0x6d10886c8c6a1f10819ef072c1dfea55a9d0f1c6ef109fa2ac25a48d71a79a60",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCLaunchSaleFactory",
      "address": "0xBEDb5601b8D3ab012Ca0744749D051Cd16D3356b",
      "runtimeHash": "0x58fcb5135bd4851ce8201b97f1f064eb183cdf6e377ece1d0d361e3084c02d7c",
      "selection": "HISTORICAL_OR_ALTERNATIVE"
    },
    {
      "contract": "LQCOracleManager",
      "address": "0x59169397011C800f6D43F3ff8b7ACC99686496a9",
      "runtimeHash": "0x35cdfa13d55753757cd5ac9f9012ebbe3a8d9fbbcf14faf7c656ead168d08700",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCLendingMarketRegistry",
      "address": "0x9aab778E645Bef658b033ee4d2286aB65e5B88E1",
      "runtimeHash": "0xa8249a7c59c540d2998ca76b1cb6981816b29235adc1de95ac237fac7bb5ca46",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCInterestRateModel",
      "address": "0x5E3e361F069a1c41e53713aBb90A3754F21e82cf",
      "runtimeHash": "0xc09dbb49574a8ce50bc534282cccc40beb947b18eb20d7705facb83632e050ca",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCLendingInterestIndex",
      "address": "0xaF2D6ef93F0D04b1e8E4139b195aAEA8472e5834",
      "runtimeHash": "0x4b9bc2eed8bc9c921d8f8540dc0949c6cb3daf241158c81c4a9150f83a3d5872",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCLendingCore",
      "address": "0xB9D23e346a9f6d4D328D0abfeD2995852e1c25E4",
      "runtimeHash": "0xeb4f35697baf7358ffecc275d0846d5654fbee9203fb2391f36d29d6b2e97f16",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCLiquidationEngine",
      "address": "0xC76c0912D4801653c0c910d6003e13400E6975dF",
      "runtimeHash": "0xbea8d277c5fcc6ced2094545ae96912ae55197138fc4c41b2db30f9e19aa6937",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCExecutionReceipt",
      "address": "0x7afE5e06D13434eBd974C971d880E6D0c6038275",
      "runtimeHash": "0x7a81826d0ce6c19662613b10ec0b4e9eeabd88f1b2e90e319ef45e6457f22534",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCSolverAssignment",
      "address": "0xe580f8d23A9e7134c4490485c779a2A0C2697F18",
      "runtimeHash": "0x7a7c5501801d42f259203e0ae58784bec608422946cae85ee317b4f01b5fa5b3",
      "selection": "HISTORICAL_OR_ALTERNATIVE"
    },
    {
      "contract": "LQCSignedIntentEscrow",
      "address": "0x0F7d03baD897999be5d0B35bc1416B33b9b001fB",
      "runtimeHash": "0x3e5d447a0077caf2f5d1a620a48e0d9420181b57bdf8b1b83f2e6e1a7f714468",
      "selection": "HISTORICAL_OR_ALTERNATIVE"
    },
    {
      "contract": "LQCInternalSolver",
      "address": "0x018b1A38A0778C5a15551Fb642a2daB5047dcb4D",
      "runtimeHash": "0x2dd9313352258056a41a89b58ee0351f61292abfacad2f2433b33d42bef39fc6",
      "selection": "HISTORICAL_OR_ALTERNATIVE"
    },
    {
      "contract": "LQCIntentSolverBinding",
      "address": "0x8319D810924BCb2d0403dd3536d5a391fBB3094b",
      "runtimeHash": "0xd5efb76128e75e61dbf8107dc543fe3142e8a037feeaf2bf8e7fb3e4224cbf84",
      "selection": "HISTORICAL_OR_ALTERNATIVE"
    },
    {
      "contract": "LQCSolverRegistry",
      "address": "0xEa36b551ed93aD22F18bFEe27592B604Bdf2067c",
      "runtimeHash": "0xf6ed22b98b151b29ddf539c8c1fefbc815d3122b4e763faaa3dabcdfcde8f50b",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCSolverBondVault",
      "address": "0x78Ec117D301c0346A01bDf545C3C49a6F9eDDA7B",
      "runtimeHash": "0xb931dfd02173db8cdfefcb8c2cd0a831f060104292031c946c65ba056ead5263",
      "selection": "HISTORICAL_OR_ALTERNATIVE"
    },
    {
      "contract": "LQCSolverReputation",
      "address": "0x9f2bEDcb8048926515BC0F2802B80A04dcF973F8",
      "runtimeHash": "0xc3621c16cb2e6fbb142f1dde3fff17d79d6ac975020cb9ef7cf9cc011855b0d5",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCCompetitiveIntentHub",
      "address": "0x6Dbd3c64BDA9d0947Fee6e0c3110a8550c5E7AFa",
      "runtimeHash": "0x774933ee2a6384595995e541cb4bc861344b842dfd5f7b12b62bc4a33926a48e",
      "selection": "HISTORICAL_OR_ALTERNATIVE"
    },
    {
      "contract": "LQCCreatorRewardVault",
      "address": "0x3cdED9aB89598b97321Ee26dbEd51A6dbE182cb1",
      "runtimeHash": "0x516fc0dc22c1996aed77313e6cb951446f7ad459b6d5f90cf7c67b3e61d2c91b",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCFuturesMarketRegistry",
      "address": "0x00Fe01A44962DDb864cBC646AD7a6eFC421D4c1a",
      "runtimeHash": "0xf78a0be108835b0d27bc6636d6f5fbaa21bfc7d82d52f9ef908e448950c146d2",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCFuturesVault",
      "address": "0xe29B5818E4e5DB46C707cca57963d1dDD8a0E913",
      "runtimeHash": "0x1477583b376133c2b49a1cc177194b422e40beaf753c567cbf7fc1f864089f95",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCPerpEngine",
      "address": "0x7F543B389a375E530b50c4f40e33f918957C259b",
      "runtimeHash": "0x4188e4aa3a97236b037c2669ebfca036e4416bfdd81541532ce680df40293210",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCPinnedFlowPoolAdapter",
      "address": "0x35AeEbc12d062171d7d9AE88764dF7A90C47688f",
      "runtimeHash": "0x95da46e12ec34cffd2b0b3057ac358d44e227787013f63baa16bfd3267271c83",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCSolverBondVault",
      "address": "0xb742fB56723D17cAAA57aCe082Ff88c858653768",
      "runtimeHash": "0x06195ad63f001589551982e6caead4ec24718247365d94282521320ae20fc862",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCSolverAssignment",
      "address": "0x546750381C21620C271a9121507b1f2698E3B8ca",
      "runtimeHash": "0x3809f7b72f6ea586c4045b5b33bb93f5ee26a4de162a3554c7fbcb98e367d3f7",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCSignedIntentEscrow",
      "address": "0x214619CA343C3381b43567BF3f25a415c545aC87",
      "runtimeHash": "0xbb215a31497108d26868a967d25c8bde524d204e003204b77bdc95c27f53eb98",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCInternalSolver",
      "address": "0x4AcAA0EA3e6C57696a425Cf5735DE88bAC82Ba0C",
      "runtimeHash": "0x64342392d10ffec6877e7a4fa9158328b163c98a2db29823aafe054dc5629606",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCIntentSolverBinding",
      "address": "0x6Ab8bfd2D1fe0653A170C9Ac08466a228190b8fe",
      "runtimeHash": "0x94978d46e0aa51a8592304c719df713285623fcaaf43135df7898d3bdd0f40f7",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCCompetitiveIntentHub",
      "address": "0x3988f61cEc87fA11321C9e676e8bE67136027616",
      "runtimeHash": "0x4cae21e6c421682e3a02c73c241d275a48d279c8c4f2abb7cc4b659dede359cb",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCRelayLaunchSaleFactory",
      "address": "0x378B11364a1A2bBf5825e039574300a25C19320F",
      "runtimeHash": "0x405ddd86b6421061b2ca40c0088211c5d0ff95a3d15370963de068d4a61d52ee",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCSettlementReputationReporter",
      "address": "0xCfEB130Ad089636417281721228314F467cA2aBE",
      "runtimeHash": "0x8e93019f0959f7a7f6b72614c4d580d66753b5836802ee43f1a8bcc911bfcd4d",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCAtomicSettlementVerifier",
      "address": "0x2e620b03583295279b3E6522a199BC78996eb0EA",
      "runtimeHash": "0xace12ed2f67f841e7d8d9bdedab1b03da803bf2d63dd21180997a221326e52b3",
      "selection": "HISTORICAL_OR_ALTERNATIVE"
    },
    {
      "contract": "LQCSolverQuoteBook",
      "address": "0x295E3de7c20867F03366A42D5DD15D5b551369c5",
      "runtimeHash": "0x55cf7b427fadfff53411727d314d7deb6aa5135970c45494ba429bb043c32236",
      "selection": "HISTORICAL_OR_ALTERNATIVE"
    },
    {
      "contract": "LQCFuturesFundingMath",
      "address": "0xF0faFB3252F3809AD40D088E4F629FCF90e89F09",
      "runtimeHash": "0x19f6cfa2caef66aea5e53522b0c6f93c1328dcffe15093537df9ff0e5ea2369d",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCAtomicSettlementVerifier",
      "address": "0xf6BEbCD5d61cC93Bf1E8c83B473157Ba10b1c831",
      "runtimeHash": "0x4c3ffe8ba6dc25508fe2c0cf883d051628ed3cf1d2a7dae674a3c101e66abe8c",
      "selection": "CANDIDATE"
    },
    {
      "contract": "LQCSolverQuoteBook",
      "address": "0x786a9774ef580B822Efe6369D15587d7280E3c11",
      "runtimeHash": "0x1b68af8c9745c009496ab7f2bd2b34ae45124a1dc01da2bb290777428ea5d2f3",
      "selection": "CANDIDATE"
    }
  ],
  "legacyLaunchFactory": "0xBEDb5601b8D3ab012Ca0744749D051Cd16D3356b",
  "relayReservation": {
    "address": "0xD24d5A02c4d559bedcE6db8767cF58B5464CBA00",
    "deployer": "0x326dE7C6647482acC819D7F69d8C076D7564C4a9",
    "nonce": 26
  },
  "lendingMarketId": "0x17554699f00c3d62162f687a4dcbc488c87ec5ba2702ed3b0d6516f4ba2b073f",
  "futuresMarketId": 1
};
