// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {LQCSmartAccount as Account} from "./LQCSmartAccount.sol";

interface ILaunchGaslessSale {
    struct ClaimView {
        uint256 contributed; uint256 allocated; uint256 paid; uint256 available;
        uint256 unvested; uint256 nextClaimAt; uint256 refundable; bool refunded;
    }
    function claim() external;
    function refund() external;
    function projectId() external view returns(uint256);
    function claimStatus(address) external view returns(ClaimView memory);
}
interface ILaunchSaleSource {
    function sales(uint256 project) external view returns(address);
}

/// @notice Initial Launchpad route for participant claims and refunds from one reviewed sale.
contract LQCGaslessLaunchpadRoute {
    ILaunchGaslessSale public immutable sale;
    ILaunchSaleSource public immutable source;
    uint256 public immutable project;
    bytes32 private immutable saleHash;
    bytes32 private immutable sourceHash;
    error InvalidSaleRoute();

    constructor(ILaunchGaslessSale sale_,ILaunchSaleSource source_) {
        if(address(sale_).code.length==0||address(source_).code.length==0)revert InvalidSaleRoute();
        uint256 id=sale_.projectId();
        if(id==0||source_.sales(id)!=address(sale_))revert InvalidSaleRoute();
        sale=sale_;source=source_;project=id;
        saleHash=address(sale_).codehash;sourceHash=address(source_).codehash;
    }

    function validateExistingParticipantExit(Account.Call[] calldata calls,address account)
        external view returns(uint256 amount,bool isRefund)
    {
        if(calls.length!=1||calls[0].to!=address(sale)||calls[0].value!=0||calls[0].data.length!=4||
            address(sale).codehash!=saleHash||address(source).codehash!=sourceHash||source.sales(project)!=address(sale))
            revert InvalidSaleRoute();
        bytes4 action=bytes4(calls[0].data[:4]);
        ILaunchGaslessSale.ClaimView memory position=sale.claimStatus(account);
        if(action==ILaunchGaslessSale.refund.selector)return _checked(position.refundable,true);
        if(action==ILaunchGaslessSale.claim.selector)return _checked(position.available,false);
        revert InvalidSaleRoute();
    }
    function _checked(uint256 amount,bool refund) private pure returns(uint256,bool) {
        if(amount==0)revert InvalidSaleRoute();
        return (amount,refund);
    }
}
