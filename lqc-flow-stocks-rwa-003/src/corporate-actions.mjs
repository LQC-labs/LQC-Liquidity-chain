import {atoms,scale,ceilDiv,copy,digest,requireThat,milliseconds,bps,mockId} from '../../lqc-flow-stocks-rwa-002/src/model.mjs';
const scope='RWA003_MOCK_CORPORATE_ACTION';
const kinds=['DIVIDEND','SPLIT','REVERSE_SPLIT','MERGER','DELISTING','SUPPORT_END','REDEMPTION'];
const identity=x=>JSON.stringify([x.providerId,x.assetId,x.corporateActionId]);
function gcd(a,b){while(b){const next=a%b;a=b;b=next;}return a;}
function fraction(n,d){requireThat(n>=0n&&d>0n,'INVALID_RATIONAL');const g=gcd(n,d);return {numerator:(n/g).toString(),denominator:(d/g).toString()};}
function sameFraction(a,b){return BigInt(a.numerator)*BigInt(b.denominator)===BigInt(b.numerator)*BigInt(a.denominator);}
function ratio(notice){return {n:atoms(notice.ratioNumerator,true),d:atoms(notice.ratioDenominator,true)};}

export function createCorporateActions({clock,authority,registry,openingPositions}){
    const positions=copy(openingPositions),claims=[],events=new Map(),revisions=new Map(),holds=new Set();
    const approvedNotices=new Map(),approvedConfirmations=new Map();
    function snapshot(assetId){return copy(positions.filter(row=>row.assetId===assetId).sort((a,b)=>a.rightId.localeCompare(b.rightId)));}
    for(const row of positions){const asset=registry.asset(row.assetId);requireThat(mockId(row.owner)&&mockId(row.rightId)&&row.decimals===asset.decimals&&
        row.status==='MOCK_HELD'&&atoms(row.quantityAtoms,true)>0n&&atoms(row.costBasisAtoms)>=0n&&atoms(row.price.numerator,true)>0n&&atoms(row.price.denominator,true)>0n,'INVALID_CORPORATE_FIXTURE');}
    requireThat(new Set(positions.map(row=>row.rightId)).size===positions.length,'DUPLICATE_CORPORATE_RIGHT');
    const revision=id=>revisions.get(id)??0;
    function block(id){holds.add(id);revisions.set(id,revision(id)+1);}
    function validateNotice(notice){
        const asset=registry.asset(notice.assetId);
        requireThat(notice.scope===scope&&notice.providerId===asset.providerId&&notice.legalInstrumentId===asset.legalInstrumentId&&
            notice.contractTermsDigest===asset.finalTermsDigest&&mockId(notice.corporateActionId)&&mockId(notice.sourceId)&&
            kinds.includes(notice.kind)&&Number.isSafeInteger(notice.dataVersion)&&notice.dataVersion>0&&
            milliseconds(notice.recordAt)&&milliseconds(notice.effectiveAt)&&notice.effectiveAt>=notice.recordAt&&
            milliseconds(notice.announcedAt)&&notice.announcedAt<=clock.now()&&notice.announcedAt<=notice.effectiveAt&&
            ['CONFIRMED_RIGHT','NO_RIGHT','UNKNOWN_RIGHT'].includes(notice.contractRight),'INVALID_CORPORATE_NOTICE');
        if(['DIVIDEND','REDEMPTION'].includes(notice.kind)){
            requireThat(milliseconds(notice.payableAt)&&notice.payableAt>=notice.effectiveAt,'INVALID_PAYABLE_DATE');
            if(notice.contractRight==='CONFIRMED_RIGHT'){
                registry.payment(notice.paymentId);atoms(notice.cashPerUnitAtoms,true);
                requireThat(bps(notice.withholdingBps),'INVALID_WITHHOLDING');
            }
        }
        if(['SPLIT','REVERSE_SPLIT','MERGER'].includes(notice.kind)){
            const {n,d}=ratio(notice);requireThat(notice.kind==='MERGER'||(notice.kind==='SPLIT'?n>d:n<d),'INVALID_SPLIT_DIRECTION');
            if(notice.kind==='MERGER'){const successor=registry.asset(notice.successorAssetId);requireThat(successor.id!==asset.id,'INVALID_SUCCESSOR');}
        }
        return asset;
    }
    function observe(session,notice){
        authority.authorize(session,'REVIEWER');validateNotice(notice);
        const id=identity(notice),hash=digest(notice),old=events.get(id);
        requireThat(approvedNotices.get(id+':'+notice.dataVersion)===hash,'UNAUTHENTICATED_CORPORATE_EVENT');
        if(old&&old.notice.dataVersion===notice.dataVersion){
            if(old.noticeDigest!==hash){block(notice.assetId);throw Error('CORPORATE_VERSION_CONFLICT');}
            return copy(old);
        }
        if(old){requireThat(notice.dataVersion===old.notice.dataVersion+1,'CORPORATE_VERSION_GAP_OR_REPLAY');
            if(old.status!=='PENDING'){block(notice.assetId);throw Error('APPLIED_CORPORATE_AMENDMENT_REVIEW');}}
        const row={notice:copy(notice),noticeDigest:hash,status:'PENDING',priorVersions:old?[...old.priorVersions,old.noticeDigest]:[],result:null};
        events.set(id,row);block(notice.assetId);return copy(row);
    }
    function creditClaim(row,notice,position,extra){
        return {id:'mock:claim:'+digest([row.noticeDigest,position.rightId,extra.kind]),owner:position.owner,assetId:position.assetId,
            rightId:position.rightId,corporateActionId:notice.corporateActionId,providerId:notice.providerId,recordAt:notice.recordAt,effectiveAt:notice.effectiveAt,
            ...extra,available:false,actualPayment:false};
    }
    function apply(session,noticeRef,proof){
        authority.authorize(session,'ASSET_APPROVER');const row=events.get(identity(noticeRef));requireThat(row,'UNKNOWN_CORPORATE_EVENT');
        const notice=row.notice,proofDigest=digest(proof);
        requireThat(noticeRef.dataVersion===notice.dataVersion&&approvedConfirmations.get(identity(notice)+':'+notice.dataVersion)===proofDigest&&
            proof.scope==='RWA003_MOCK_CORPORATE_CONFIRMATION'&&proof.noticeDigest===row.noticeDigest&&proof.contractTermsDigest===notice.contractTermsDigest&&
            proof.confirmedAt<=clock.now()&&milliseconds(proof.confirmedAt)&&proof.confirmedAt>=notice.effectiveAt,'CORPORATE_CONFIRMATION_HOLD');
        if(row.status!=='PENDING'){requireThat(row.confirmationDigest===proofDigest,'CORPORATE_ALREADY_APPLIED_CONFLICT');return copy(row);}
        const current=snapshot(notice.assetId);
        requireThat(proof.snapshotDigest===digest(current)&&proof.recordAt===notice.recordAt&&proof.contractRight===notice.contractRight&&
            notice.contractRight!=='UNKNOWN_RIGHT','CORPORATE_RIGHTS_OR_SNAPSHOT_HOLD');
        const changes=[],newClaims=[],audit=[];
        if(notice.contractRight==='NO_RIGHT'&&notice.kind==='DIVIDEND'){
            audit.push({kind:'NO_CONTRACTUAL_DIVIDEND_RIGHT'});
        }else{
            requireThat(notice.contractRight==='CONFIRMED_RIGHT'||['DELISTING','SUPPORT_END'].includes(notice.kind),'CORPORATE_RIGHT_NOT_CONFIRMED');
            for(const position of current){
                const qty=atoms(position.quantityAtoms),unit=scale(position.decimals);
                if(notice.kind==='DIVIDEND'||notice.kind==='REDEMPTION'){
                    if(notice.kind==='REDEMPTION')requireThat(['MOCK_HELD','CORPORATE_REVIEW_HOLD','RIGHTS_PRESERVATION_HOLD'].includes(position.status),'ALREADY_LOCKED_ENTITLEMENT');
                    const numerator=qty*atoms(notice.cashPerUnitAtoms,true),gross=numerator/unit,withheld=ceilDiv(gross*BigInt(notice.withholdingBps),10000n);
                    requireThat(withheld<=gross,'INVALID_DISTRIBUTION_AMOUNT');atoms(gross.toString());
                    newClaims.push(creditClaim(row,notice,position,{kind:notice.kind==='DIVIDEND'?'CONFIRMED_DIVIDEND_CLAIM':'REDEMPTION_CLAIM_HOLD',paymentId:notice.paymentId,
                        grossAtoms:gross.toString(),withheldAtoms:withheld.toString(),netAtoms:(gross-withheld).toString(),roundingRemainder:fraction(numerator%unit,unit),payableAt:notice.payableAt}));
                    if(notice.kind==='REDEMPTION')changes.push({...position,status:'LOCKED_PENDING_REDEMPTION'});
                }else if(notice.kind==='SPLIT'||notice.kind==='REVERSE_SPLIT'){
                    requireThat(['MOCK_HELD','CORPORATE_REVIEW_HOLD'].includes(position.status),'LOCKED_CORPORATE_POSITION');
                    const {n,d}=ratio(notice),exact=qty*n,whole=exact/d,rem=exact%d;
                    requireThat(rem===0n||notice.fractionalPolicy==='PRESERVE_FRACTION_CLAIM','FRACTIONAL_ENTITLEMENT_POLICY_REQUIRED');
                    const oldPrice=atoms(position.price.numerator,true),oldDen=atoms(position.price.denominator,true),basis=atoms(position.costBasisAtoms);
                    const adjusted=fraction(oldPrice*d,oldDen*n);atoms(whole.toString());atoms(adjusted.numerator,true);atoms(adjusted.denominator,true);
                    const wholeBasis=exact===0n?0n:basis*whole*d/exact,residualBasis=basis-wholeBasis;
                    const oldValue=fraction(qty*oldPrice,unit*oldDen),newValue=fraction((whole*d+rem)*BigInt(adjusted.numerator),d*unit*BigInt(adjusted.denominator));
                    requireThat(sameFraction(oldValue,newValue)&&wholeBasis+residualBasis===basis,'SPLIT_CONTINUITY_FAILED');
                    changes.push({...position,quantityAtoms:whole.toString(),price:adjusted,costBasisAtoms:wholeBasis.toString(),status:'CORPORATE_REVIEW_HOLD'});
                    if(rem)newClaims.push(creditClaim(row,notice,position,{kind:'FRACTIONAL_SHARE_CLAIM_HOLD',quantityAtoms:fraction(rem,d),allocatedBasisAtoms:residualBasis.toString(),price:adjusted}));
                    audit.push({kind:'SPLIT_CONTINUITY',rightId:position.rightId,oldQuantityAtoms:qty.toString(),wholeQuantityAtoms:whole.toString(),fractionalQuantityAtoms:fraction(rem,d),oldPrice:position.price,newPrice:adjusted,oldValue,newValue,oldBasisAtoms:basis.toString(),wholeBasisAtoms:wholeBasis.toString(),fractionBasisAtoms:residualBasis.toString()});
                }else if(notice.kind==='MERGER'){
                    requireThat(['MOCK_HELD','CORPORATE_REVIEW_HOLD'].includes(position.status),'LOCKED_CORPORATE_POSITION');
                    const {n,d}=ratio(notice),successor=registry.asset(notice.successorAssetId);
                    const successorUnits=fraction(qty*n*scale(successor.decimals),d*unit);
                    newClaims.push(creditClaim(row,notice,position,{kind:'SUCCESSOR_CLAIM_HOLD',successorAssetId:successor.id,quantityAtoms:successorUnits,legacyBasisAtoms:position.costBasisAtoms}));
                    changes.push({...position,status:'LOCKED_PENDING_SUCCESSOR'});
                }else{
                    changes.push({...position,status:position.status.startsWith('LOCKED_')?position.status:'RIGHTS_PRESERVATION_HOLD'});
                    audit.push({kind:'LEGACY_RIGHT_PRESERVED',rightId:position.rightId,quantityAtoms:position.quantityAtoms,costBasisAtoms:position.costBasisAtoms});
                }
            }
        }
        // Commit only after every affected position and claim has been validated. No payment or token movement occurs.
        requireThat(new Set(newClaims.map(x=>x.id)).size===newClaims.length&&newClaims.every(x=>!claims.some(old=>old.id===x.id)),'DUPLICATE_CORPORATE_CLAIM');
        for(const updated of changes){const index=positions.findIndex(x=>x.rightId===updated.rightId);positions[index]=updated;}
        claims.push(...newClaims);row.status=notice.contractRight==='NO_RIGHT'&&notice.kind==='DIVIDEND'?'NO_ENTITLEMENT':'CONFIRMED_MOCK_REVIEW_HOLD';
        row.confirmationDigest=proofDigest;row.result={audit,claims:copy(newClaims),updatedPositions:copy(changes),financialPayment:false,tradeHold:true};block(notice.assetId);return copy(row);
    }
    function view(session){const actor=authority.authorize(session,'USER');return {scope,positions:copy(positions.filter(row=>row.owner===actor.id)),
        claims:copy(claims.filter(row=>row.owner===actor.id)),pendingEvents:[...events.values()].filter(row=>row.status==='PENDING').map(row=>({assetId:row.notice.assetId,corporateActionId:row.notice.corporateActionId,kind:row.notice.kind,status:row.status,available:false})),operationalSpendable:false};}
    return Object.freeze({observe,apply,view,revision,isHeld:id=>holds.has(id),events:id=>copy([...events.values()].filter(row=>row.notice.assetId===id)),
        fixture:Object.freeze({authorizeNotice:notice=>{approvedNotices.set(identity(notice)+':'+notice.dataVersion,digest(notice));},
            authorizeConfirmation:(notice,proof)=>{approvedConfirmations.set(identity(notice)+':'+notice.dataVersion,digest(proof));},snapshot})});
}
