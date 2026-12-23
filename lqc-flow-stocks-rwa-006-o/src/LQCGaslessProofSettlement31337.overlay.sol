// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ILendingSponsorship as Lending} from "./LendingSponsorship.sol";
import {IFuturesSponsorship as Futures} from "./FuturesSponsorship.sol";
import {ISavingsSponsorship as SavingsOrder,SavingsSponsorship as Savings} from "./SavingsSponsorship.sol";
import {IEcosystemSponsorship as EcosystemOrder,EcosystemSponsorship as Ecosystem} from "./EcosystemSponsorship.sol";
interface IHistoricalFeeContinuity {
    function requireArchiveGate(uint256 height,bytes32 hash) external view;
    function accept(uint8 mode,bytes32 envelope,Costs.ReceiptCost calldata proof,address account) external;
}
import {RwaExecution} from "./RwaExecution.sol";
import {BscFinalityBoundary} from "./BscFinalityBoundary.sol";

import {LQCReceiptInclusion as R} from "./LQCReceiptInclusion.sol";
import {LQCGaslessCostSettlement as Costs} from "./LQCGaslessCostSettlement.sol";

import {LQCSmartAccount as Account} from "./LQCSmartAccount.sol";

interface IProofFactory {
    function isAccount(address account) external view returns(bool);
}
interface IProof1271 {
    function isValidSignature(bytes32 hash,bytes calldata signature) external view returns(bytes4);
}
interface IProofRelay {
    struct Sponsorship {
        address account;
        address payer;
        address token;
        uint256 maxTokenAmount;
        bytes32 executionDigest;
        bytes32 executionSignatureHash;
        uint256 maxExecutionGas;
        uint256 maxGas;
        uint256 maxGasPrice;
        uint256 maxCost;
        uint256 policyVersion;
    }
    function sponsor(Account.Call[] calldata calls,Account.Authorization calldata auth,bytes calldata executionSignature,
        Sponsorship calldata s,bytes calldata sponsorshipSignature) external returns(bool);
    function sponsorshipDigest(Sponsorship calldata s) external view returns(bytes32);
    function factory() external view returns(IProofFactory);
    function settleCost(Costs.ReceiptCost calldata proof) external;
    function budgetManager() external view returns(address);
    function reservations(bytes32 digest) external view returns(address payer,address user,uint256 day,
        uint256 maximum,Costs.Outcome outcome,bool settled);
}
interface IProofBudget {
    function monthlyReservations(bytes32 digest) external view returns(uint256,uint256);
}

/// @notice Settlement authority for locally authenticated, recent reserved expenses.
contract LQCGaslessProofSettlement is BscFinalityBoundary {
    IProofRelay public immutable relay;
    IHistoricalFeeContinuity public immutable continuity;
    bytes32 public immutable continuityHash;
    error InvalidEvidence();
    mapping(uint256=>bytes32) public archivedBlockHash;
    event HeaderArchived(uint256 indexed height,bytes32 indexed hash);
    event ProofAccepted(bytes32 indexed hash, uint256 nonce, uint256 actualWei);

    struct Evidence {
        uint256 height;
        uint256 index;
        bytes header;
        bytes transaction;
        bytes unsignedTransaction;
        bytes[] transactionNodes;
        bytes receipt;
        bytes[] receiptNodes;
        bytes previousReceipt;
        bytes[] previousNodes;
        uint256 reserveLog;
        uint256 resultLog;
    }
    struct Signed { address payer; uint256 nonce; uint256 limit; uint256 price; uint256 kind; bytes input; }

    constructor(address verifier,bytes32 runtimeHash,uint256 chain,address relay_,bytes32 checkpoint,bytes32 commitment,
        bytes32 profile,IHistoricalFeeContinuity continuity_)
        BscFinalityBoundary(verifier,runtimeHash,chain,checkpoint,commitment,profile){
        if(relay_==address(0)) revert InvalidEvidence();
        relay=IProofRelay(relay_);
        if(address(continuity_).code.length==0)revert InvalidEvidence();
        continuity=continuity_;continuityHash=address(continuity_).codehash;
    }

    function _check(bool ok) private pure {if(!ok)revert InvalidEvidence();}

    function _at(bytes memory raw,R.Item memory list,uint256 index) private pure returns(R.Item memory item){
        (item,,)=R._field(raw,list,index);
    }

    function _uint(bytes memory raw,R.Item memory item) private pure returns(uint256){
        uint256 width=item.end-item.start;
        _check(width==0||raw[item.start]!=0);
        return uint256(R._word(raw,item,width));
    }

    function _n(bytes memory raw,R.Item memory list,uint256 index) private pure returns(uint256){
        return _uint(raw,_at(raw,list,index));
    }

    function _ends(bytes memory raw,R.Item memory list,uint256 last) private pure {
        (,,uint256 end)=R._field(raw,list,last);
        _check(end==list.end);
    }

    function _signed(bytes memory raw,bytes memory unsignedRaw,bytes memory header) private view returns(Signed memory s){
        bool dynamicFee=uint8(raw[0])==2;
        _check(dynamicFee||uint8(raw[0])>=0xc0);
        uint256 offset=dynamicFee?1:0;
        _check(!dynamicFee||uint8(unsignedRaw[0])==2);
        R.Item memory a=R._root(raw,offset);
        R.Item memory b=R._root(unsignedRaw,offset);
        uint256 fields=dynamicFee?9:6;
        (,,uint256 endA)=R._field(raw,a,fields-1);
        (,,uint256 endB)=R._field(unsignedRaw,b,fields-1);
        _check(R._hash(raw,a.start,endA)==R._hash(unsignedRaw,b.start,endB));
        _ends(raw,a,fields+2);
        _ends(unsignedRaw,b,8);
        uint256 v=_n(raw,a,fields);
        uint256 targetIndex=dynamicFee?5:3;
        _check(address(uint160(uint256(R._word(raw,_at(raw,a,targetIndex),20))))==address(relay));
        _check(_n(raw,a,targetIndex+1)==0);
        s.nonce=_n(raw,a,dynamicFee?1:0);
        s.limit=_n(raw,a,targetIndex-1);
        R.Item memory input=_at(raw,a,targetIndex+2);
        _check(!input.list);
        s.input=_slice(raw,input.start,input.end);
        if(dynamicFee){
            _check(_n(raw,a,0)==block.chainid&&v<=1);
            uint256 base=_n(header,R._root(header,0),15);
            uint256 cap=_n(raw,a,3);
            uint256 tip=_n(raw,a,2);
            _check(cap>=base&&cap>=tip);
            s.price=base+(tip<cap-base?tip:cap-base);
            s.kind=2;
        } else {
            uint256 baseV=block.chainid*2+35;
            _check(v==baseV||v==baseV+1);
            _check(_n(unsignedRaw,b,6)==block.chainid&&_n(unsignedRaw,b,7)==0&&_n(unsignedRaw,b,8)==0);
            v-=baseV;
            s.price=_n(raw,a,1);
        }
        s.payer=ecrecover(keccak256(unsignedRaw),uint8(27+v),bytes32(_n(raw,a,fields+1)),bytes32(_n(raw,a,fields+2)));
        _check(s.payer!=address(0));
    }

    function _receipt(bytes memory raw) private pure returns(uint256 kind,uint256 status,uint256 cumulative,R.Item memory logs){
        bool typed=uint8(raw[0])<128;
        kind=typed?uint8(raw[0]):0;
        R.Item memory list=R._root(raw,typed?1:0);
        _ends(raw,list,3);
        status=_n(raw,list,0);
        cumulative=_n(raw,list,1);
        logs=_at(raw,list,3);
        _check(logs.list);
    }

    function _event(bytes memory raw,R.Item memory logs,uint256 index,bytes32 signature,uint256 last)
        private view returns(R.Item memory topics,R.Item memory data)
    {
        return _eventFrom(raw,logs,index,signature,last,address(relay));
    }

    function _eventFrom(bytes memory raw,R.Item memory logs,uint256 index,bytes32 signature,uint256 last,address emitter)
        private pure returns(R.Item memory topics,R.Item memory data)
    {
        R.Item memory row=_at(raw,logs,index);
        _ends(raw,row,2);
        _check(address(uint160(uint256(R._word(raw,_at(raw,row,0),20))))==emitter);
        topics=_at(raw,row,1);
        _ends(raw,topics,last);
        _check(R._word(raw,_at(raw,topics,0),32)==signature);
        data=_at(raw,row,2);
        _check(!data.list);
    }

    function _slice(bytes memory raw,uint256 start,uint256 end) private pure returns(bytes memory part){
        part=new bytes(end-start);
        for(uint256 i;i<part.length;++i)part[i]=raw[start+i];
    }

    function archiveHeader(uint256 height,bytes calldata header) external {
        _check(height<block.number&&block.number-height<=256&&archivedBlockHash[height]==bytes32(0));
        bytes32 hash=blockhash(height);
        _check(hash!=bytes32(0)&&hash==keccak256(header));
        _check(_n(header,R._root(header,0),8)==height);
        _requireConsensusFinality(height,hash);
        archivedBlockHash[height]=hash;
        emit HeaderArchived(height,hash);
    }

    function _validOwner(address owner,bytes32 digest,bytes memory signature) private view returns(bool){
        if(owner.code.length!=0)return IProof1271(owner).isValidSignature(digest,signature)==0x1626ba7e;
        if(signature.length!=65)return false;
        (bytes32 r,bytes32 s,uint8 v)=_signature(signature);
        return (v==27||v==28)&&uint256(s)<=0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0&&
            owner!=address(0)&&ecrecover(digest,v,r,s)==owner;
    }

    function _signature(bytes memory sig) private pure returns(bytes32 r,bytes32 s,uint8 v){
        assembly ("memory-safe") { r:=mload(add(sig,32)) s:=mload(add(sig,64)) v:=byte(0,mload(add(sig,96))) }
    }

    struct HybridReceipt {
        address account;
        bytes32 authorization;
        uint256 nonce;
        uint256 amount;
        address recipient;
    }

    function _hybridApproval(Account.Call[] memory calls,Account.Authorization memory auth,
        IProofRelay.Sponsorship memory request,bytes32 budget) private view returns(HybridReceipt memory result)
    {
        _check(calls.length==1&&calls[0].value==0);
        bytes memory data=calls[0].data;
        address recipient;
        uint256 amount;
        bytes32 approvalType=keccak256("SponsoredExecution(bytes32 execution,bytes32 budget)");
        uint8 savingsAction=Savings.kind(bytes4(data));
        uint8 ecosystemAction=Ecosystem.kind(bytes4(data));
        if(bytes4(data)==RwaExecution.fill.selector){
            RwaExecution.Order memory order=abi.decode(_slice(data,4,data.length),(RwaExecution.Order));
            _check(data.length==4+27*32&&order.chainId==block.chainid&&order.account==request.account&&
                order.execution==calls[0].to&&order.side<=1&&order.nonce==auth.nonce&&order.epoch==auth.epoch&&
                order.deadline==auth.deadline&&request.token==(order.side==0?order.payment:order.stock));
            amount=order.side==0?order.paymentAmount:order.quantity;
            recipient=request.account;
            approvalType=keccak256("RwaSponsoredExecution(bytes32 execution,bytes32 budget)");
        } else if(ecosystemAction!=0){
            _check(data.length==Ecosystem.LENGTH&&calls[0].to==request.account);
            EcosystemOrder.Order memory order=abi.decode(_slice(data,4,Ecosystem.LENGTH),(EcosystemOrder.Order));
            _check(Ecosystem.valid(order,ecosystemAction,request.account)&&order.asset==request.token&&
                order.accountNonce==auth.nonce&&order.deadline==auth.deadline);
            recipient=order.recipient;
            amount=order.amount;
            approvalType=Ecosystem.approvalType(ecosystemAction);
        } else if(savingsAction!=0){
            _check(data.length==356&&calls[0].to==request.account);
            SavingsOrder.Order memory order=abi.decode(_slice(data,4,356),(SavingsOrder.Order));
            _check(Savings.valid(order,savingsAction,request.account)&&order.asset==request.token&&
                order.accountNonce==auth.nonce&&order.deadline==auth.deadline);
            recipient=order.recipient;
            amount=order.amount;
            approvalType=Savings.approvalType(savingsAction);
        } else if(bytes4(data)==Futures.sponsorFuturesOpen.selector){
            _check(data.length==612&&calls[0].to==request.account);
            Futures.Order memory order=abi.decode(_slice(data,4,612),(Futures.Order));
            _check(order.engine!=address(0)&&order.collateral==request.token&&order.request.user==request.account&&
                order.request.action==0&&order.request.margin!=0&&order.request.deadline==auth.deadline);
            recipient=order.request.user;
            amount=order.request.sizeUsd;
            approvalType=keccak256("SponsoredFuturesExecution(bytes32 execution,bytes32 budget)");
        } else if(bytes4(data)==Lending.sponsorLendingBorrow.selector){
            _check(data.length==356&&calls[0].to==request.account);
            Lending.Order memory order=abi.decode(_slice(data,4,356),(Lending.Order));
            _check(order.core!=address(0)&&order.collateralAsset!=address(0)&&order.collateralAsset!=order.debtAsset&&
                order.marketId!=bytes32(0)&&order.debtAsset==request.token&&order.recipient==request.account&&
                order.accountNonce==auth.nonce&&order.deadline==auth.deadline);
            recipient=order.recipient;
            amount=order.amount;
            approvalType=keccak256("SponsoredLendingExecution(bytes32 execution,bytes32 budget)");
        } else if(bytes4(data)==bytes4(keccak256("executeFromAccount((uint256,uint256,uint64,uint64,uint64,uint64,uint256))"))){
            _check(data.length==228&&calls[0].to!=request.token);
            (amount,,,,,,)=abi.decode(_slice(data,4,228),(uint256,uint256,uint64,uint64,uint64,uint64,uint256));
            recipient=request.account;
        } else {
            _check(calls[0].to==request.token&&data.length==68&&bytes4(data)==bytes4(keccak256("transfer(address,uint256)")));
            (recipient,amount)=abi.decode(_slice(data,4,68),(address,uint256));
        }
        _check(amount!=0&&amount<=request.maxTokenAmount);
        bytes32 callHash=keccak256(abi.encode(keccak256("Call(address to,uint256 value,bytes data)"),
            calls[0].to,calls[0].value,keccak256(calls[0].data)));
        _check(auth.callsHash==keccak256(abi.encodePacked(callHash)));
        bytes32 domain=keccak256(abi.encode(keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
            keccak256("LQC Smart Account"),keccak256("1"),block.chainid,request.account));
        bytes32 execution=keccak256(abi.encodePacked(hex"1901",domain,keccak256(abi.encode(
            keccak256("Authorization(bytes32 callsHash,address executor,uint256 nonce,uint256 epoch,uint256 deadline,uint256 maxGasPrice)"),auth))));
        _check(execution==request.executionDigest);
        bytes32 digest=keccak256(abi.encodePacked(hex"1901",domain,keccak256(abi.encode(
            approvalType,execution,budget))));
        return HybridReceipt(request.account,digest,auth.nonce,amount,recipient);
    }

    function _outer(bytes memory input,Costs.ReceiptCost memory proof,address reservedAccount)
        private view returns(HybridReceipt memory result)
    {
        _check(input.length>=4&&bytes4(input)==IProofRelay.sponsor.selector);
        (Account.Call[] memory calls,Account.Authorization memory auth,bytes memory executionSignature,
            IProofRelay.Sponsorship memory request,bytes memory sponsorshipSignature)=abi.decode(_slice(input,4,input.length),
            (Account.Call[],Account.Authorization,bytes,IProofRelay.Sponsorship,bytes));
        _check(request.payer==proof.payer&&auth.executor==address(relay)&&auth.deadline>=proof.blockTimestamp&&
            auth.maxGasPrice==request.maxGasPrice&&request.maxGasPrice!=0&&request.maxGas!=0&&
            request.maxCost==request.maxGas*request.maxGasPrice);
        if(request.executionSignatureHash==bytes32(0)){
            // A reverted hybrid call cannot have produced an authenticated execution
            // event or retained a budget reservation.
            _check(reservedAccount!=address(0)&&reservedAccount==request.account&&
                sponsorshipSignature.length==0&&executionSignature.length==5326&&proof.effectiveGasPrice<=request.maxGasPrice&&
                proof.gasUsed<=request.maxGas&&proof.signedMaximum==request.maxCost&&proof.digest==relay.sponsorshipDigest(request));
            (address payer,,uint256 day,uint256 maximum,Costs.Outcome outcome,bool settled)=relay.reservations(proof.digest);
            _check(payer==proof.payer&&day==proof.blockTimestamp/1 days&&maximum==proof.signedMaximum&&
                outcome==Costs.Outcome.SUCCESS&&!settled&&auth.epoch!=0);
            return _hybridApproval(calls,auth,request,proof.digest);
        }
        if(reservedAccount!=address(0)) return result;
        _check(relay.factory().isAccount(request.account));
        Account account=Account(payable(request.account));
        _check(auth.epoch==account.epoch()&&auth.callsHash==account.callsHash(calls)&&
            request.executionDigest==account.executionDigest(auth)&&request.executionSignatureHash==keccak256(executionSignature));
        proof.digest=relay.sponsorshipDigest(request);
        _check(_validOwner(account.owner(),request.executionDigest,executionSignature)&&
            account.isValidSignature(proof.digest,sponsorshipSignature)==0x1626ba7e);
        proof.signedMaximum=request.maxCost;
        proof.outcome=Costs.Outcome.OUTER_REVERT;
    }

    function settle(Evidence calldata e) external {this.process(e,0);}
    function process(Evidence calldata e,uint8 historicalMode) external {
        _check(e.height<block.number);
        bytes32 hash=block.number-e.height<=256?blockhash(e.height):archivedBlockHash[e.height];
        _check(hash!=bytes32(0));
        if(historicalMode==0)_requireConsensusFinality(e.height,hash);
        else{
            _check(historicalMode<=3&&address(continuity).codehash==continuityHash);
            if(historicalMode==1)continuity.requireArchiveGate(e.height,hash);
        }
        bytes memory header=e.header;
        R.Item memory h=R._root(header,0);
        _check(_n(header,h,8)==e.height);
        _check(keccak256(e.transaction)==R.includedHash(e.header,hash,e.index,e.transactionNodes,4));
        _check(keccak256(e.receipt)==R.receiptHash(e.header,hash,e.index,e.receiptNodes));
        Signed memory s=_signed(e.transaction,e.unsignedTransaction,header);
        (uint256 kind,uint256 status,uint256 cumulative,R.Item memory logs)=_receipt(e.receipt);
        _check(kind==s.kind&&status<=1);
        uint256 previous;
        if(e.index!=0){
            _check(keccak256(e.previousReceipt)==R.receiptHash(e.header,hash,e.index-1,e.previousNodes));
            (,,previous,)=_receipt(e.previousReceipt);
        }
        _check(cumulative>previous&&cumulative-previous<=s.limit);
        Costs.ReceiptCost memory proof;
        proof.blockNumber=e.height;
        proof.blockHash=hash;
        proof.blockTimestamp=_n(header,h,11);
        proof.txHash=keccak256(e.transaction);
        proof.payer=s.payer;
        proof.transactionNonce=s.nonce;
        proof.gasUsed=cumulative-previous;
        proof.effectiveGasPrice=s.price;
        if(status==0){
            _check(historicalMode==0&&logs.start==logs.end);
            _outer(s.input,proof,address(0));
            relay.settleCost(proof);
            emit ProofAccepted(proof.txHash,s.nonce,proof.gasUsed*s.price);
            return;
        }
        bytes memory receipt=e.receipt;
        (R.Item memory topics,R.Item memory data)=_event(receipt,logs,e.reserveLog,
            keccak256("SponsorshipReserved(bytes32,address,address,uint256)"),3);
        proof.digest=R._word(receipt,_at(receipt,topics,1),32);
        _check(uint256(R._word(receipt,_at(receipt,topics,3),32))==uint160(s.payer));
        address reservedAccount=address(uint160(uint256(R._word(receipt,_at(receipt,topics,2),32))));
        _check(reservedAccount!=address(0));
        proof.signedMaximum=uint256(R._word(receipt,data,32));
        (topics,data)=_event(receipt,logs,e.resultLog,keccak256("SponsoredResult(bytes32,bool,uint256,uint256)"),1);
        _check(R._word(receipt,_at(receipt,topics,1),32)==proof.digest&&data.end-data.start==96);
        uint256 success=uint256(R._word(receipt,R.Item(data.start,data.start+32,false),32));
        _check(success<=1&&uint256(R._word(receipt,R.Item(data.start+64,data.end,false),32))==s.price);
        HybridReceipt memory hybrid=_outer(s.input,proof,reservedAccount);
        if(hybrid.account!=address(0)){
            _check(success==1&&e.resultLog>e.reserveLog+1);
            (topics,data)=_eventFrom(receipt,logs,e.resultLog-1,
                keccak256("Executed(bytes32,uint256,address,address,uint256)"),3,hybrid.account);
            _check(R._word(receipt,_at(receipt,topics,1),32)==hybrid.authorization&&
                uint256(R._word(receipt,_at(receipt,topics,2),32))==hybrid.nonce&&
                uint256(R._word(receipt,_at(receipt,topics,3),32))==uint160(address(relay))&&
                data.end-data.start==64&&
                R._word(receipt,R.Item(data.start,data.start+32,false),32)==bytes32(uint256(uint160(hybrid.recipient)))&&uint256(R._word(receipt,R.Item(data.start+32,data.end,false),32))==hybrid.amount);
        }
        proof.outcome=success==1?Costs.Outcome.SUCCESS:Costs.Outcome.EXECUTION_REVERT;
        (,proof.nativeUsdE18)=IProofBudget(relay.budgetManager()).monthlyReservations(proof.digest);
        _check(proof.nativeUsdE18!=0);
        if(historicalMode!=0){
            _check(hybrid.account!=address(0));
            continuity.accept(historicalMode,keccak256(abi.encode(e)),proof,hybrid.account);
            if(historicalMode==1){
                archivedBlockHash[e.height]=hash;
                return;
            }
            if(historicalMode==3)return;
        }
        relay.settleCost(proof);
        emit ProofAccepted(proof.txHash,s.nonce,proof.gasUsed*s.price);
    }
}
