import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {networkInterfaces} from 'node:os';
import {randomUUID} from 'node:crypto';
const root=new URL('../../',import.meta.url);
const stage='lqc-system-e2e-32-stage114-b';
let done,fail;
const completion=new Promise((resolve,reject)=>{done=resolve;fail=reject;});
const server=createServer(async(req,res)=>{
    try{
        const path=new URL(req.url,'http://local').pathname;
        if(path==='/__114b_report'&&req.method==='POST'){
            let body='';
            for await(const chunk of req)body+=chunk;
            res.end('ok');
            const report=JSON.parse(body);
            if(report.error)fail(Error(report.error));else done(report.pass);
            return;
        }
        if(!/^\/lqc-system-e2e-32-stage(?:114-[ab]|107-candidate)\/(?:app|test)\/[a-z0-9.\/-]+\.(?:mjs|js|json|html)$/i.test(path)||path.includes('..')){
            res.writeHead(404).end();
            return;
        }
        const file=await readFile(new URL('.'+path,root),'utf8');
        if(path.endsWith('solver-competition.html')){
            res.setHeader('content-type','text/html; charset=utf-8');
            res.end(file.replace('./solver-competition-page.mjs','../test/browser-fixture.mjs'));
        } else {
            res.setHeader('content-type',path.endsWith('.json')?'application/json':'text/javascript');
            res.end(file);
        }
    } catch(error){res.writeHead(500).end();fail(error);}
});
const host=Object.values(networkInterfaces()).flat().find(row=>!row.internal&&row.family==='IPv4')?.address;
if(!host)throw Error('Windows browser network bridge unavailable');
await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,host,resolve);});
const origin='http://'+host+':'+server.address().port;
const chrome=spawn('/mnt/c/Program Files/Google/Chrome/Application/chrome.exe',[
    '--headless','--disable-background-networking','--no-first-run',
    '--user-data-dir=C:\\Users\\user\\AppData\\Local\\Temp\\lqc114b-'+randomUUID(),
    '--unsafely-treat-insecure-origin-as-secure='+origin,origin+'/'+stage+'/app/solver-competition.html'
],{stdio:'ignore'});
chrome.once('error',fail);
chrome.once('exit',code=>fail(Error('Chrome exited '+code)));
const timeout=setTimeout(()=>fail(Error('Chrome fixture timed out')),30000);
try{
    const cases=await completion;
    for(const name of cases)console.log('PASS Windows Chrome '+name);
}finally{
    clearTimeout(timeout);
    chrome.kill();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
}
