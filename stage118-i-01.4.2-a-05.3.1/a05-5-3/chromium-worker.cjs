// SPDX-License-Identifier: MIT
const {spawn}=require('node:child_process');
const {mkdtemp,readFile,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');
const {once}=require('node:events');
const {createInterface}=require('node:readline');

async function main(){
  const profile=await mkdtemp(join(tmpdir(),'lqc-space-ui-'));
  const executable=process.env.LQC_CHROME||'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const child=spawn(executable,['--headless=new','--disable-gpu','--disable-background-networking',
    '--no-first-run','--remote-debugging-port=0','--user-data-dir='+profile,'about:blank'],{stdio:'ignore'});
  let socket;
  try {
    let port;
    for(let attempt=0;attempt<120&&!port;attempt++){
      await new Promise(resolve=>setTimeout(resolve,100));
      try { port=Number((await readFile(join(profile,'DevToolsActivePort'),'utf8')).split('\n')[0]); }
      catch(error) { if(error.code!=='ENOENT')throw error; }
    }
    if(!port)throw Error('Chromium CDP unavailable');
    const [page]=await(await fetch('http://127.0.0.1:'+port+'/json/list')).json();
    socket=new WebSocket(page.webSocketDebuggerUrl);
    await once(socket,'open');
    const pending=new Map();
    let sequence=0;
    socket.addEventListener('message',event=>{
      const message=JSON.parse(event.data);
      pending.get(message.id)?.(message);
    });
    function send(method,params){
      return new Promise((resolve,reject)=>{
        const id=++sequence;
        const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout'));},7000);
        pending.set(id,({result,error})=>{
          clearTimeout(timer);
          pending.delete(id);
          if(error)reject(Error(error.message)); else resolve(result);
        });
        socket.send(JSON.stringify({id,method,params}));
      });
    }
    await send('Page.enable');
    console.log(JSON.stringify({ready:true}));
    for await(const line of createInterface({input:process.stdin})){
      try {
        const {method,params}=JSON.parse(line);
        const result=await send(method,params);
        console.log(JSON.stringify({result}));
      } catch(error){console.log(JSON.stringify({error:error.message}));}
    }
  } finally {
    socket?.close();
    child.kill();
    await rm(profile,{recursive:true,force:true,maxRetries:5,retryDelay:200});
  }
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
