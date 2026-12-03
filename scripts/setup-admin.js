import { Writable } from 'node:stream';
import { createInterface } from 'node:readline/promises';
import mongoose from 'mongoose';
import { connect } from '../src/db.js';
import { getConfig } from '../src/config.js';
import { runOwnerPrompt } from '../src/services/owner-setup.js';

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('Run npm.cmd run setup:admin in an interactive PowerShell terminal.');
  let muted = false;
  const output = new Writable({ write(chunk, _encoding, callback) {
    if (!muted) process.stdout.write(chunk);
    callback();
  } });
  const terminal = createInterface({ input:process.stdin, output, terminal:true, historySize:0 });
  const abort = new AbortController();
  terminal.on('SIGINT',() => abort.abort());
  terminal.on('close',() => abort.abort());
  const question = prompt => terminal.question(prompt,{signal:abort.signal});
  const secret = async prompt => {
    process.stdout.write(prompt);
    muted = true;
    try { return await question(''); }
    finally { muted = false; process.stdout.write('\n'); }
  };
  try {
    await connect(getConfig());
    await runOwnerPrompt({ question,secret,print:value => console.log(value) });
    console.log('Owner created. Sign in at http://127.0.0.1:5173/admin/login.');
  } finally {
    terminal.close();
    await mongoose.disconnect();
  }
}
main().catch(error => {
  if (error.name !== 'AbortError') {
    console.error(error.status || !process.stdin.isTTY ? error.message : 'Owner setup could not connect or finish. Check the local database and environment configuration.');
    process.exitCode = 1;
  }
});
