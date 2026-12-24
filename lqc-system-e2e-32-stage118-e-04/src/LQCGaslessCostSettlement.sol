// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

contract LQCGaslessCostSettlement {
    struct Budget { uint256 day; uint256 reserved; }
    enum Outcome { SUCCESS, EXECUTION_REVERT, OUTER_REVERT }
    struct DailyLedger { uint256 reserved; uint256 spentWei; uint256 unreservedWei; }
    struct Reservation { address payer; address user; uint256 day; uint256 maximum; Outcome outcome; bool settled; }
    struct ReceiptCost {
        bytes32 digest;
        bytes32 txHash;
        bytes32 blockHash;
        address payer;
        uint256 blockNumber;
        uint256 blockTimestamp;
        uint256 transactionNonce;
        uint256 gasUsed;
        uint256 effectiveGasPrice;
        uint256 signedMaximum;
        Outcome outcome;
        uint256 nativeUsdE18;
    }


    struct Result {uint256 day; uint256 actual; uint256 reserved; uint256 release; uint256 unreserved; address user; bool halt; bool payerOnly;}
    address public immutable relay;
    mapping(address=>Budget) public sponsorBudget;
    mapping(address=>mapping(uint256=>DailyLedger)) public dailyLedger;
    mapping(bytes32=>Reservation) public reservations;
    mapping(bytes32=>bool) public settledReceipt;
    mapping(bytes32=>bool) public outerRevertRecorded;
    uint256 public unpricedOuterWei;
    mapping(bytes32=>uint256) public payerOnlyOuterWei;
    event PayerOnlyOuterExpense(bytes32 indexed txHash,bytes32 indexed digest,address indexed payer,uint256 actualWei);
    error Unauthorized();
    error InvalidRequest();

    constructor(){relay=msg.sender;}
    modifier onlyRelay(){if(msg.sender!=relay)revert Unauthorized();_;}

    function reserve(bytes32 digest,address payer,address user,uint256 maximum) external onlyRelay {
        if(reservations[digest].payer!=address(0)||outerRevertRecorded[digest])revert InvalidRequest();
        uint256 day=block.timestamp/1 days;
        DailyLedger storage ledger=dailyLedger[payer][day];
        ledger.reserved+=maximum;
        sponsorBudget[payer]=Budget(day,ledger.reserved);
        reservations[digest]=Reservation(payer,user,day,maximum,Outcome.EXECUTION_REVERT,false);
    }

    function recordSuccess(bytes32 digest) external onlyRelay {
        Reservation storage entry=reservations[digest];
        if(entry.payer==address(0)||entry.settled||entry.outcome!=Outcome.EXECUTION_REVERT)revert InvalidRequest();
        entry.outcome=Outcome.SUCCESS;
    }

    function settle(ReceiptCost calldata proof,uint256 dailyCap) external onlyRelay returns(Result memory r) {
        if(proof.digest==bytes32(0)||proof.txHash==bytes32(0)||proof.blockHash==bytes32(0)||
            proof.blockNumber==0||proof.blockNumber>=block.number||proof.blockTimestamp==0||
            proof.blockTimestamp>block.timestamp||proof.gasUsed==0||proof.signedMaximum==0||
            proof.payer==address(0)||settledReceipt[proof.txHash])revert InvalidRequest();
        bytes32 localHash=blockhash(proof.blockNumber);
        if(localHash!=bytes32(0)&&localHash!=proof.blockHash)revert InvalidRequest();
        r.day=proof.blockTimestamp/1 days;
        r.actual=proof.gasUsed*proof.effectiveGasPrice;
        DailyLedger storage ledger=dailyLedger[proof.payer][r.day];
        if(proof.outcome==Outcome.OUTER_REVERT){
            // Keep genuine fees for every transaction, but never debit the protocol twice for one authorization.
            if(outerRevertRecorded[proof.digest]||reservations[proof.digest].payer!=address(0)){
                settledReceipt[proof.txHash]=true;
                payerOnlyOuterWei[proof.txHash]=r.actual;
                emit PayerOnlyOuterExpense(proof.txHash,proof.digest,proof.payer,r.actual);
                r.payerOnly=true;
                return r;
            }
            outerRevertRecorded[proof.digest]=true;
            r.unreserved=r.actual;
            if(proof.nativeUsdE18==0)unpricedOuterWei+=r.actual;
        } else {
            Reservation storage entry=reservations[proof.digest];
            if(entry.payer!=proof.payer||entry.maximum!=proof.signedMaximum||entry.day!=r.day||
                entry.outcome!=proof.outcome||entry.settled)revert InvalidRequest();
            entry.settled=true;
            r.user=entry.user;
            r.reserved=entry.maximum;
            ledger.reserved-=r.reserved;
            if(r.actual<=r.reserved)r.release=r.reserved-r.actual;
            else r.unreserved=r.actual-r.reserved;
            if(sponsorBudget[proof.payer].day==r.day)sponsorBudget[proof.payer].reserved=ledger.reserved;
        }
        ledger.spentWei+=r.actual;
        ledger.unreservedWei+=r.unreserved;
        settledReceipt[proof.txHash]=true;
        r.halt=r.halt||r.actual>proof.signedMaximum||(proof.outcome==Outcome.OUTER_REVERT&&
            r.day==block.timestamp/1 days&&ledger.spentWei+ledger.reserved>dailyCap);
    }
}
