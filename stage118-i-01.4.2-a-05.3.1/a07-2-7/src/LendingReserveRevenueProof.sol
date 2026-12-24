// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCServiceRevenueProof} from "./LQCServiceRevenueProof.sol";
import {LQCReceiptInclusion as R} from "receipt/LQCReceiptInclusion.sol";

/// @notice Narrow proof candidate for realized Lending reserves sent to Treasury.
/// @dev No withdrawal permission. Inherited proof authenticates transaction and receipt inclusion.
contract LendingReserveRevenueProof is LQCServiceRevenueProof {
    bytes32 private constant RESERVE = keccak256("ReservesWithdrawn(bytes32,address,uint256)");
    bytes32 private constant TRANSFER = keccak256("Transfer(address,address,uint256)");
    bytes32 public immutable market;
    address public immutable token;
    address public immutable treasury;
    bytes32 public immutable tokenHash;
    uint256 public immutable projectId;

    constructor(address lending,bytes32 lendingHash,uint256 chain,bytes32 evidence,
      uint256 depth,bytes32 market_,address token_,address treasury_,uint256 project_)
      LQCServiceRevenueProof(lending,lendingHash,chain,evidence,depth) {
        if(market_==0||token_.code.length==0||treasury_==address(0)||treasury_==lending||project_==0)
            revert InvalidRevenueProof();
        market=market_;
        token=token_;
        tokenHash=token_.codehash;
        treasury=treasury_;
        projectId=project_;
    }

    function _field(bytes memory raw,R.Item memory list,uint256 at) private pure returns(R.Item memory item){
        (item,,)=R._field(raw,list,at);
    }

    function _last(bytes memory raw,R.Item memory list,uint256 index) private pure returns(R.Item memory item){
        uint256 end;
        (item,,end)=R._field(raw,list,index);
        if(end!=list.end)revert InvalidRevenueProof();
    }

    function _addressWord(address account) private pure returns(bytes32){
        return bytes32(uint256(uint160(account)));
    }

    function _emitter(bytes memory raw,R.Item memory log) private pure returns(bytes32){
        return R._word(raw,_field(raw,log,0),20);
    }

    function decodeRevenue(bytes memory raw,uint256 index) internal view override returns(uint256,address,uint256){
        if(raw.length==0||index==0||token.codehash!=tokenHash)revert InvalidRevenueProof();
        uint8 kind=uint8(raw[0]);
        if(kind<128&&kind!=1&&kind!=2&&kind!=3&&kind!=4)revert InvalidRevenueProof();
        R.Item memory receipt=R._root(raw,kind<128?1:0);
        R.Item memory status=_field(raw,receipt,0);
        if(R._word(raw,status,1)!=bytes32(uint256(1)))revert InvalidRevenueProof();
        R.Item memory logs=_last(raw,receipt,3);
        R.Item memory withdrawal=_field(raw,logs,index);
        R.Item memory topics=_field(raw,withdrawal,1);
        if(_emitter(raw,withdrawal)!=_addressWord(source)||
          R._word(raw,_field(raw,topics,0),32)!=RESERVE||
          R._word(raw,_field(raw,topics,1),32)!=market||
          R._word(raw,_last(raw,topics,2),32)!=_addressWord(treasury))revert InvalidRevenueProof();
        uint256 amount=uint256(R._word(raw,_last(raw,withdrawal,2),32));
        // The audited Lending source emits ReservesWithdrawn immediately after its exact ERC20 push.
        R.Item memory transfer=_field(raw,logs,index-1);
        R.Item memory txTopics=_field(raw,transfer,1);
        if(amount==0||_emitter(raw,transfer)!=_addressWord(token)||
          R._word(raw,_field(raw,txTopics,0),32)!=TRANSFER||
          R._word(raw,_field(raw,txTopics,1),32)!=_addressWord(source)||
          R._word(raw,_last(raw,txTopics,2),32)!=_addressWord(treasury)||
          uint256(R._word(raw,_last(raw,transfer,2),32))!=amount)revert InvalidRevenueProof();
        return (projectId,token,amount);
    }
}
