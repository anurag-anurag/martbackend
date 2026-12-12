import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RenderMonitor } from '../../deployment/render-monitor/monitor.mjs';

const hour=3_600_000;
class Storage {
  map=new Map();
  when=null;
  async get(key){return structuredClone(this.map.get(key));}
  async put(key,value){this.map.set(key,structuredClone(value));}
  async setAlarm(at){this.when=at;}
  async deleteAlarm(){this.when=null;}
}

test('the Render monitor defaults OFF, survives restart, and stops before any off or unsafe request',async()=>{
  const storage=new Storage();
  const env={MONITOR_BRIDGE_SECRET:'x'.repeat(42),MONITOR_RENDER_READ_TOKEN:'fixture',MONITOR_RENDER_SERVICE_ID:'srv-fixture'};
  const nativeFetch=globalThis.fetch;
  let hits=0;
  globalThis.fetch=async(url)=>{
    assert.equal(new URL(url).origin,'https://api.render.com');
    hits++;
    return Response.json({suspended:'not_suspended'});
  };
  let monitor=new RenderMonitor({storage},env);
  const call=(path,body)=>monitor.fetch(new Request('https://test.workers.dev'+path,{
    method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+env.MONITOR_BRIDGE_SECRET},
    body:body===undefined?undefined:JSON.stringify(body),
  }));
  const usage=(used=20)=>({observedAt:new Date().toISOString(),instanceHours:{used,limit:100},bandwidthGB:{used:1,limit:5},pipelineMinutes:{used:20,limit:500}});
  const due=async()=>{
    const saved=await storage.get('monitor');saved.nextAt=Date.now()-1;await storage.put('monitor',saved);
  };
  try{
    assert.equal((await (await call('/state')).json()).enabled,false);
    assert.equal(storage.when,null);
    await monitor.alarm();
    assert.equal(hits,0);
    assert.equal((await call('/state',{enabled:true})).status,409);
    assert.equal((await call('/usage',usage())).status,200);
    assert.equal((await call('/state',{enabled:true})).status,200);
    assert.ok(storage.when>Date.now()+hour-1000);
    monitor=new RenderMonitor({storage},env);
    assert.equal((await (await call('/state')).json()).enabled,true);
    await due();await monitor.alarm();
    assert.equal(hits,1);
    assert.equal((await (await call('/state')).json()).scheduledAppHits,0);
    await call('/state',{enabled:false});
    assert.equal(storage.when,null);
    monitor=new RenderMonitor({storage},env);
    await due();await monitor.alarm();
    assert.equal(hits,1);
    await call('/state',{enabled:true});
    await call('/usage',usage(90));
    assert.equal((await (await call('/state')).json()).enabled,false);
    await monitor.alarm();
    assert.equal(hits,1);
    await call('/usage',usage(20));
    assert.equal((await (await call('/state')).json()).enabled,false);
    await call('/manual',{ok:true});
    const state=await (await call('/state')).json();
    assert.deepEqual([state.automatic,state.success,state.failed,state.manual],[1,1,0,1]);
    assert.equal((await monitor.fetch(new Request('https://test.workers.dev/state'))).status,404);
  }finally{globalThis.fetch=nativeFetch;}
});
