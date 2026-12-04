// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface ILegacySourceIndex {
    function usedSource(bytes32 source) external view returns(bool);
}

/// @notice Fail-closed crosswalk for split settlement. Holds no tokens and cannot pay either Vault.
contract CreatorObligationRegistry {
    enum Status { UNVERIFIED, NEW_ONLY, LEGACY_UNPAID, LEGACY_PAID, LEGACY_MIGRATED }
    struct Origin { uint256 chain; bytes32 txHash; uint256 logIndex; address service; bytes32 verifiedBlock; }
    struct Terms { address asset; address creator; address space; uint256 creatorAmount; uint256 spaceAmount; }
    struct Review {
        Status status;
        uint256 originHeight;
        bytes32 originHash;
        address service;
        bytes32 termsHash;
        bytes32 creatorLegacyAlias;
        bytes32 spaceLegacyAlias;
    }

    bytes32 private constant REVENUE_DOMAIN=keccak256("LQC_CANONICAL_SERVICE_REVENUE_V1");
    address public immutable governance;
    address public immutable reviewer;
    address public immutable spaceVault;
    ILegacySourceIndex public immutable legacyVault;
    bytes32 public immutable legacyRuntime;
    bytes32 public certifiedManifest;
    uint256 public cutoverHeight;
    bytes32 public proposedCertificate;
    mapping(bytes32=>Review) public reviews;
    mapping(bytes32=>bytes32) public aliasOwner;
    error BlockedObligation();
    event CertificateProposed(bytes32 indexed certificate);
    event CertificateAccepted(bytes32 indexed manifest, uint256 height, bytes32 blockHash);
    event ObligationReviewed(bytes32 indexed eventId, Status status, bytes32 creatorAlias, bytes32 spaceAlias);
    event ObligationHeld(bytes32 indexed eventId);

    constructor(address governance_,address reviewer_,address legacy_) {
        if(governance_==address(0)||reviewer_==address(0)||governance_==reviewer_||legacy_.code.length==0)
            revert BlockedObligation();
        governance=governance_;reviewer=reviewer_;spaceVault=msg.sender;
        legacyVault=ILegacySourceIndex(legacy_);legacyRuntime=legacy_.codehash;
    }

    function certificate(bytes32 manifest,uint256 height,bytes32 blockHash) public view returns(bytes32) {
        return keccak256(abi.encode(block.chainid,address(legacyVault),legacyRuntime,spaceVault,address(this),manifest,height,blockHash));
    }

    function proposeCertificate(bytes32 commitment) external {
        if(msg.sender!=reviewer||certifiedManifest!=0||commitment==0)revert BlockedObligation();
        proposedCertificate=commitment;
        emit CertificateProposed(commitment);
    }

    function acceptCertificate(bytes32 manifest,uint256 height,bytes32 blockHash) external {
        if(msg.sender!=governance||certifiedManifest!=0||manifest==0||blockHash==0||height==0||
            height>=block.number||certificate(manifest,height,blockHash)!=proposedCertificate)revert BlockedObligation();
        certifiedManifest=manifest;cutoverHeight=height;
        emit CertificateAccepted(manifest,height,blockHash);
    }

    // The economic event identity deliberately excludes amount, reward ID, project and payee.
    // One decision applies to both role slots. A legacy overlap in either slot blocks the event.
    function eventKey(Origin calldata o) public pure returns(bytes32) {
        return keccak256(abi.encode(o.chain,o.txHash,o.logIndex));
    }

    function publish(Origin calldata o,Terms calldata t,uint256 originHeight,Status status,
        bytes32 creatorAlias,bytes32 spaceAlias) external
    {
        bytes32 id=eventKey(o);
        if(msg.sender!=reviewer||status==Status.UNVERIFIED||o.chain!=block.chainid||
            o.txHash==0||o.service==address(0)||o.verifiedBlock==0||originHeight==0||originHeight>=block.number||
            creatorAlias==0||spaceAlias==0||creatorAlias==spaceAlias||
            aliasOwner[creatorAlias]!=0||aliasOwner[spaceAlias]!=0||reviews[id].originHash!=0||
            (status==Status.NEW_ONLY&&(certifiedManifest==0||originHeight<=cutoverHeight||t.asset==address(0)||
                t.creator==address(0)||t.space==address(0)||(t.creatorAmount==0&&t.spaceAmount==0)))) revert BlockedObligation();
        aliasOwner[creatorAlias]=id;aliasOwner[spaceAlias]=id;
        reviews[id]=Review(status,originHeight,o.verifiedBlock,o.service,keccak256(abi.encode(t)),creatorAlias,spaceAlias);
        emit ObligationReviewed(id,status,creatorAlias,spaceAlias);
    }

    function hold(bytes32 id) external {
        if((msg.sender!=reviewer&&msg.sender!=governance)||reviews[id].status!=Status.NEW_ONLY)
            revert BlockedObligation();
        reviews[id].status=Status.UNVERIFIED;
        emit ObligationHeld(id);
    }

    function requireNewOnly(Origin calldata o,Terms calldata t) external view {
        bytes32 id=eventKey(o);
        Review storage r=reviews[id];
        if(msg.sender!=spaceVault||certifiedManifest==0||o.chain!=block.chainid||r.status!=Status.NEW_ONLY||
            r.originHeight<=cutoverHeight||r.originHash!=o.verifiedBlock||r.service!=o.service||
            r.termsHash!=keccak256(abi.encode(t))||address(legacyVault).codehash!=legacyRuntime||
            legacyVault.usedSource(r.creatorLegacyAlias)||legacyVault.usedSource(r.spaceLegacyAlias)||
            legacyVault.usedSource(keccak256(abi.encode(REVENUE_DOMAIN,id,uint8(1))))||
            legacyVault.usedSource(keccak256(abi.encode(REVENUE_DOMAIN,id,uint8(2))))) revert BlockedObligation();
    }
}
