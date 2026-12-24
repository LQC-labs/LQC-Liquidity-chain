import {createHash} from 'node:crypto';
import {closeSync,constants,fchmodSync,fstatSync,openSync,readFileSync,readSync,writeFileSync} from 'node:fs';
import {networkInterfaces} from 'node:os';
import {isAbsolute,join,normalize,relative,sep} from 'node:path';
import {descriptorSha256,openCustodyFile,openCustodyRoot} from '../lqc-flow-production-readiness-054-i/fixture-paths.mjs';

const nodePin='72e21d4997cdf1d1b4046a02d2d8556a5efae6d1d734d077674bc6b1e83a117e';
const shaPattern=/^[a-f0-9]{64}$/;
const safeComponent=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/;
const sha=value=>createHash('sha256').update(value).digest('hex');
const utf8=new TextDecoder('utf-8',{fatal:true});

export function requireCheck(condition,code){
    if(!condition)throw Error(code);
}

export function jsonBytes(data){
    return JSON.parse(utf8.decode(data));
}

export function onlyKeys(value,keys){
    return value!==null&&typeof value==='object'&&!Array.isArray(value)
        &&Object.keys(value).length===keys.length&&keys.every(k=>Object.hasOwn(value,k));
}

function within(root,path){
    const name=relative(root,path);
    return name===''||(!name.startsWith('..'+sep)&&name!=='..'&&!isAbsolute(name));
}

function identityEqual(a,b){
    return a.dev===b.dev&&a.ino===b.ino;
}

function readPinned(root,name,expected,limit){
    requireCheck(typeof name==='string'&&name.split('/').every(x=>safeComponent.test(x))
        &&typeof expected==='string'&&shaPattern.test(expected),'APPROVED_PATH_OR_PIN_REQUIRED');
    const fd=openCustodyFile(root,join(root.root,name));
    try{
        const metadata=fstatSync(fd);
        requireCheck(metadata.nlink===1&&metadata.size>0&&metadata.size<=limit,'UNSAFE_INPUT_LINK_OR_SIZE');
        const bytes=Buffer.alloc(metadata.size);
        let offset=0;
        while(offset<bytes.length){
            const got=readSync(fd,bytes,offset,bytes.length-offset,offset);
            requireCheck(got>0,'INPUT_TRUNCATED');
            offset+=got;
        }
        requireCheck(readSync(fd,Buffer.alloc(1),0,1,offset)===0,'INPUT_SIZE_CHANGED');
        requireCheck(sha(bytes)===expected,'INPUT_HASH_MISMATCH');
        return bytes;
    }finally{closeSync(fd);}
}

function verifyIsolation(env){
    requireCheck(env.LQC_EXECUTION_APPROVED_ISOLATION==='1','APPROVED_ISOLATION_REQUIRED');
    const interfaces=networkInterfaces();
    requireCheck(Object.keys(interfaces).length===1&&interfaces.lo?.length&&interfaces.lo.every(i=>i.internal)
        &&interfaces.lo.some(i=>i.address==='127.0.0.1'),'ISOLATED_LOOPBACK_REQUIRED');
    requireCheck(readFileSync('/proc/net/route','utf8').trim().split('\n').length===1,'EXTERNAL_ROUTE_PRESENT');
    const fd=openSync('/proc/self/exe',constants.O_RDONLY);
    try{requireCheck(descriptorSha256(fd)===nodePin,'RUNNING_NODE_PIN_MISMATCH');}
    finally{closeSync(fd);}
}

export async function withApprovedInputs({id,mode,reportName},action,env=process.env){
    verifyIsolation(env);
    const input=env.LQC_EXECUTION_INPUT_ROOT,output=env.LQC_EXECUTION_OUTPUT_ROOT;
    requireCheck([input,output].every(p=>typeof p==='string'&&isAbsolute(p)&&normalize(p)===p)
        &&!within(input,output)&&!within(output,input),'DISJOINT_PRIVATE_ROOTS_REQUIRED');
    requireCheck(/^[A-Z][A-Z0-9-]*\.json$/.test(reportName),'INVALID_REPORT_NAME');
    const inbound=openCustodyRoot(input);
    let outbound;
    try{
        outbound=openCustodyRoot(output);
        const a=fstatSync(inbound.fd),b=fstatSync(outbound.fd);
        requireCheck(!identityEqual(a,b)&&(b.mode&0o7777)===0o700,'PRIVATE_OUTPUT_ROOT_REQUIRED');
        const approval=readPinned(inbound,'APPROVAL.json',env.LQC_EXECUTION_APPROVAL_SHA256,64*1024);
        const manifest=jsonBytes(approval);
        requireCheck(onlyKeys(manifest,['schema','id','mode','entry','files'])
            &&manifest.schema===1&&manifest.id===id&&manifest.mode===mode
            &&Array.isArray(manifest.files)&&manifest.files.length>0&&manifest.files.length<=32,
            'APPROVAL_SCOPE_MISMATCH');
        const prefix='synthetic/'+id+'/';
        const entries=new Map();
        for(const row of manifest.files){
            requireCheck(onlyKeys(row,['path','role','sha256'])&&typeof row.path==='string'
                &&row.path.startsWith(prefix)&&!entries.has(row.path)
                &&['module','fixture','recovery'].includes(row.role),'UNAPPROVED_OR_DUPLICATE_FILE');
            entries.set(row.path,{role:row.role,bytes:readPinned(inbound,row.path,row.sha256,128*1024)});
        }
        requireCheck(typeof manifest.entry==='string'&&entries.has(manifest.entry),'APPROVED_ENTRY_REQUIRED');
        // No JS module or recovery handler is started until every admitted byte is pinned.
        const report=await action({entry:manifest.entry,entries});
        const target=join('/proc/self/fd',String(outbound.fd),reportName);
        const fd=openSync(target,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
        try{
            writeFileSync(fd,JSON.stringify(report,null,2)+'\n');
            fchmodSync(fd,0o600);
        }finally{closeSync(fd);}
        return report;
    }finally{
        outbound?.close();
        inbound.close();
    }
}
