// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {HybridReceiptProof} from "./HybridReceiptProof.sol";
import {SourceApprovalProof} from "./SourceApprovalProof.sol";
import {LQCReceiptInclusion as R} from "./LQCReceiptInclusion.sol";

interface ISolverExposure {
    function increaseExposure(address,uint256) external;
    function decreaseExposure(address,uint256) external;
    function exposureManager() external view returns(address);
    function paused() external view returns(bool);
    function restrictionEpoch() external view returns(uint256);
}
interface IProofFinality {function isFinalized(uint256,uint256,bytes32) external view returns(bool);}

/// Isolated provider reconciliation register. Exposure is denominated in test
/// settlement units, with no mint, custody transfer, real provider payment or
/// authorization to change the original RWA execution account.
contract RwaProofSettlement {
    struct Reservation {
        bytes32 intent;
        bytes32 quote;
        bytes32 termsHash;
        bytes32 providerOrder;
        uint256 quantity;
        uint256 paymentAmount;
        uint256 exposure;
        uint8 side;
        address solver;
    }
    struct Entry {
        Reservation order;
        bytes32 providerFill;
        bytes32 transactionHash;
        bytes32 blockHash;
        bytes32 stateRoot;
        uint256 height;
        bool settled;
    }
    address public immutable authority;
    ISolverExposure public immutable registry;
    bytes32 public immutable registryHash;
    HybridReceiptProof public immutable proof;
    bytes32 public immutable proofHash;
    mapping(bytes32=>Entry) private entries;
    mapping(bytes32=>bool) public usedProviderOrder;
    mapping(bytes32=>bool) public usedProviderFill;
    mapping(bytes32=>bool) public usedTransaction;
    mapping(bytes32=>bool) public cancelled;
    error InvalidSettlement();
    event Reserved(bytes32 indexed quote,bytes32 indexed intent,address indexed solver,uint256 exposure);
    event ProviderObserved(bytes32 indexed quote,bytes32 indexed providerFill);
    event ExecutionProven(bytes32 indexed quote,bytes32 indexed transactionHash,bytes32 blockHash,bytes32 stateRoot);
    event Reconciled(bytes32 indexed quote,uint256 exposure);
    constructor(address admin,ISolverExposure registry_,HybridReceiptProof proof_){
        if(admin==address(0)||address(registry_).code.length==0||address(proof_).code.length==0)revert InvalidSettlement();
        authority=admin;registry=registry_;registryHash=address(registry_).codehash;
        proof=proof_;proofHash=address(proof_).codehash;
    }
    function entry(bytes32 quote) external view returns(Entry memory){return entries[quote];}
    function _pinned() private view {
        if(address(registry).codehash!=registryHash||registry.exposureManager()!=address(this)||address(proof).codehash!=proofHash)
            revert InvalidSettlement();
    }
    function reserve(Reservation calldata o,uint256 riskEpoch) external {
        _pinned();
        if(msg.sender!=authority||registry.paused()||registry.restrictionEpoch()!=riskEpoch||
            o.intent==0||o.quote==0||o.termsHash==0||o.providerOrder==0||o.solver==address(0)||o.quantity==0||
            o.paymentAmount==0||o.exposure==0||o.side>1||entries[o.quote].order.quote!=0||usedProviderOrder[o.providerOrder]||cancelled[o.intent])
            revert InvalidSettlement();
        entries[o.quote].order=o;usedProviderOrder[o.providerOrder]=true;
        registry.increaseExposure(o.solver,o.exposure);
        emit Reserved(o.quote,o.intent,o.solver,o.exposure);
    }
    function observeMockProvider(bytes32 quote,bytes32 providerOrder,bytes32 fill,bytes32 termsHash) external {
        Entry storage e=entries[quote];
        if(msg.sender!=authority||e.order.quote==0||e.order.providerOrder!=providerOrder||e.order.termsHash!=termsHash||
            fill==0||e.providerFill!=0||usedProviderFill[fill])revert InvalidSettlement();
        e.providerFill=fill;usedProviderFill[fill]=true;
        emit ProviderObserved(quote,fill);
    }
    function proveExecution(bytes32 quote,SourceApprovalProof.Evidence calldata e,bytes calldata transaction,bytes[] calldata transactionNodes) external {
        _pinned();
        Entry storage b=entries[quote];
        if(b.order.quote==0||b.transactionHash!=0||transaction.length==0)revert InvalidSettlement();
        bytes32 hash=keccak256(e.header);
        bytes32 txHash=keccak256(transaction);
        if(usedTransaction[txHash]||R.includedHash(e.header,hash,e.index,transactionNodes,4)!=txHash)revert InvalidSettlement();
        bytes32[] memory topics=new bytes32[](3);
        topics[0]=keccak256("Filled(bytes32,bytes32,uint256,uint256,uint8)");
        topics[1]=b.order.intent;topics[2]=quote;
        proof.verify(topics,abi.encode(b.order.quantity,b.order.paymentAmount,b.order.side),e);
        (R.Item memory root,,)=R._field(e.header,R._root(e.header,0),3);
        b.stateRoot=R._word(e.header,root,32);
        b.transactionHash=txHash;b.blockHash=hash;b.height=e.height;usedTransaction[txHash]=true;
        emit ExecutionProven(quote,txHash,hash,b.stateRoot);
    }
    function reconcile(bytes32 quote) external {
        _pinned();
        Entry storage e=entries[quote];
        address verifier=proof.verifier();
        if(e.settled||e.providerFill==0||e.transactionHash==0||verifier.codehash!=proof.verifierHash()||
            !IProofFinality(verifier).isFinalized(proof.remoteChain(),e.height,e.blockHash))revert InvalidSettlement();
        e.settled=true;registry.decreaseExposure(e.order.solver,e.order.exposure);
        emit Reconciled(quote,e.order.exposure);
    }
    // A finalized cancellation restricts new reservations. Existing exposures
    // are retained until evidence of their own financial disposition exists.
    function proveCancel(bytes32 intent,uint256 filled,SourceApprovalProof.Evidence calldata e) external {
        _pinned();if(cancelled[intent]||intent==0)revert InvalidSettlement();
        bytes32[] memory topics=new bytes32[](2);
        topics[0]=keccak256("Cancelled(bytes32,uint256)");topics[1]=intent;
        proof.verify(topics,abi.encode(filled),e);cancelled[intent]=true;
    }
}
