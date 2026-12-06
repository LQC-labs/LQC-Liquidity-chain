// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

interface INativeBudgetQuote {
    function nativeUsdE18() external view returns(uint256 price,uint256 observedAt);
}

contract LQCGaslessBudgetManager {
    address public immutable relay;
    INativeBudgetQuote public nativeQuote;
    bytes32 private nativeQuoteCodeHash;
    error InvalidNotional();
    error MonthlyBudgetUnavailable();
    error InvalidRequest();
    error Unauthorized();
    event MonthlyExpense(bytes32 indexed txHash,uint256 indexed month,uint256 actualUsd,uint256 releasedUsd);
    struct MonthlyReservation { uint256 usd; uint256 nativePrice; }
    mapping(bytes32=>MonthlyReservation) public monthlyReservations;
    mapping(uint256=>uint256) public monthlySpentUsdE18;
    mapping(bytes32=>bool) public recordedExpense;
    mapping(bytes32=>bool) public emergencyReservation;
    mapping(uint256=>uint256) public emergencySpentUsdE18;
    uint256 public pendingEmergencyUsdE18;
    uint256 public pendingUsdE18;
    uint256 public monthlyCapUsdE18=1_000 ether;

    constructor() {relay=msg.sender;}
    modifier onlyRelay(){if(msg.sender!=relay)revert Unauthorized();_;}

    function configure(address quote,uint256 cap) external onlyRelay {
        if(quote.code.length==0||cap>type(uint128).max)revert InvalidRequest();
        nativeQuote=INativeBudgetQuote(quote);
        nativeQuoteCodeHash=quote.codehash;
        monthlyCapUsdE18=cap;
    }

    // UTC Gregorian month, keyed as year * 12 + month - 1.
    function monthAt(uint256 timestamp) public pure returns(uint256) {
        uint256 daysSinceMarch=timestamp/1 days+719468;
        uint256 era=daysSinceMarch/146097;
        uint256 dayOfEra=daysSinceMarch%146097;
        uint256 yearOfEra=(dayOfEra-dayOfEra/1460+dayOfEra/36524-dayOfEra/146096)/365;
        uint256 dayOfYear=dayOfEra-(365*yearOfEra+yearOfEra/4-yearOfEra/100);
        return (era*400+yearOfEra)*12+(5*dayOfYear+2)/153+2;
    }

    function _usd(uint256 weiAmount,uint256 price) private pure returns(uint256) {
        if(price==0||price>type(uint128).max||weiAmount>type(uint128).max)revert InvalidNotional();
        uint256 product=weiAmount*price;
        return product/1 ether+(product%1 ether==0?0:1);
    }

    function monthlyBudgetStatus(uint256 weiAmount) external view returns(bool) {
        return monthlyBudgetStatusFor(weiAmount,false);
    }

    function monthlyBudgetStatusFor(uint256 weiAmount,bool emergency) public view returns(bool) {
        (uint256 price,bool available)=_nativePrice();
        return available&&_withinMonthlyCap(_usd(weiAmount,price),emergency);
    }

    function _nativePrice() private view returns(uint256 price,bool available) {
        if(address(nativeQuote)==address(0)||address(nativeQuote).codehash!=nativeQuoteCodeHash)return (0,false);
        try nativeQuote.nativeUsdE18() returns(uint256 current,uint256 observedAt) {
            return (current,current>0&&current<=type(uint128).max&&observedAt>0&&observedAt<=block.timestamp&&
                block.timestamp-observedAt<=120);
        } catch {return (0,false);}
    }

    function _withinMonthlyCap(uint256 usd,bool emergency) private view returns(bool) {
        uint256 month=monthAt(block.timestamp);
        uint256 used=pendingUsdE18+monthlySpentUsdE18[month];
        if(used+usd>monthlyCapUsdE18)return false;
        uint256 urgent=pendingEmergencyUsdE18+emergencySpentUsdE18[month];
        uint256 urgentCap=monthlyCapUsdE18/10;
        return emergency?urgent+usd<=urgentCap:used-urgent+usd<=monthlyCapUsdE18-urgentCap;
    }

    function reserveMonthly(bytes32 digest,uint256 weiAmount,bool emergency) external onlyRelay {
        if(digest==bytes32(0)||weiAmount==0||monthlyReservations[digest].usd!=0)revert InvalidRequest();
        (uint256 price,bool available)=_nativePrice();
        if(!available)revert MonthlyBudgetUnavailable();
        uint256 usd=_usd(weiAmount,price);
        if(!_withinMonthlyCap(usd,emergency))revert MonthlyBudgetUnavailable();
        pendingUsdE18+=usd;
        if(emergency){
            pendingEmergencyUsdE18+=usd;
            emergencyReservation[digest]=true;
        }
        monthlyReservations[digest]=MonthlyReservation(usd,price);
    }

    function recordMonthly(bytes32 digest,bytes32 txHash,uint256 timestamp,uint256 price,bool outer,uint256 actual) external onlyRelay returns(bool) {
        if(price==0)revert InvalidNotional();
        if(digest==bytes32(0)||txHash==bytes32(0)||recordedExpense[txHash])revert InvalidRequest();
        recordedExpense[txHash]=true;
        uint256 released;
        bool emergency;
        if(!outer) {
            MonthlyReservation memory reservation=monthlyReservations[digest];
            released=reservation.usd;
            if(released==0)revert InvalidRequest();
            pendingUsdE18-=released;
            emergency=emergencyReservation[digest];
            if(emergency){
                pendingEmergencyUsdE18-=released;
                delete emergencyReservation[digest];
            }
            delete monthlyReservations[digest];
        }
        uint256 usd=_usd(actual,price);
        uint256 month=monthAt(timestamp);
        monthlySpentUsdE18[month]+=usd;
        if(emergency)emergencySpentUsdE18[month]+=usd;
        emit MonthlyExpense(txHash,month,usd,released);
        bool current=month==monthAt(block.timestamp);
        uint256 total=monthlySpentUsdE18[month]+(current?pendingUsdE18:0);
        uint256 urgent=emergencySpentUsdE18[month]+(current?pendingEmergencyUsdE18:0);
        uint256 urgentCap=monthlyCapUsdE18/10;
        return total>monthlyCapUsdE18||urgent>urgentCap||total-urgent>monthlyCapUsdE18-urgentCap;
    }

}
