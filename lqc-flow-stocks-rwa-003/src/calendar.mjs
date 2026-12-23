import {digest,requireThat,milliseconds,copy} from '../../lqc-flow-stocks-rwa-002/src/model.mjs';
export const TIME_ZONE='America/New_York';
const formatter=new Intl.DateTimeFormat('en-CA',{timeZone:TIME_ZONE,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
function parts(timestamp){
    requireThat(milliseconds(timestamp),'INVALID_MARKET_TIME');
    const p=Object.fromEntries(formatter.formatToParts(new Date(timestamp)).filter(x=>x.type!=='literal').map(x=>[x.type,Number(x.value)]));
    return p;
}
const pad=n=>String(n).padStart(2,'0');
export function localMarketTime(timestamp){
    const p=parts(timestamp);return {date:`${p.year}-${pad(p.month)}-${pad(p.day)}`,hour:p.hour,minute:p.minute,second:p.second};
}
// A local clock label may identify zero UTC instants at the spring change or two at the autumn change.
export function toMarketUtc(date,time){
    requireThat(/^\d{4}-\d{2}-\d{2}$/.test(date)&&/^\d{2}:\d{2}$/.test(time),'INVALID_LOCAL_SESSION');
    const [year,month,day]=date.split('-').map(Number),[hour,minute]=time.split(':').map(Number);
    const nominal=Date.UTC(year,month-1,day,hour,minute);
    requireThat(hour<24&&minute<60&&new Date(nominal).toISOString().slice(0,16)===date+'T'+time,'INVALID_LOCAL_SESSION');
    const offsets=new Set();
    for(const delta of [-86400000,0,86400000]){
        const candidate=nominal+delta,p=parts(candidate);
        offsets.add(Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second)-candidate);
    }
    const matches=[...offsets].map(offset=>nominal-offset).filter(t=>{const p=localMarketTime(t);return p.date===date&&p.hour===hour&&p.minute===minute&&p.second===0;});
    requireThat(matches.length===1,'AMBIGUOUS_OR_NONEXISTENT_MARKET_TIME');return matches[0];
}
export function createMarketCalendar(manifest){
    const cfg=copy(manifest);requireThat(cfg.scope==='RWA003_OFFLINE_CALENDAR'&&cfg.timeZone===TIME_ZONE&&
        typeof cfg.version==='string'&&cfg.firstDate<=cfg.lastDate&&Array.isArray(cfg.holidays)&&cfg.earlyClose,'INVALID_CALENDAR');
    const calendarDigest=digest(cfg);
    function inspect(now){
        const local=localMarketTime(now),date=local.date;
        requireThat(date>=cfg.firstDate&&date<=cfg.lastDate,'CALENDAR_COVERAGE_HOLD');
        const weekday=new Date(date+'T00:00:00Z').getUTCDay();
        if(weekday===0||weekday===6||cfg.holidays.includes(date))return {date,session:'CLOSED',reason:weekday===0||weekday===6?'WEEKEND':'HOLIDAY',calendarDigest,version:cfg.version,validUntil:toMarketUtc(date,'23:59')};
        const early=Object.hasOwn(cfg.earlyClose,date)?cfg.earlyClose[date]:null;
        const intervals=[['PRE_MARKET',cfg.preOpen,cfg.regularOpen],['REGULAR',cfg.regularOpen,early?.regularClose??cfg.regularClose],['POST_MARKET',early?.regularClose??cfg.regularClose,early?.postClose??cfg.postClose]]
            .map(([session,start,end])=>({session,start:toMarketUtc(date,start),end:toMarketUtc(date,end)}));
        requireThat(intervals.every(row=>row.start<row.end),'INVALID_SESSION_INTERVAL');
        const found=intervals.find(row=>now>=row.start&&now<row.end);
        return {date,session:found?.session??'CLOSED',reason:found?'SESSION':'OUTSIDE_SESSION',earlyClose:Boolean(early),calendarDigest,version:cfg.version,
            opensAt:found?.start??null,closesAt:found?.end??null,validUntil:found?.end??intervals.find(row=>row.start>now)?.start??toMarketUtc(date,'23:59')};
    }
    return Object.freeze({inspect,manifest:()=>copy(cfg)});
}
