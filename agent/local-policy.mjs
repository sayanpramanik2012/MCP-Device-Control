import{readProtectedPolicy}from'./protected-policy.mjs';import{decodePolicyDocument}from'./policy-document.mjs';
// A single administrator-owned local document. No remote policy update protocol.
export function loadLocalPolicy({deviceId,policyPath,read=readProtectedPolicy}){
 const loaded=read(policyPath),decoded=decodePolicyDocument(loaded.policy,deviceId);
 if(decoded.mode!=='managed-tools')throw Error('LOCAL_MODE_RESTART_REQUIRED');
 return{raw:loaded.raw,policy:decoded.policy};
}
