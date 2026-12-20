// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;
import {KeyManagedAccount} from "./KeyManagedAccount.sol";
import {IProtectedToken} from "./HybridSmartAccount.sol";
import {IQShieldVerifier} from "./QShieldAdapter.sol";
import {RwaExecution} from "./RwaExecution.sol";

contract RwaAccount is KeyManagedAccount {
    bytes32 private constant RWA_SPONSORED=keccak256("RwaSponsoredExecution(bytes32 execution,bytes32 budget)");
    RwaExecution public immutable venue;
    bytes32 public immutable venueHash;
    address public immutable relay;
    bytes32 public immutable relayHash;
    constructor(address owner_,IProtectedToken idleToken,IQShieldVerifier verifier_,bytes32 verifierHash,
        bytes memory key,bytes32[3] memory guardians,RwaExecution venue_,address relay_,address unused,Finance memory finance)
        KeyManagedAccount(owner_,idleToken,verifier_,verifierHash,key,guardians,60,address(venue_),unused,keccak256("isolated-rwa"),finance) {
        if(relay_.code.length==0||address(venue_).code.length==0)revert InvalidConfiguration();
        venue=venue_;venueHash=address(venue_).codehash;relay=relay_;relayHash=relay_.codehash;
    }
    function sponsoredDigest(Authorization calldata auth,bytes32 budget) public view returns(bytes32){
        return typed(keccak256(abi.encode(RWA_SPONSORED,executionDigest(auth),budget)));
    }
    function executeSponsored(Call[] calldata calls,Authorization calldata auth,bytes32 budget,bytes calldata proof) external guarded {
        if(msg.sender!=relay||relay.codehash!=relayHash||budget==0||proof.length!=5326||calls.length!=1||
            calls[0].to!=address(venue)||bytes4(calls[0].data)!=RwaExecution.fill.selector)revert InvalidAuthorization();
        executeBound(calls,auth,proof[:65],proof[65:2017],proof[2017:],sponsoredDigest(auth,budget));
    }
    function validate(Call calldata item,bytes4 selector) internal view override returns(Spend memory){
        if(item.to!=address(venue)||item.to.codehash!=venueHash)revert InvalidAuthorization();
        if(selector==RwaExecution.cancel.selector&&item.data.length==36)return Spend(token,0,1,0);
        if(selector!=RwaExecution.fill.selector)revert InvalidAuthorization();
        RwaExecution.Order memory o=abi.decode(item.data[4:],(RwaExecution.Order));
        venue.preview(o);
        uint256 amount=o.side==0?o.paymentAmount:o.quantity;
        return Spend(IProtectedToken(o.side==0?o.payment:o.stock),amount,amount,0);
    }
}
