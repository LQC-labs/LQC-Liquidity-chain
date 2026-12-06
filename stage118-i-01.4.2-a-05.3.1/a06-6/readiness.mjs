// SPDX-License-Identifier: MIT
const controls=Object.freeze([
  'spaceRegistryDeployment','guardianBinding','authorityAndVaultBinding','independentRpc',
  'externalWitnessRestore','productionFencing','legacyHistoryAndAssets',
  'economicObligationCrosswalk','legacyRegistrationControl','epochPayoutBindings',
]);
const mutations=new Set(['approval-request','reserve-execution','record-recovery','commit-payout',
  'enable-writer','configure-roles','seal-legacy','deploy','broadcast']);

export function readiness(reviews={}) {
  const blockers=controls.filter(name=>{
    const record=reviews[name];
    // This is a diagnostic. Results are not authorization tokens.
    return record?.status!=='COMPLETE'||record?.scope!=='OPERATING_VERIFIED';
  });
  return {
    phase:blockers.length?'BLOCKED':'EXTERNAL_APPROVAL_REQUIRED',
    operatingPayout:'BLOCKED', operatingDeployment:'BLOCKED', blockers,
  };
}

export function operationGate(operation,reviews) {
  const decision=readiness(reviews);
  if(operation==='readiness'||operation==='read-only-evidence') {
    return Object.freeze({allowed:true,...decision});
  }
  if(!mutations.has(operation))throw Error('Unknown operation');
  return Object.freeze({allowed:false,...decision});
}

export const readinessControls=controls;

// Internal review surface. Existing account/session checks remain the caller's responsibility.
export function reviewSpace(sdk,reviews) {
  if(sdk?.reviewOnly!==true)throw Error('Authenticated review-only restore required');
  return Object.freeze({
    status:()=>operationGate('readiness',reviews),
    inspect:(id)=>sdk.inspect(id),
    resolveAuthority:(account,id)=>sdk.resolveSpaceAuthority(account,id),
  });
}
