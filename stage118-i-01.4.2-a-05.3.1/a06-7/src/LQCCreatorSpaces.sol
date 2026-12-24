// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface ISpaceRewardVault {
    function rewards(bytes32 id) external view returns(bytes32,bytes32,uint8,address,address,uint256,bool);
}
interface ISpace1271 {
    function isValidSignature(bytes32 digest,bytes calldata signature) external view returns(bytes4);
}

/// @notice Space membership and reward obligations. Custody and recipient-authorized payment stay in the Vault.
contract LQCCreatorSpaces {
    uint8 public constant SPACE_COUNT=10;
    uint8 public constant SPACE_CAP=25;
    uint16 public constant TOTAL_CAP=250;
    enum Status { None, Pending, Active, Exiting, Approved, Rejected, Exited }
    struct Member {uint8 space; Status status;}
    struct Book {uint256 revenue; uint256 managerShare;}
    struct Credit {uint256 amount; bool paid;}
    address public immutable governance;
    address public immutable accounting;
    address public immutable exitAttestor;
    mapping(address=>bytes32) public exitClearance;
    ISpaceRewardVault public immutable vault;
    address[11] public managers;
    uint8[11] public occupied;
    uint16 public totalCreators;
    mapping(address=>uint8) public managerSpace;
    mapping(address=>Member) public members;
    mapping(address=>uint256) public registrationNonce;
    mapping(bytes32=>bool) public completedExit;
    mapping(bytes32=>bool) public usedRevenue;
    mapping(bytes32=>Book) public books;
    mapping(bytes32=>Credit) public credits;
    mapping(address=>uint256) public openCredits;
    mapping(address=>uint256) public exitCutoff;

    error Unauthorized();
    error InvalidState();
    event Registered(address indexed wallet,uint8 indexed space,bool manager);
    event CreatorApproved(address indexed wallet,uint8 indexed space);
    event CreatorRejected(address indexed wallet,uint8 indexed space);
    event CreatorActivated(address indexed wallet,uint8 indexed space);
    event ApplicationCancelled(address indexed wallet,uint8 indexed space);
    event ExitRequested(address indexed wallet,uint8 indexed space);
    event ExitClearanceRecorded(address indexed wallet,uint256 indexed round,bytes32 evidence);
    event ExitCompleted(address indexed wallet,uint8 indexed space);
    event RevenueRecorded(bytes32 indexed evidence,uint8 indexed space,address indexed creator,address asset,uint256 cutoff,uint256 amount);
    event CreditAccrued(bytes32 indexed source,uint8 indexed space,address indexed wallet,address asset,uint256 cutoff,uint256 round);
    event VaultPaymentMatched(bytes32 indexed source,bytes32 indexed reward,address indexed wallet);

    bytes32 private constant DOMAIN=keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant REGISTRATION=keccak256("Registration(address wallet,uint8 space,bool manager,uint256 nonce,uint256 deadline)");
    uint256 private constant HALF_ORDER=0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    constructor(address governance_,address accounting_,ISpaceRewardVault vault_,address exitAttestor_){
        if(governance_==address(0)||accounting_==address(0)||governance_==accounting_||address(vault_).code.length==0||
           exitAttestor_==address(0)||exitAttestor_==governance_||exitAttestor_==accounting_)
            revert InvalidState();
        governance=governance_;
        accounting=accounting_;
        vault=vault_;
        exitAttestor=exitAttestor_;
    }

    function registrationDigest(address wallet,uint8 space,bool manager,uint256 deadline) public view returns(bytes32){
        bytes32 domain=keccak256(abi.encode(DOMAIN,keccak256("LQC Creator Spaces"),keccak256("4"),block.chainid,address(this)));
        bytes32 data=keccak256(abi.encode(REGISTRATION,wallet,space,manager,registrationNonce[wallet],deadline));
        return keccak256(abi.encodePacked(hex"1901",domain,data));
    }

    function _register(address wallet,uint8 space,bool manager,uint256 deadline,bytes calldata signature) private {
        if(space==0||space>SPACE_COUNT||wallet==address(0)||wallet==governance||wallet==accounting||
           managerSpace[wallet]!=0||
           (members[wallet].status!=Status.None&&(manager||members[wallet].status!=Status.Rejected))||
           deadline<block.timestamp)revert InvalidState();
        bytes32 digest=registrationDigest(wallet,space,manager,deadline);
        if(wallet.code.length!=0){
            if(ISpace1271(wallet).isValidSignature(digest,signature)!=0x1626ba7e)revert Unauthorized();
        }else{
            if(signature.length!=65)revert Unauthorized();
            bytes32 r=bytes32(signature[:32]);
            bytes32 s=bytes32(signature[32:64]);
            uint8 v=uint8(signature[64]);
            if(uint256(s)>HALF_ORDER||(v!=27&&v!=28)||ecrecover(digest,v,r,s)!=wallet)revert Unauthorized();
        }
        ++registrationNonce[wallet];
        emit Registered(wallet,space,manager);
    }

    function registerManager(address wallet,uint8 space,uint256 deadline,bytes calldata signature) external {
        if(msg.sender!=governance)revert Unauthorized();
        if(space==0||space>SPACE_COUNT||managers[space]!=address(0))revert InvalidState();
        _register(wallet,space,true,deadline,signature);
        managers[space]=wallet;
        managerSpace[wallet]=space;
    }

    function applyCreator(uint8 space,uint256 deadline,bytes calldata signature) external {
        if(space==0||space>SPACE_COUNT||managers[space]==address(0))revert InvalidState();
        _register(msg.sender,space,false,deadline,signature);
        members[msg.sender]=Member(space,Status.Pending);
    }

    function creatorStatus(address wallet) external view returns(Status){
        if(members[wallet].status==Status.None&&completedExit[keccak256(abi.encode(wallet))])return Status.Exited;
        return members[wallet].status;
    }

    function cancelApplication(uint256 round) external {
        if(round!=registrationNonce[msg.sender])revert InvalidState();
        Member memory m=members[msg.sender];
        if(m.status==Status.Approved){
            --occupied[m.space];
            --totalCreators;
        }else if(m.status!=Status.Pending)revert InvalidState();
        delete members[msg.sender];
        emit ApplicationCancelled(msg.sender,m.space);
    }

    function approveCreator(address wallet,uint256 round) external {
        if(round!=registrationNonce[wallet])revert InvalidState();
        Member storage m=members[wallet];
        if(m.space==0||msg.sender!=managers[m.space])revert Unauthorized();
        if(m.status!=Status.Pending||occupied[m.space]>=SPACE_CAP||totalCreators>=TOTAL_CAP)revert InvalidState();
        m.status=Status.Approved;
        ++occupied[m.space];
        ++totalCreators;
        emit CreatorApproved(wallet,m.space);
    }

    function rejectCreator(address wallet,uint256 round) external {
        if(round!=registrationNonce[wallet])revert InvalidState();
        Member storage m=members[wallet];
        if(m.space==0||msg.sender!=managers[m.space])revert Unauthorized();
        if(m.status!=Status.Pending)revert InvalidState();
        m.status=Status.Rejected;
        emit CreatorRejected(wallet,m.space);
    }

    function activateCreator(uint256 round) external {
        if(round!=registrationNonce[msg.sender])revert InvalidState();
        Member storage m=members[msg.sender];
        if(m.status!=Status.Approved)revert InvalidState();
        m.status=Status.Active;
        emit CreatorActivated(msg.sender,m.space);
    }

    function requestExit(uint256 round) external {
        if(round!=registrationNonce[msg.sender])revert InvalidState();
        Member storage m=members[msg.sender];
        if(m.status!=Status.Active)revert InvalidState();
        m.status=Status.Exiting;
        exitCutoff[msg.sender]=nextCutoff(block.timestamp);
        emit ExitRequested(msg.sender,m.space);
    }

    /// @notice The independent attestor certifies the immutable SPACE-04 journal and legacy liabilities.
    function attestExit(address wallet,uint256 round,bytes32 evidence) external {
        if(msg.sender!=exitAttestor)revert Unauthorized();
        if(round!=registrationNonce[wallet]||members[wallet].status!=Status.Exiting||
            block.timestamp<exitCutoff[wallet]||openCredits[wallet]!=0||evidence==bytes32(0)||
            exitClearance[wallet]!=bytes32(0))revert InvalidState();
        exitClearance[wallet]=evidence;
        emit ExitClearanceRecorded(wallet,round,evidence);
    }

    function completeExit(uint256 round) external {
        if(round!=registrationNonce[msg.sender])revert InvalidState();
        Member memory m=members[msg.sender];
        if(m.status!=Status.Exiting||openCredits[msg.sender]!=0||block.timestamp<exitCutoff[msg.sender]||
           exitClearance[msg.sender]==bytes32(0))revert InvalidState();
        delete members[msg.sender];
        delete exitCutoff[msg.sender];
        delete exitClearance[msg.sender];
        completedExit[keccak256(abi.encode(msg.sender))]=true;
        --occupied[m.space];
        --totalCreators;
        emit ExitCompleted(msg.sender,m.space);
    }

    function _yearStart(uint256 y) private pure returns(uint256){
        uint256 previous=y-1;
        return (y-1970)*365+previous/4-previous/100+previous/400-477;
    }

    function _midnight(uint256 day) private pure returns(uint256){
        uint256 year=1970+day/366;
        while(_yearStart(year+1)<=day)++year;
        uint256 start=_yearStart(year);
        uint256 leap=_yearStart(year+1)-start-365;
        uint256 marchEnd=start+89+leap;
        uint256 octoberEnd=start+303+leap;
        uint256 spring=marchEnd-(marchEnd+4)%7;
        uint256 autumn=octoberEnd-(octoberEnd+4)%7;
        return day*1 days-(day>spring&&day<=autumn?1 hours:0);
    }

    /// @notice Next Europe/London midnight under the current last-Sunday UK DST rules.
    function nextCutoff(uint256 timestamp) public pure returns(uint256){
        uint256 day=timestamp/1 days+1;
        uint256 end=_midnight(day);
        return end>timestamp?end:_midnight(day+1);
    }

    uint8 public constant NET_REVENUE = 2;

    function campaign(uint8 space) public view returns(bytes32){return keccak256(abi.encode(address(this),space));}
    function sourceAt(uint8 space,uint256 cutoff,address asset,address wallet,uint256 round) public view returns(bytes32){
        return keccak256(abi.encode(block.chainid,campaign(space),cutoff,asset,wallet,round));
    }

    function source(uint8 space,uint256 cutoff,address asset,address wallet) public view returns(bytes32){
        return sourceAt(space,cutoff,asset,wallet,managerSpace[wallet]==space?0:registrationNonce[wallet]);
    }

    /// @dev An accounting officer records finalized net revenue attributable to a Creator's performance.
    /// The source must be recorded while the Creator is active; settlement grants may be issued after exit is requested.
    function recordRevenue(address creator,uint256 round,address asset,uint256 amount,bytes32 evidence) external {
        if(msg.sender!=accounting)revert Unauthorized();
        Member memory m=members[creator];
        if(m.status!=Status.Active||round!=registrationNonce[creator]||asset.code.length==0||amount==0||evidence==bytes32(0)||usedRevenue[evidence])
            revert InvalidState();
        usedRevenue[evidence]=true;
        uint256 cutoff=nextCutoff(block.timestamp);
        Book storage b=books[keccak256(abi.encode(m.space,cutoff,asset))];
        b.revenue+=amount;
        uint256 share=b.revenue/100*15+(b.revenue%100)*15/100;
        uint256 delta=share-b.managerShare;
        b.managerShare=share;
        _credit(m.space,cutoff,asset,managers[m.space],delta);
        _credit(m.space,cutoff,asset,creator,amount-delta);
        emit RevenueRecorded(evidence,m.space,creator,asset,cutoff,amount);
    }

    function _credit(uint8 space,uint256 cutoff,address asset,address wallet,uint256 amount) private {
        if(amount==0)return;
        bytes32 key=source(space,cutoff,asset,wallet);
        Credit storage c=credits[key];
        if(c.amount==0){
            ++openCredits[wallet];
            emit CreditAccrued(key,space,wallet,asset,cutoff,managerSpace[wallet]==space?0:registrationNonce[wallet]);
        }
        c.amount+=amount;
    }

    /// @notice Clears a payable book only after the existing Vault actually pays the matching grant.
    function reconcilePayment(uint8 space,uint256 cutoff,address asset,address wallet,bytes32 reward) external {
        if(block.timestamp<cutoff)revert InvalidState();
        bytes32 key=source(space,cutoff,asset,wallet);
        Credit storage c=credits[key];
        (bytes32 grantSource,bytes32 grantCampaign,uint8 category,address token,address recipient,uint256 amount,bool paid)=vault.rewards(reward);
        if(c.amount==0||c.paid||!paid||grantSource!=key||grantCampaign!=campaign(space)||category!=NET_REVENUE||
           token!=asset||recipient!=wallet||amount!=c.amount)revert InvalidState();
        c.paid=true;
        --openCredits[wallet];
        emit VaultPaymentMatched(key,reward,wallet);
    }
}
