import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {networkInterfaces} from 'node:os';
import {setTimeout as wait} from 'node:timers/promises';
import {
    closeSync, constants, fchmodSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, readFileSync,
    openSync, readSync, rmSync, writeFileSync
} from 'node:fs';
import {basename, dirname, join, relative, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openCustodyFile,openCustodyRoot} from '../lqc-flow-production-readiness-054-i/fixture-paths.mjs';

const fdPath=fd=>'/proc/self/fd/'+fd;
const namePattern=/^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const digestPattern=/^[a-f0-9]{64}$/;
const identity=(a,b)=>a?.dev===b.dev&&a?.ino===b.ino;
const sha256=value=>createHash('sha256').update(value).digest('hex');
const maxInput=256*1024*1024;
function check(ok,code){if(!ok)throw Error(code);}
function leaf(name){
    check(typeof name==='string'&&namePattern.test(name),'INVALID_LEAF_NAME');
    return name;
}
function inside(parent,path){
    const name=relative(parent,path);
    return name===''||(!name.startsWith('..'+sep)&&name!=='..'&&!name.startsWith(sep));
}

export function openSingleFile(custody,path){
    const fd=openCustodyFile(custody,path);
    try{
        const info=fstatSync(fd);
        check(info.nlink===1,'HARDLINK_INPUT_REJECTED');
        return fd;
    }catch(error){closeSync(fd);throw error;}
}
export function readCustody(custody,path,expected,limit=maxInput){
    const fd=openSingleFile(custody,path);
    try{
        const info=fstatSync(fd);
        check(info.size<=limit,'INPUT_TOO_LARGE');
        const bytes=Buffer.alloc(info.size);
        let length=0;
        while(length<bytes.length){
            const got=readSync(fd,bytes,length,bytes.length-length,length);
            check(got>0,'INPUT_TRUNCATED');
            length+=got;
        }
        check(readSync(fd,Buffer.alloc(1),0,1,length)===0,'INPUT_SIZE_CHANGED');
        if(expected!==undefined)check(digestPattern.test(expected)&&sha256(bytes)===expected,'INPUT_HASH_MISMATCH');
        return bytes;
    }finally{closeSync(fd);}
}

export function privateWorkspace(parentPath,prefix){
    check(/^[a-z][a-z0-9-]*-$/.test(prefix),'INVALID_WORKSPACE_PREFIX');
    const parent=openCustodyRoot(parentPath);
    let anchor,workspace,info;
    try{
        check((fstatSync(parent.fd).mode&0o7777)===0o700,'PRIVATE_PARENT_REQUIRED');
        anchor=mkdtempSync(join(fdPath(parent.fd),prefix));
        info=lstatSync(anchor);
        const visible=join(parentPath,basename(anchor));
        workspace=openCustodyRoot(visible);
        check(identity(info,fstatSync(workspace.fd))&&(info.mode&0o7777)===0o700,'WORKSPACE_PATH_CHANGED');
        let closed=false;
        function location(){
            check(!closed&&identity(lstatSync(visible,{throwIfNoEntry:false}),info),'WORKSPACE_PATH_CHANGED');
            return visible;
        }
        return {
            location,
            read(name,limit){return readCustody(workspace,join(visible,leaf(name)),undefined,limit);},
            write(name,data,mode=0o600){this.writeRelative(leaf(name),data,mode);},
            writeRelative(key,data,mode=0o600){
                check(!closed&&(mode===0o600||mode===0o700),'INVALID_OUTPUT_MODE');
                const parts=key.split('/').map(leaf);
                const name=parts.pop();
                const roots=[];
                let parentFd=workspace.fd;
                try{
                    for(const part of parts){
                        const target=join(fdPath(parentFd),part);
                        try{mkdirSync(target,{mode:0o700});}catch(error){if(error.code!=='EEXIST')throw error;}
                        const child=openSync(target,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
                        roots.push(child);
                        const childInfo=fstatSync(child);
                        check(childInfo.uid===process.geteuid()&&(childInfo.mode&0o7777)===0o700,'UNSAFE_PRIVATE_CHILD');
                        parentFd=child;
                    }
                    const fd=openSync(join(fdPath(parentFd),name),
                        constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,mode);
                    try{writeFileSync(fd,data);fchmodSync(fd,mode);}finally{closeSync(fd);}
                }finally{for(const fd of roots.reverse())closeSync(fd);}
            },
            close({retain=false}={}){
                if(closed)return;
                closed=true;
                try{
                    // If a trusted caller moves the workspace, leave the
                    // substitute untouched and report the custody break.
                    check(identity(lstatSync(visible,{throwIfNoEntry:false}),info)
                        &&identity(lstatSync(anchor,{throwIfNoEntry:false}),info),'WORKSPACE_PATH_CHANGED');
                    if(!retain)rmSync(anchor,{recursive:true,force:false});
                }finally{workspace.close();parent.close();}
            }
        };
    }catch(error){
        try{
            if(workspace)workspace.close();
            if(anchor&&info&&identity(lstatSync(anchor,{throwIfNoEntry:false}),info))rmSync(anchor,{recursive:true,force:false});
        }finally{parent.close();}
        throw error;
    }
}

const browserPins=Object.freeze({
    "chromium": "3b8ba7e7ed7d10820b3c721047ed31c285b7d62f239bd074665bf501903464e6",
    "libexpat.so.1": "8e929ce88c6d4d781f576fe2fc26ae8e07701a7c204413d9d1cc300bb8f4b296",
    "libfreebl3.so": "e550940b57a24d3534e44f7212c7ca3ae4da9cdba989138a3e949904e6276dd7",
    "libfreeblpriv3.so": "2240d651d0fb90c160e153c4245ad9ead8a74e3cc048a9adf75a904f223210d6",
    "libnspr4.so": "8780aac34045e320b2f12df4af2c00b77677b91c8d505ba029ad9d3737a053d9",
    "libnss3.so": "462729755bf2961bf76c76470a6160348999ed385663f3a81f2d5d900aba9c83",
    "libnssutil3.so": "b257a2156511cc82341bdce30b7012719e2b7a8385f6c7488d34dc28505cf758",
    "libplc4.so": "302e8236a33dc5d3703aa07a1219f401e71796a2d781ccf117b49527895a443a",
    "libplds4.so": "b3cd5035b1ec34fc3df45ed39313b0864863b04052663911d9db9e91de7dcfe8",
    "libsoftokn3.so": "a16a3845d48e79b3835b2e7512370638d540f52d272c0415e53c5d90f49ace98"
});
const nodePin="72e21d4997cdf1d1b4046a02d2d8556a5efae6d1d734d077674bc6b1e83a117e";
const ethersPin="b016b0c3898c78fd8156466eb1ff1f42c9df951c2f0d64c9bdf799fe745b0a6c";
const etherFile='ethers.mjs';

function exactManifest(root,name,pin,files){
    const raw=readCustody(root,join(root.root,name),pin,64*1024);
    check(typeof pin==='string'&&digestPattern.test(pin),'APPROVED_PIN_REQUIRED');
    const parsed=JSON.parse(raw.toString('utf8'));
    check(parsed&&parsed.schema===1&&parsed.files&&Object.keys(parsed.files).length===Object.keys(files).length
        &&Object.entries(files).every(([key,value])=>Object.hasOwn(parsed.files,key)&&parsed.files[key]===value),
        'PINNED_FILE_SET_REQUIRED');
}

function checkLoopback(){
    const addresses=networkInterfaces();
    check(Object.keys(addresses).length===1&&addresses.lo?.length
        &&addresses.lo.every(value=>value.internal)
        &&addresses.lo.some(value=>value.address==='127.0.0.1'),'ISOLATED_LOOPBACK_REQUIRED');
    check(readFileSync('/proc/net/route','utf8').trim().split('\n').length===1,'ROUTE_TABLE_NOT_ISOLATED');
}

function signalGroup(pid,signal){
    if(!pid)return;
    try{process.kill(-pid,signal);}catch(error){if(error.code!=='ESRCH')throw error;}
}

function liveProcessGroup(pid){
    if(!pid)return false;
    try{process.kill(-pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw error;}
}

export async function openWalletBrowser(origin,env=process.env){
    loopbackOrigin(origin);
    check(env.LQC_HOLD_APPROVED_ISOLATION==='1','APPROVED_ISOLATION_REQUIRED');
    checkLoopback();
    check(sha256(readRunningNode())===nodePin,'RUNNING_NODE_PIN_MISMATCH');
    const dirs=[env.LQC_HOLD_INPUT_ROOT,env.LQC_HOLD_CHROMIUM_ROOT,
        env.LQC_HOLD_WORK_ROOT,env.LQC_HOLD_OUTPUT_ROOT];
    check(dirs.every(x=>typeof x==='string'&&x.startsWith('/')),'APPROVED_CONFIGURATION_REQUIRED');
    for(const [i,path] of dirs.entries()){
        for(const prior of dirs.slice(0,i)){
            check(!inside(path,prior)&&!inside(prior,path),'INPUT_WORK_AND_OUTPUT_MUST_BE_SEPARATE');
        }
    }
    const [inputRoot,browserRoot,workRoot,outputRoot]=dirs,inputs=openCustodyRoot(inputRoot);
    let browser,work,output,child,exited;
    async function close({retain=false}={}){
        try{
            if(child?.pid){
                if(child.exitCode===null&&child.signalCode===null)signalGroup(child.pid,'SIGTERM');
                const clean=await Promise.race([exited,wait(1500).then(()=>false)]);
                if(!clean||liveProcessGroup(child.pid))signalGroup(child.pid,'SIGKILL');
                check(await Promise.race([exited,wait(1500).then(()=>false)]),'CHROMIUM_EXIT_TIMEOUT');
                for(let i=0;i<30&&liveProcessGroup(child.pid);i++)await wait(50);
                check(!liveProcessGroup(child.pid),'CHROMIUM_PROCESS_GROUP_REMAINS');
            }
        }finally{
            try{work?.close();}
            finally{try{output?.close({retain});}finally{browser?.close();inputs.close();}}
        }
    }
    try{
        browser=openCustodyRoot(browserRoot);
        exactManifest(browser,'CHROMIUM-PINS.json',env.LQC_HOLD_CHROMIUM_PINS_SHA256,browserPins);
        exactManifest(inputs,'ENTRY-PINS.json',env.LQC_HOLD_ENTRY_PINS_SHA256,{[etherFile]:ethersPin});
        work=privateWorkspace(workRoot,'chromium-');
        output=privateWorkspace(outputRoot,'evidence-');
        for(const [name,pin] of Object.entries(browserPins)){
            work.write(name,readCustody(browser,join(browserRoot,name),pin),name==='chromium'?0o700:0o600);
        }
        work.write(etherFile,readCustody(inputs,join(inputRoot,etherFile),ethersPin));
        const dir=work.location(),profile=join(dir,'profile');
        mkdirSync(profile,{mode:0o700});
        const {ethers}=await import(pathToFileURL(join(dir,etherFile)).href);
        child=spawn(join(dir,'chromium'),['--headless','--remote-debugging-port=0',
            '--remote-debugging-address=127.0.0.1','--disable-background-networking','--disable-component-update',
            '--disable-sync','--disable-extensions','--no-first-run','--disable-gpu','--no-proxy-server',
            '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1','--user-data-dir='+profile,'about:blank'],
            {detached:true,stdio:['ignore','ignore','pipe'],
                env:{HOME:profile,XDG_CONFIG_HOME:profile,XDG_CACHE_HOME:profile,TMPDIR:profile,LD_LIBRARY_PATH:dir,LC_ALL:'C'}});
        let diagnostic='';
        child.stderr.on('data',data=>{diagnostic=(diagnostic+data.toString()).slice(-3000);});
        exited=new Promise(resolve=>{
            child.once('exit',()=>resolve(true));child.once('error',()=>resolve(true));
        });
        let originPort;
        const profileRoot=openCustodyRoot(profile);
        try{
            for(let i=0;i<150;i++){
                try{
                    const body=readCustody(profileRoot,join(profile,'DevToolsActivePort'),undefined,4096);
                    const field=body.toString('utf8').split('\n')[0];
                    if(/^[1-9][0-9]{0,4}$/.test(field)&&Number(field)<=65535){originPort=Number(field);break;}
                }catch(error){if(error.code!=='ENOENT')throw error;}
                if(child.exitCode!==null||child.signalCode!==null||!child.pid)break;
                await wait(50);
            }
        }finally{profileRoot.close();}
        if(!originPort){
            const sandbox=/sandbox|namespace|zygote/i.test(diagnostic);
            throw Error(sandbox?'CHROMIUM_SANDBOX_START_FAILED':'CHROMIUM_START_FAILED');
        }
        const response=await fetch('http://127.0.0.1:'+originPort+'/json/list',
            {redirect:'error',signal:AbortSignal.timeout(3000)});
        check(response.ok,'CDP_DISCOVERY_FAILED');
        const [page]=await response.json();
        return {ethers,endpoint:debuggerEndpoint(page.webSocketDebuggerUrl,originPort),
            save(name,value){output.write(name,value);},close};
    }catch(error){await close();throw error;}
}

function readRunningNode(){
    const fd=openSync('/proc/self/exe',constants.O_RDONLY);
    try{
        const chunks=[];
        const buffer=Buffer.allocUnsafe(1024*1024);
        let total=0;
        for(let count;(count=readSync(fd,buffer,0,buffer.length,null))!==0;){
            total+=count;
            check(total<=maxInput,'RUNNING_NODE_TOO_LARGE');
            chunks.push(Buffer.from(buffer.subarray(0,count)));
        }
        return Buffer.concat(chunks);
    }finally{closeSync(fd);}
}

export function loopbackOrigin(value){
    const url=new URL(value);
    check(url.protocol==='http:'&&url.hostname==='127.0.0.1'&&url.port
        &&url.origin===value,'LOOPBACK_ORIGIN_REQUIRED');
    return url.origin;
}
export function debuggerEndpoint(value,port){
    const url=new URL(value);
    check(url.protocol==='ws:'&&url.hostname==='127.0.0.1'&&Number(url.port)===port
        &&!url.username&&!url.password&&!url.search&&!url.hash
        &&/^\/devtools\/page\/[A-Za-z0-9_-]+$/.test(url.pathname),'CDP_ENDPOINT_OUTSIDE_LOOPBACK_SCOPE');
    return url.href;
}

export async function runMockWalletChecks({call,js,nav,login,readView,changeSigner,owner,other,width}){
    const mobile=width===390;
    await call('Emulation.setDeviceMetricsOverride',{width,height:mobile?844:900,
        deviceScaleFactor:1,mobile,screenWidth:width,screenHeight:mobile?844:900});
    await nav();
    for(let i=0;i<50;i++){
        if(await js('document.readyState==="complete"&&document.querySelector("#account-state")?.textContent==="지갑 인증 필요"'))break;
        await wait(40);
    }
    const checks={};
    checks.freshProfile=await js('document.readyState==="complete"&&document.cookie===""&&localStorage.length===0&&sessionStorage.length===0');
    checks.unauthenticated=await js('fetch("/api/account/portfolio").then(r=>r.status)')===401;
    await login();
    const initial=await readView();
    checks.connected=initial.address===owner.address&&initial.portfolio.positions.length===1;
    checks.chainResponse=await js('window.LQCLocalWallet.request({method:"eth_chainId",params:[]})')==='0x61';
    checks.unknownMethodDenied=await js('window.LQCLocalWallet.request({method:"mock_unsupported",params:[]}).then(()=>false,e=>e.message==="APPROVAL_REJECTED")');
    const address=JSON.stringify(owner.address);
    const candidate='{owner:'+address+',chain:97}';
    checks.signingRequestsDenied=await js(`Promise.all([
        LQCLocalWallet.request({method:"personal_sign",params:["0x01",${address}]}),
        LQCLocalWallet.request({method:"lqc_signHybrid",params:[${candidate}]}),
        LQCLocalWallet.request({method:"lqc_signNative",params:[${candidate}]}),
        LQCLocalWallet.request({method:"lqc_signFinanceVoteTx",params:[${candidate}]})
    ].map(p=>p.then(()=>false,e=>e.message==="APPROVAL_REJECTED"))).then(results=>results.every(Boolean))`);
    await changeSigner(other);
    let disconnected=false;
    for(let i=0;i<50;i++){
        disconnected=await js('document.querySelector("#account-state")?.textContent==="지갑 인증 필요"');
        if(disconnected)break;
        await wait(40);
    }
    checks.switchInvalidatesPreviousSession=disconnected&&await js('fetch("/api/account/portfolio").then(r=>r.status)')===401;
    await login();
    const switched=await readView();
    checks.switchIsolatesPositions=switched.address===other.address&&switched.portfolio.positions.length===0;
    checks.viewport=await js('innerWidth')===width;
    check(Object.values(checks).every(Boolean),'MOCK_WALLET_CHECK_FAILED');
    return {scope:'synthetic-wallet-only',width,checks};
}
