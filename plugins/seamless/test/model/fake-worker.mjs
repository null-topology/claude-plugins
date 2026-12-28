// Stands in for dist/worker.js: same protocol, no model. Words in a text steer it:
// "slow" waits 10 ms, "hang" never answers, "unfit" gets no vector, "crash" ends the process,
// "forged" ends it as model files do that are not the pinned ones, "chatty" writes to stderr.
// What it was started with and asked for goes to worker.log in the model directory.
import { createHash } from 'node:crypto';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

const log = (entry) => appendFileSync(join(process.argv[2], 'worker.log'), `${JSON.stringify(entry)}\n`);
log({ pid: process.pid, args: process.argv });

async function answer(line) {
  for (const text of JSON.parse(line)) {
    log({ text });
    if (text.includes('chatty')) process.stderr.write('noise\n');
    if (text.includes('crash')) process.exit(1);
    if (text.includes('forged')) process.exit(3);
    if (text.includes('hang')) return new Promise(() => {});
    if (text.includes('slow')) await setTimeout(10);
    const vector = new Float32Array(384);
    if (!text.includes('unfit')) vector[createHash('sha256').update(text).digest()[0]] = 1;
    process.stdout.write(new Uint8Array(vector.buffer));
  }
}

let rest = '';
let work = Promise.resolve();
process.stdin.setEncoding('utf8');
process.stdin.on('end', () => process.exit(0));
process.stdin.on('data', (chunk) => {
  const lines = (rest + chunk).split('\n');
  rest = lines.pop();
  for (const line of lines) work = work.then(() => answer(line));
});
