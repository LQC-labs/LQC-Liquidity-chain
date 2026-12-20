// SPDX-License-Identifier: MIT
pragma solidity ^0.8.30;

import {IQShieldVerifier} from "./QShieldAdapter.sol";

interface IProtectedToken {
    function transfer(address recipient,uint256 amount) external returns(bool);
    function approve(address spender,uint256 amount) external returns(bool);
}

/// @notice Local QShield counterpart to the fail-closed account from 048-D.
/// @dev Reuses the LQC Smart Account EIP-712 Authorization and call hashing scheme.
///      This candidate enables one pinned ERC20 transfer, Spot swap or collateral deposit per approval.
abstract contract HybridSmartAccount {
    struct Call { address to; uint256 value; bytes data; }
    struct Authorization {
        bytes32 callsHash;
        address executor;
        uint256 nonce;
        uint256 epoch;
        uint256 deadline;
        uint256 maxGasPrice;
    }

    bytes32 private constant DOMAIN=keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant CALL=keccak256("Call(address to,uint256 value,bytes data)");
    bytes32 private constant EXECUTION=keccak256("Authorization(bytes32 callsHash,address executor,uint256 nonce,uint256 epoch,uint256 deadline,uint256 maxGasPrice)");
    bytes32 private constant ROTATION=keccak256("RotateKey(bytes32 nextKeyHash,address executor,uint256 nonce,uint256 epoch,uint256 deadline,uint256 maxGasPrice)");
    uint256 private constant HALF_ORDER=0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    bytes4 private constant SWAP=bytes4(keccak256("swapExactInput(bytes32,address,address,uint256,uint256,address,uint256,bytes)"));
    bytes4 private constant DEPOSIT=bytes4(keccak256("depositCollateral(bytes32,uint256)"));
    uint256 private constant VERIFY_GAS=28_000_000;

    address public owner;
    IProtectedToken public immutable token;
    IQShieldVerifier public immutable verifier;
    bytes32 public immutable verifierRuntimeHash;
    address public immutable router;
    address public immutable lending;
    bytes32 public immutable market;
    bytes32 public publicKeyHash;
    uint256 public nonce;
    uint256 public epoch=1;
    bool private executing;

    error InvalidConfiguration();
    error InvalidAuthorization();
    error InvalidProof();
    error TransferFailed();

    event Executed(bytes32 indexed digest,uint256 indexed nonce,address indexed executor,address recipient,uint256 amount);
    event KeyChanged(uint256 indexed epoch,bytes32 indexed publicKeyHash);

    constructor(address owner_,IProtectedToken token_,IQShieldVerifier verifier_,bytes32 runtimeHash,bytes memory initialKey,address router_,address lending_,bytes32 market_) {
        if(owner_==address(0) || address(token_).code.length==0 || address(verifier_).code.length==0 ||
            address(verifier_).codehash!=runtimeHash || initialKey.length!=1952) revert InvalidConfiguration();
        if(router_.code.length==0 || lending_.code.length==0 || router_==lending_ || market_==bytes32(0))
            revert InvalidConfiguration();
        router=router_;
        lending=lending_;
        market=market_;
        owner=owner_;
        token=token_;
        verifier=verifier_;
        verifierRuntimeHash=runtimeHash;
        publicKeyHash=keccak256(initialKey);
        emit KeyChanged(epoch,publicKeyHash);
    }

    modifier guarded() {
        if(executing) revert InvalidAuthorization();
        executing=true;
        _;
        executing=false;
    }

    function domainSeparator() public view returns(bytes32) {
        return keccak256(abi.encode(DOMAIN,keccak256("LQC Smart Account"),keccak256("1"),block.chainid,address(this)));
    }

    function callsHash(Call[] calldata calls) public pure returns(bytes32) {
        if(calls.length!=1) revert InvalidAuthorization();
        Call calldata item=calls[0];
        return keccak256(abi.encodePacked(keccak256(abi.encode(CALL,item.to,item.value,keccak256(item.data)))));
    }

    function executionDigest(Authorization calldata auth) public view returns(bytes32) {
        return typed(keccak256(abi.encode(EXECUTION,auth.callsHash,auth.executor,auth.nonce,auth.epoch,auth.deadline,auth.maxGasPrice)));
    }

    function rotationDigest(Authorization calldata auth) public view returns(bytes32) {
        return typed(keccak256(abi.encode(ROTATION,auth.callsHash,auth.executor,auth.nonce,auth.epoch,auth.deadline,auth.maxGasPrice)));
    }

    function typed(bytes32 dataHash) internal view returns(bytes32) {
        return keccak256(abi.encodePacked(hex"1901",domainSeparator(),dataHash));
    }

    function checkAuthorization(Authorization calldata auth) internal view {
        if(auth.executor!=msg.sender || auth.nonce!=nonce || auth.epoch!=epoch ||
            auth.deadline<block.timestamp || tx.gasprice>auth.maxGasPrice) revert InvalidAuthorization();
    }

    function execute(Call[] calldata calls,Authorization calldata auth,bytes calldata classical,bytes calldata publicKey,bytes calldata pq)
        external guarded
    {
        checkAuthorization(auth);
        if(auth.callsHash!=callsHash(calls)) revert InvalidAuthorization();
        Call calldata item=calls[0];
        bytes calldata data=item.data;
        if(item.value!=0 || data.length<4) revert InvalidAuthorization();
        bytes4 selector=bytes4(data[:4]);
        uint256 amount;
        address recipient;
        if(item.to==address(token) && selector==IProtectedToken.transfer.selector && data.length==68){
            (recipient,amount)=abi.decode(data[4:],(address,uint256));
            if(recipient==address(0)) revert InvalidAuthorization();
        }else if(item.to==router && selector==SWAP){
            (,address tokenIn,address tokenOut,uint256 input,uint256 minimum,address receiver,,)=
                abi.decode(data[4:],(bytes32,address,address,uint256,uint256,address,uint256,bytes));
            if(tokenIn!=address(token) || tokenOut==address(token) || receiver!=address(this) || minimum==0)
                revert InvalidAuthorization();
            amount=input;
            recipient=receiver;
        }else if(item.to==lending && selector==DEPOSIT && data.length==68){
            (bytes32 id,uint256 collateral)=abi.decode(data[4:],(bytes32,uint256));
            if(id!=market) revert InvalidAuthorization();
            amount=collateral;
            recipient=address(this);
        }else revert InvalidAuthorization();
        if(amount==0) revert InvalidAuthorization();

        bytes32 digest=executionDigest(auth);
        checkProof(digest,classical,publicKey,pq);
        ++nonce;
        if(item.to==address(token)){
            if(!token.transfer(recipient,amount)) revert TransferFailed();
        }else{
            if(!token.approve(item.to,amount)) revert TransferFailed();
            (bool success,)=item.to.call(data);
            if(!success || !token.approve(item.to,0)) revert TransferFailed();
        }
        emit Executed(digest,auth.nonce,msg.sender,recipient,amount);
    }

    function checkProof(bytes32 digest,bytes calldata classical,bytes calldata publicKey,bytes calldata pq) internal view {
        checkClassical(digest,classical,owner);
        checkPq(digest,publicKey,pq,publicKeyHash);
    }

    function checkClassical(bytes32 digest,bytes calldata classical,address expected) internal pure {
        if(classical.length!=65) revert InvalidProof();
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly ("memory-safe") {
            r:=calldataload(classical.offset)
            s:=calldataload(add(classical.offset,32))
            v:=byte(0,calldataload(add(classical.offset,64)))
        }
        if(uint256(s)>HALF_ORDER || (v!=27 && v!=28) || ecrecover(digest,v,r,s)!=expected) revert InvalidProof();
    }

    function checkPq(bytes32 digest,bytes calldata publicKey,bytes calldata pq,bytes32 expected) internal view {
        if(publicKey.length!=1952 || pq.length!=3309 || keccak256(publicKey)!=expected ||
            address(verifier).codehash!=verifierRuntimeHash) revert InvalidProof();
        // The 32 digest bytes are the message for Pure ML-DSA with empty context.
        // The verifier performs its own FIPS 204 domain separation.
        try verifier.verify{gas:VERIFY_GAS}(publicKey,abi.encodePacked(digest),pq) returns(bool accepted) {
            if(!accepted) revert InvalidProof();
        } catch { revert InvalidProof(); }
    }

    // The previous hold account exposes a rejecting ERC-1271 response. Generic digest
    // validation stays closed until the intent hub supplies the typed execution fields.
    function isValidSignature(bytes32,bytes calldata) external pure returns(bytes4) {
        return 0xffffffff;
    }
}
