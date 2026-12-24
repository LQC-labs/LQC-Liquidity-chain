// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {LQCSolverRegistry} from "./LQCSolverRegistry.sol";
import {LQCSolverBondVault} from "./LQCSolverBondVault.sol";

contract LQCSolverAssignment {
    LQCSolverBondVault public immutable bondVault;
    LQCSolverRegistry public immutable exposureRegistry;
    mapping(bytes32 => uint256) public reservedExposure;
    error InsufficientCollateral();
    event ExposureReleased(bytes32 indexed intentHash, uint256 amount);
    struct Assignment { address solver; bytes32 quoteHash; uint256 score; uint256 expiresAt; bool consumed; }
    mapping(bytes32=>Assignment) public assignments;
    address public owner;
    address public assigner;
    address public intentHub;

    error Unauthorized(); error InvalidAddress(); error InvalidAssignment(); error AlreadyAssigned(); error AssignmentExpired(); error AssignmentAlreadyConsumed(); error WrongSolver();
    event AssignerUpdated(address indexed assigner); event IntentHubUpdated(address indexed intentHub);
    event SolverAssigned(bytes32 indexed intentHash,address indexed solver,bytes32 indexed quoteHash,uint256 score,uint256 expiresAt);
    event AssignmentConsumed(bytes32 indexed intentHash,address indexed solver);

    constructor(address owner_, LQCSolverBondVault vault_) {
        if (owner_ == address(0) || address(vault_).code.length == 0) revert InvalidAddress();
        owner = owner_;
        bondVault = vault_;
        exposureRegistry = vault_.exposureRegistry();
    }
    modifier onlyOwner(){if(msg.sender!=owner)revert Unauthorized();_;}
    modifier onlyAssigner(){if(msg.sender!=assigner)revert Unauthorized();_;}
    modifier onlyIntentHub(){if(msg.sender!=intentHub)revert Unauthorized();_;}

    function setAssigner(address next) external onlyOwner {if(next==address(0))revert InvalidAddress();assigner=next;emit AssignerUpdated(next);}
    function setIntentHub(address next) external onlyOwner {if(next==address(0))revert InvalidAddress();intentHub=next;emit IntentHubUpdated(next);}

    function assign(bytes32 intentHash,address solver,bytes32 quoteHash,uint256 score,uint256 expiresAt,uint256 amount) external onlyAssigner {
        if(intentHash==bytes32(0)||solver==address(0)||quoteHash==bytes32(0)||score==0||expiresAt<=block.timestamp)revert InvalidAssignment();
        if(assignments[intentHash].solver!=address(0))revert AlreadyAssigned();
        (,uint256 exposure,) = exposureRegistry.solvers(solver);
        if (amount == 0 || bondVault.balances(solver,bondVault.stablecoin()) < exposure + amount) {
            revert InsufficientCollateral();
        }
        exposureRegistry.increaseExposure(solver, amount);
        reservedExposure[intentHash] = amount;
        assignments[intentHash]=Assignment(solver,quoteHash,score,expiresAt,false);
        emit SolverAssigned(intentHash,solver,quoteHash,score,expiresAt);
    }

    function consume(bytes32 intentHash,address solver,bytes32 quoteHash) external onlyIntentHub {
        Assignment storage a=assignments[intentHash];
        if(a.solver==address(0))revert InvalidAssignment();
        if(a.consumed)revert AssignmentAlreadyConsumed();
        if(block.timestamp>a.expiresAt)revert AssignmentExpired();
        if(a.solver!=solver)revert WrongSolver();
        if(a.quoteHash!=quoteHash)revert InvalidAssignment();
        a.consumed=true;emit AssignmentConsumed(intentHash,solver);
    }

    function releaseSettled(bytes32 intentHash) external onlyIntentHub {
        if (!assignments[intentHash].consumed) revert InvalidAssignment();
        _release(intentHash);
    }

    function cancelReservation(bytes32 intentHash) external onlyAssigner {
        if (assignments[intentHash].consumed) revert AssignmentAlreadyConsumed();
        assignments[intentHash].consumed = true;
        _release(intentHash);
    }

    function releaseExpired(bytes32 intentHash) external {
        Assignment storage assignment = assignments[intentHash];
        if (assignment.consumed || block.timestamp < assignment.expiresAt) revert InvalidAssignment();
        assignment.consumed = true;
        _release(intentHash);
    }

    function _release(bytes32 intentHash) private {
        uint256 amount = reservedExposure[intentHash];
        if (amount == 0) revert InvalidAssignment();
        delete reservedExposure[intentHash];
        exposureRegistry.decreaseExposure(assignments[intentHash].solver, amount);
        emit ExposureReleased(intentHash, amount);
    }
}
