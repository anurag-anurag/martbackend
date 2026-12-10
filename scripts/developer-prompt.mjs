import { stdin, stdout } from 'node:process';

export function hiddenField(label) {
  return new Promise((resolve, reject) => {
    stdout.write(`${label} (input hidden)> `);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const stop = () => { stdin.off('data', input); stdin.setRawMode(false); stdin.pause(); stdout.write('\n'); };
    function input(chunk) {
      for (const char of chunk) {
        if (char === '\u0003') { stop(); reject(new Error('Cancelled.')); return; }
        if (char === '\r' || char === '\n') { stop(); resolve(value); return; }
        if (char === '\u007f' || char === '\b') value = [...value].slice(0, -1).join('');
        else if (char >= ' ' && value.length < 128) value += char;
      }
    }
    stdin.on('data', input);
  });
}
