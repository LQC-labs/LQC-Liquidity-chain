// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
contract LocalQuote {
    function quoteUsdE18(address,uint256 amount) external view returns(uint256,uint256){return(amount,block.timestamp);}
    function nativeUsdE18() external view returns(uint256,uint256){return(120_000 ether,block.timestamp);}
}
