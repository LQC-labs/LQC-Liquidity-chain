// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @dev Context comes from the Relay's typed route validation, never from unsigned external input.
interface IGaslessAccountingAdapter {
    function capture(bytes calldata context,address account) external view returns(bytes memory);
    function reconcile(bytes calldata context,bytes calldata before_,bytes calldata after_) external view;
}
