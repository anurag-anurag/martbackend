import { processInvoiceDelivery,whatsappConfigured } from '../services/whatsapp.js';

export function startWhatsappWorker(config,io) {
  if(!whatsappConfigured(config))return ()=>{};
  let running=false,stopped=false;
  async function tick() {
    if(running||stopped)return;
    running=true;
    try{
      for(let i=0;i<8&&!stopped;i++){
        if(!await processInvoiceDelivery(config,io))break;
      }
    }catch(error){console.error('WhatsApp worker:',error.name);}
    finally{running=false;}
  }
  const timer=setInterval(tick,4000);
  timer.unref();
  void tick();
  return ()=>{stopped=true;clearInterval(timer);};
}
