// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice The bounded replay schedule and a separate reference to pinned Chapel source settings.
library ForkProfiles {
    error UnsupportedFork();

    bytes32 internal constant BOHR_CODE = 0x743d6be5bb2a6ec0f7af519393eda1bc85f0eee79aa73d65a7d4804134dc0c00;
    bytes32 internal constant PASCAL_CODE = 0xe0e76734414f5a70db6bbe410b0e243b9200fb70274faef83684d089ac460ed3;
    bytes32 internal constant LORENTZ_CODE = 0xb4a24688a5059f846a0d6c226d6fe3f70021776ef363cb9a073fba6dba7bf91e;
    bytes32 internal constant SCHEDULE = keccak256(
        "LQC-054F:97/31337:Bohr1700000000:Pascal1700001992:Lorentz1700001996:Maxwell1700003996:Fermi1700004012:end1700004040:slot4:turn1");

    enum Era { Unsupported, Bohr, Pascal, Lorentz, Maxwell, Fermi, Osaka, Pasteur, Jenner }

    struct Rule {
        Era era;
        bytes32 codeHash;
        uint64 targetEpoch;
        uint8 voteDepth;
    }

    function isolated(uint64 time) internal pure returns (Rule memory) {
        if (time < 1700000000 || time >= 1700004040) revert UnsupportedFork();
        if (time >= 1700004012) return rule(Era.Fermi);
        if (time >= 1700003996) return rule(Era.Maxwell);
        if (time >= 1700001996) return rule(Era.Lorentz);
        if (time >= 1700001992) return rule(Era.Pascal);
        return rule(Era.Bohr);
    }

    /// @dev Read-only source reference. It confers no checkpoint or settlement authority.
    function chapelReference(uint64 time) internal pure returns (Rule memory) {
        if (time < 1724116996 || time > 1793241000) revert UnsupportedFork();
        if (time >= 1793241000) return rule(Era.Jenner);
        if (time >= 1784601000) return rule(Era.Pasteur);
        if (time >= 1774319400) return rule(Era.Osaka);
        if (time >= 1762741500) return rule(Era.Fermi);
        if (time >= 1748243100) return rule(Era.Maxwell);
        if (time >= 1744097580) return rule(Era.Lorentz);
        if (time >= 1740452880) return rule(Era.Pascal);
        return rule(Era.Bohr);
    }

    function rule(Era era) private pure returns (Rule memory) {
        if (era == Era.Bohr) return Rule(era,BOHR_CODE,200,1);
        if (era == Era.Pascal) return Rule(era,PASCAL_CODE,200,1);
        if (era == Era.Lorentz) return Rule(era,LORENTZ_CODE,500,1);
        return Rule(era,LORENTZ_CODE,1_000,era >= Era.Fermi ? 3 : 1);
    }

    function checkpointEpochAt(uint64 height,uint64 time) internal pure returns (uint64) {
        isolated(time);
        if (height >= 999) return 1_000;
        if (height >= 499) return 500;
        return 200;
    }

    /// @dev The post-block snapshot changes epoch length just before the new boundary.
    function nextEpoch(uint64 active,uint64 height,uint64 time) internal pure returns (uint64) {
        Rule memory profile = isolated(time);
        if (active != 200 && active != 500 && active != 1_000) revert UnsupportedFork();
        if (active > profile.targetEpoch) revert UnsupportedFork();
        if (active == 200 && profile.targetEpoch >= 500 && (height+1)%500 == 0) active = 500;
        if (active == 500 && profile.targetEpoch >= 1_000 && (height+1)%1_000 == 0) active = 1_000;
        return active;
    }
}
