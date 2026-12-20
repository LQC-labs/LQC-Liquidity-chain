export async function gateView(c,read){
    const values=[];
    for(const method of ['generation','armed','peer','healthy','live','executionContext','leaseSeconds'])
        values.push(await read(c,'security',method));
    const [generation,armed,peer,healthy,live,context,lease]=values;
    const [peerGeneration,peerArmed,issuedAt]=peer;
    const expires=issuedAt+lease;
    let status='ACTIVE';
    if(!armed)status='FROZEN';
    else if(!healthy||!peerArmed||peerGeneration!==generation||issuedAt>c.time)status='PROPAGATION_PENDING';
    else if(c.time>expires)status='ACTIVE_PROOF_EXPIRED';
    else if(!live)status='PROPAGATION_PENDING';
    return {status,live,generation:String(generation),peerGeneration:String(peerGeneration),peerValidUntil:String(expires),context};
}
