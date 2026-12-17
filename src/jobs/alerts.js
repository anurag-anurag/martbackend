import { expireRequests } from '../services/shopping-requests.js';
import { MANAGEMENT } from '../auth.js';
import { notify,scanAlerts } from '../notifications.js';
import { purgeExpiredProducts } from '../services/product-trash.js';

export function startAlertJob(io,zone) {
  let scanning=false;
  async function run() {
    if (scanning) return;
    scanning=true;
    try {await Promise.all([scanAlerts(io,zone),expireRequests(),purgeExpiredProducts()]);}
    catch (error) {
      console.error('Scheduled alerts:',error.name);
      await notify(io,{key:'system:alerts:'+new Date().toISOString().slice(0,13),kind:'system',title:'Scheduled checks need attention',message:'Some background checks could not be completed.',roles:MANAGEMENT,severity:'warning'}).catch(()=>{});
    }
    finally {scanning=false;}
  }
  const timer=setInterval(run,10*60000);
  timer.unref();
  void run();
  return ()=>clearInterval(timer);
}
