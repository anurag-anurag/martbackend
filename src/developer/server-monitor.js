export function monitorBridge(config) {
  let origin;
  try {
    origin=new URL(config.SERVER_MONITOR_URL);
    if(origin.protocol!=='https:'||!origin.hostname.endsWith('.workers.dev')||origin.username||origin.password||
      origin.port||origin.pathname!=='/'||origin.search||origin.hash||config.SERVER_MONITOR_BRIDGE_SECRET?.length<32||
      !config.SERVER_MONITOR_BRIDGE_SECRET)return null;
  } catch {return null;}
  return async (path,body)=>{
    const response=await fetch(new URL(path,origin),{
      method:body===undefined?'GET':'POST',
      headers:{Authorization:'Bearer '+config.SERVER_MONITOR_BRIDGE_SECRET,'Content-Type':'application/json'},
      body:body===undefined?undefined:JSON.stringify(body),
      redirect:'error',signal:AbortSignal.timeout(12_000),
    });
    const data=await response.json();
    if(response.status===409||response.status===400)return {status:response.status,data:{message:data.message}};
    if(!response.ok)throw Error('Monitoring storage unavailable');
    return {status:200,data};
  };
}
