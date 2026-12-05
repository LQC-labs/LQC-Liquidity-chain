const same=(a,b)=>typeof a==="string"&&typeof b==="string"&&a.toLowerCase()===b.toLowerCase();

export async function readLaunchEmergency({config,call,assertCode,reviewer}) {
  const {factory,relay,relayHash}=config;
  const [paused,epoch,guardian]=await Promise.all([
    call(factory,"emergencyPaused() view returns(bool)"),
    call(factory,"emergencyEpoch() view returns(uint256)"),
    call(factory,"guardian() view returns(address)")
  ]);
  if (!relay && !relayHash) return {paused,epoch,guardian,recovery:"native"};
  if (!relay || !relayHash) throw Error("Incomplete Launchpad Relay configuration");
  await assertCode(relay,relayHash);
  const [recoveryRelay,target,governance]=await Promise.all([
    call(factory,"recoveryRelay() view returns(address)"),
    call(relay,"launch() view returns(address)"),
    call(relay,"governance() view returns(address)")
  ]);
  if (!same(guardian,relay)||!same(recoveryRelay,relay)||!same(target,factory)||!same(governance,reviewer)) {
    throw Error("Launchpad Relay binding mismatch");
  }
  return {paused,epoch,guardian,recovery:"relay"};
}

export function assertLaunchOperationAllowed(action,emergency) {
  if (emergency.paused && ["create","proceeds","surplus"].includes(action)) {
    throw Error("Launchpad is paused");
  }
}
