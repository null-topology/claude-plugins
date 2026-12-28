// Stands in for dist/worker.js: same protocol, no model. The vector of a text counts its words, so
// that texts with the same words are the closest and texts without a common one the farthest.
// Words in a text steer it: "hang" never answers, "crash" ends the process, "slow" waits a second.
import { createHash } from 'node:crypto';
import { setTimeout } from 'node:timers/promises';

async function answer(line) {
  for (const text of JSON.parse(line)) {
    if (text.includes('crash')) process.exit(1);
    if (text.includes('hang')) return new Promise(() => {});
    if (text.includes('slow')) await setTimeout(1000);
    const vector = new Float32Array(384);
    for (const word of text.toLowerCase().match(/\w+/g) ?? []) {
      vector[createHash('sha256').update(word).digest().readUInt16LE(0) % 384] += 1;
    }
    const length = Math.hypot(...vector);
    process.stdout.write(new Uint8Array(vector.map((value) => value / length).buffer));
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
