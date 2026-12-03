import { workGeneration } from '../services/generation-queue.js';

export function startGenerationWorker(engine,dir,io,media) {
  if(!engine)return ()=>{};
  const stop=new AbortController();
  let running=false;
  async function scan(){
    if(running||stop.signal.aborted)return;
    running=true;
    try{await workGeneration(engine,dir,stop.signal,io,media);}
    catch(error){console.error('Generation worker:',error.name);}
    finally{running=false;}
  }
  const timer=setInterval(scan,2000);
  timer.unref();
  void scan();
  return ()=>{clearInterval(timer);stop.abort();};
}
