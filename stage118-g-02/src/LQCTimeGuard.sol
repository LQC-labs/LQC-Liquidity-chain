// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice Pure time-policy predicates; callers supply the actual block time.
/// @dev Not an independent clock, oracle authenticator, or authorization check.
/// No storage, external calls, deployment or new privileged role.
library LQCTimeGuard {
    function fresh(uint256 observedAt, uint256 now_, uint256 maxAge) internal pure returns (bool) {
        return observedAt != 0 && observedAt <= now_ && now_ - observedAt <= maxAge;
    }

    function beforeExpiry(uint256 now_, uint256 expiry) internal pure returns (bool) {
        return now_ < expiry;
    }

    function withinDeadline(uint256 now_, uint256 deadline) internal pure returns (bool) {
        return now_ <= deadline;
    }

    function permitLifetime(uint256 now_, uint256 expiry, uint256 maxLifetime) internal pure returns (bool) {
        return beforeExpiry(now_, expiry) && expiry - now_ <= maxLifetime;
    }

    function withinSkew(uint256 a, uint256 b, uint256 maxSkew) internal pure returns (bool) {
        return (a >= b ? a - b : b - a) <= maxSkew;
    }

    function freshPair(uint256 a, uint256 b, uint256 now_, uint256 maxAge, uint256 maxSkew)
        internal pure returns (bool)
    {
        return fresh(a, now_, maxAge) && fresh(b, now_, maxAge) && withinSkew(a, b, maxSkew);
    }
}
