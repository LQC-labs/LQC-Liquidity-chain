// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {LQCReceiptInclusion as R} from "receipt/LQCReceiptInclusion.sol";

/// @notice Isolated proof of a successful, explicitly reviewed service revenue event.
/// @dev Recent canonical block inclusion is not economic finality. No ledger or payout authority.
contract LQCServiceRevenueProof {
    error InvalidRevenueProof();
    bytes32 public constant EVENT=keccak256("ServiceRevenueReceived(uint256,address,uint256)");
    address public immutable source;
    bytes32 public immutable sourceHash;
    uint256 public immutable chainId;
    bytes32 public immutable reviewEvidence;
    uint256 public immutable confirmations;
    struct Proof {
        uint256 height;uint256 txIndex;uint256 logIndex;
        bytes header;bytes transaction;bytes receipt;
        bytes[] transactionNodes;bytes[] receiptNodes;
    }
    struct Revenue {bytes32 id;bytes32 transactionHash;uint256 project;address asset;uint256 gross;bytes32 blockHash;}
    constructor(address source_,bytes32 hash,uint256 chain,bytes32 evidence,uint256 depth) {
        if(source_.code.length==0||source_.codehash!=hash||chain!=block.chainid||
            evidence==0||depth==0||depth>256)revert InvalidRevenueProof();
        source=source_;sourceHash=hash;chainId=chain;reviewEvidence=evidence;confirmations=depth;
    }
    function _at(bytes memory raw,R.Item memory list,uint256 index) private pure returns(R.Item memory a){
        (a,,)=R._field(raw,list,index);
    }
    function _ends(bytes memory raw,R.Item memory list,uint256 index) private pure {
        (,,uint256 end)=R._field(raw,list,index);
        if(end!=list.end)revert InvalidRevenueProof();
    }
    function _uint(bytes memory raw,R.Item memory a) private pure returns(uint256) {
        uint256 n=a.end-a.start;
        if(a.list||n>32||(n!=0&&raw[a.start]==0))revert InvalidRevenueProof();
        return uint256(R._word(raw,a,n));
    }
    function verify(Proof calldata p) external view returns(Revenue memory v) {
        if(block.chainid!=chainId||source.codehash!=sourceHash||p.height>=block.number||
            block.number-p.height<confirmations||block.number-p.height>256||
            p.receipt.length==0||p.transaction.length==0)revert InvalidRevenueProof();
        _checkScope(p.height);
        v.blockHash=blockhash(p.height);
        if(v.blockHash==0)revert InvalidRevenueProof();
        bytes memory h=p.header;
        if(_uint(h,_at(h,R._root(h,0),8))!=p.height)revert InvalidRevenueProof();
        v.transactionHash=keccak256(p.transaction);
        if(v.transactionHash!=R.includedHash(p.header,v.blockHash,p.txIndex,p.transactionNodes,4)||
            keccak256(p.receipt)!=R.receiptHash(p.header,v.blockHash,p.txIndex,p.receiptNodes))revert InvalidRevenueProof();
        (v.project,v.asset,v.gross)=decodeRevenue(p.receipt,p.logIndex);
        v.id=keccak256(abi.encode(chainId,v.transactionHash,p.logIndex));
    }
    function _checkScope(uint256) internal view virtual {}

    /// @dev Parsing alone is NOT a proof. Only verify authenticates inclusion.
    function decodeRevenue(bytes memory raw,uint256 index) internal view virtual returns(uint256 project,address asset,uint256 gross){
        if(raw.length==0)revert InvalidRevenueProof();
        uint8 kind=uint8(raw[0]);
        if(kind<128&&kind!=1&&kind!=2&&kind!=3&&kind!=4)revert InvalidRevenueProof();
        R.Item memory receipt=R._root(raw,kind<128?1:0);
        _ends(raw,receipt,3);
        if(_uint(raw,_at(raw,receipt,0))!=1)revert InvalidRevenueProof();
        R.Item memory log=_at(raw,_at(raw,receipt,3),index);
        _ends(raw,log,2);
        if(address(uint160(uint256(R._word(raw,_at(raw,log,0),20))))!=source)revert InvalidRevenueProof();
        R.Item memory topics=_at(raw,log,1);
        _ends(raw,topics,2);
        if(R._word(raw,_at(raw,topics,0),32)!=EVENT)revert InvalidRevenueProof();
        project=uint256(R._word(raw,_at(raw,topics,1),32));
        uint256 token=uint256(R._word(raw,_at(raw,topics,2),32));
        if(token>type(uint160).max)revert InvalidRevenueProof();
        // The preceding range check establishes canonical zero padding of the ABI address.
        assembly ("memory-safe") { asset := token }
        gross=uint256(R._word(raw,_at(raw,log,2),32));
        if(project==0||asset==address(0)||gross==0)revert InvalidRevenueProof();
    }
}
