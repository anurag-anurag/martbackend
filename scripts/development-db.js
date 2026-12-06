import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir } from 'node:fs/promises';
import net from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { MongoBinary } from 'mongodb-memory-server';
import '../src/config.js';

if (process.env.NODE_ENV === 'production') throw new Error('The local database helper is for development only.');
const host = '127.0.0.1';
const port = 27017;
const uri = 'mongodb://' + host + ':' + port;
const directory = fileURLToPath(new URL('../.dev-mongo/',import.meta.url));
const downloadDir = fileURLToPath(new URL('../.mongodb-binaries/',import.meta.url));
await mkdir(directory,{recursive:true});

// Fail instead of silently selecting another port or touching another MongoDB service.
const probe = net.createServer();
probe.listen(port,host);
await once(probe,'listening');
await new Promise((resolve,reject) => probe.close(error => error ? reject(error) : resolve()));
const binary = await MongoBinary.getPath({ downloadDir,checkMD5:true });
const server = spawn(binary,[
  '--bind_ip',host,'--port',String(port),'--replSet','rs0','--dbpath',directory,
  '--logpath',directory + 'mongod.log','--logappend',
],{ stdio:'inherit',windowsHide:true });
let stopped = false;
let termination;
server.on('exit',() => {stopped = true;});
const client = new mongoose.mongo.MongoClient(uri + '/?directConnection=true',{serverSelectionTimeoutMS:4000});
async function stop() {
  if (stopped) return;
  if (termination) return termination;
  termination = (async () => {
    const exited = once(server,'exit');
    try {await client.db('admin').command({shutdown:1,force:true});} catch { /* Shutdown closes the server connection. */ }
    await Promise.race([exited,delay(3500,{},{ref:false})]);
    if (!stopped) server.kill();
  })();
  return termination;
}
for (const signal of ['SIGINT','SIGTERM']) process.once(signal,() => {void stop();});
try {
  await once(server,'spawn');
  for (let attempt = 0; ; attempt++) {
    try {await client.connect();break;}
    catch (error) {
      if (stopped || termination || attempt >= 20) throw error;
      await delay(500);
    }
  }
  const admin = client.db('admin');
  let ready = false;
  let initiated = false;
  for (let attempt = 0; attempt < 40 && !stopped && !termination; attempt++) {
    try {
      const hello = await admin.command({ hello:1 });
      if (hello.setName === 'rs0' && hello.isWritablePrimary) { ready = true;break; }
      if (!hello.setName && !initiated) {
        try {
          await admin.command({ replSetInitiate:{ _id:'rs0',members:[{_id:0,host:host + ':' + port}] } });
        } catch (error) {
          if (error.codeName !== 'AlreadyInitialized') throw error;
        }
        initiated = true;
      }
    } catch (error) {
      if (error.name !== 'MongoServerSelectionError') throw error;
    }
    await delay(350);
  }
  if (!ready) throw new Error('Replica set rs0 did not become writable. See Backend/.dev-mongo/mongod.log.');
  console.log('Development MongoDB replica set is ready at ' + uri + '/smartmart360?replicaSet=rs0');
  if (!stopped) await once(server,'exit');
} finally {
  await stop();
  await client.close();
}
