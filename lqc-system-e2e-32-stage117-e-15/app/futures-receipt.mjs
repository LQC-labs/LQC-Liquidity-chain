const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const orderType='tuple(address user,uint256 marketId,uint8 action,uint256 sizeUsd,uint256 margin,bool isLong,uint256 priceLimit,uint256 positionId,uint256 deadline,uint256 nonce)';
export function futuresAbi(ethers) {
    return new ethers.Interface([
        'function executeAuthorizedPositionActionWithProof('+orderType+' request,bytes signature,bytes proof)',
        'event PositionOpened(address indexed account,uint256 indexed marketId,bool isLong,uint256 margin,uint256 sizeUsd,uint256 entryPrice)',
        'event PositionIncreased(address indexed account,uint256 indexed marketId,uint256 addedSizeUsd,uint256 addedMargin,uint256 fillPrice,uint256 entryPrice)',
        'event PositionReduced(address indexed account,uint256 indexed marketId,uint256 reducedSizeUsd,uint256 releasedMargin,uint256 remainingSizeUsd,uint256 remainingMargin,uint256 exitPrice,int256 realizedPnl)',
        'event PositionClosed(address indexed account,uint256 indexed marketId,uint256 exitPrice,int256 pnl)',
        'event PositionMarginAdjusted(address indexed account,uint256 indexed marketId,uint256 margin)',
        'event FundingCheckpointRecorded(address indexed account,uint256 indexed marketId,int256 recognizedDelta,int256 fundedPayment,uint256 unpaid,int256 recognizedNetUnits,int256 remainderRay)',
        'event TradingFeeCharged(address indexed account,uint256 indexed marketId,uint256 notionalUsd,uint256 fee,uint256 insuranceAmount)',
    ]);
}
export function isSponsoredFutures(profile,calls) {
    return calls.length===1&&same(profile.futures?.engine,calls[0].to);
}
export function decodeFuturesOrder(ethers,profile,calls,account) {
    if(!isSponsoredFutures(profile,calls)||BigInt(calls[0].value)!==0n)throw Error('FuturesEngineMismatch');
    const [request,signature,proof]=futuresAbi(ethers).decodeFunctionData('executeAuthorizedPositionActionWithProof',calls[0].data);
    if(!same(request.user,account)||request.marketId!==BigInt(profile.futures.market)||
        request.action>5n||request.sizeUsd===0n||request.priceLimit===0n||signature==='0x'||proof==='0x')
        throw Error('FuturesOrderMismatch');
    return request;
}
export async function verifyFuturesReceipt(rpc,ethers,profile,calls,account,receipt,success) {
    const request=decodeFuturesOrder(ethers,profile,calls,account),abi=futuresAbi(ethers);
    const at={blockHash:receipt.blockHash,requireCanonical:true};
    const code=await rpc('eth_getCode',[profile.futures.engine,at]);
    if(code==='0x'||!same(ethers.keccak256(code),profile.futures.engineRuntimeHash))throw Error('FuturesRuntimeMismatch');
    const decoded=[];
    for(const log of receipt.logs){
        if(!same(log.address,profile.futures.engine))continue;
        const row=abi.parseLog(log);
        if(!row)continue;
        if(log.removed||!same(log.blockHash,receipt.blockHash)||!same(log.transactionHash,receipt.transactionHash)||
            BigInt(log.transactionIndex)!==BigInt(receipt.transactionIndex)||!same(row.args.account,account)||
            row.args.marketId!==request.marketId)throw Error('FuturesLogMismatch');
        decoded.push(row);
    }
    if(!success){
        if(decoded.length)throw Error('UnexpectedFuturesExecution');
        return;
    }
    const select=name=>decoded.filter(x=>x.name===name).map(x=>x.args);
    const action=Number(request.action);
    const names=['PositionOpened','PositionReduced','PositionReduced','PositionMarginAdjusted','PositionMarginAdjusted','PositionIncreased'];
    const [row]=select(names[action]);
    if(select(names[action]).length!==1||
        (action===0&&(row.sizeUsd!==request.sizeUsd||row.margin!==request.margin||row.isLong!==request.isLong))||
        (action===5&&(row.addedSizeUsd!==request.sizeUsd||row.addedMargin!==request.margin))||
        ((action===1||action===2)&&row.reducedSizeUsd!==request.sizeUsd)||
        (action===2&&(row.remainingSizeUsd!==0n||select('PositionClosed').length!==1)))
        throw Error('FuturesExecutionEventMismatch');
    if(action===2){
        const [closed]=select('PositionClosed');
        if(closed.pnl!==row.realizedPnl||closed.exitPrice!==row.exitPrice)throw Error('FuturesPnlMismatch');
    }
    const fees=select('TradingFeeCharged'),funding=select('FundingCheckpointRecorded');
    if(fees.length>1||funding.length>1||fees.some(fee=>fee.insuranceAmount>fee.fee||fee.notionalUsd!==request.sizeUsd))
        throw Error('FuturesFeeOrFundingMismatch');
    return {action,realizedPnl:row.realizedPnl,fee:fees[0]?.fee,funding:funding[0]?.fundedPayment};
}
