import {openControl} from "./control.mjs";

process.once("message",message=>{
  let control;
  try{
    if(!["scheduler","gateway"].includes(message.role)) throw Error("ROLE_DENIED");
    control=openControl(message.path,{authority:message.authority,clock:Date.now,evidenceScope:"LOCAL_PARLIA_CUTOVER",
      verifyCutover:()=>{throw Error("READ_RECOVERY_ONLY");}});
    const row=control.inFlight().find(entry=>entry.id===message.job);
    if(message.role==="scheduler"){
      // Exercise the normal queue admission on a separate process.
      try{control.ready(message.lease,97);throw Error("UNEXPECTED_ADMISSION");}
      catch(error){if(error.message!=="INTEGRATED_RECOVERY_HOLD") throw error;}
    }
    process.send({phase:row?.phase,hash:row?.tx,role:message.role});
  }catch(error){process.send({error:error.message});}
  finally{control?.close();}
});
