/**
 * The worker with its own tokenizer and a runtime that only shows what it was asked: which tokens reach
 * the model, and what becomes of a text the model refuses.
 */

import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync } from 'node:zlib';
import { sha256, scratch } from './helpers.ts';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
// The last one is half of the character U+1F600.
const VOCABULARY = ['[PAD]', '[UNK]', '[CLS]', '[SEP]', 'a', 'b', 'refused', '##b', '\ud83d'];
const [, UNKNOWN, START, END, A, B, REFUSED] = VOCABULARY.keys();
const template = (names: string[]): object[] =>
  names.map((id) => (id === 'A' ? { Sequence: { id, type_id: 0 } } : { SpecialToken: { id, type_id: 0 } }));
const TOKENIZER = JSON.stringify({
  added_tokens: [],
  // Without clean_text, which would hide half a character.
  normalizer: { type: 'BertNormalizer', clean_text: false, handle_chinese_chars: true, strip_accents: null, lowercase: true },
  pre_tokenizer: { type: 'BertPreTokenizer' },
  post_processor: {
    type: 'TemplateProcessing',
    single: template(['[CLS]', 'A', '[SEP]']),
    pair: template(['[CLS]', 'A', '[SEP]']),
    special_tokens: {
      '[CLS]': { id: '[CLS]', ids: [START], tokens: ['[CLS]'] },
      '[SEP]': { id: '[SEP]', ids: [END], tokens: ['[SEP]'] },
    },
  },
  decoder: null,
  model: {
    type: 'WordPiece',
    unk_token: '[UNK]',
    continuing_subword_prefix: '##',
    max_input_chars_per_word: 100,
    vocab: Object.fromEntries(VOCABULARY.map((token, id) => [token, id])),
  },
});
const MODEL = 'stands for the model';

/** One line of token ids per text on stderr; the state of a token has a 1 at the place of its id. */
const RUNTIME = `
  export const env = { wasm: {} };
  export class Tensor {
    constructor(type, data, dims) { Object.assign(this, { type, data, dims }); }
  }
  export const InferenceSession = {
    create: async () => ({
      outputNames: ['states'],
      run: async ({ input_ids }) => {
        const ids = Array.from(input_ids.data, Number);
        process.stderr.write(JSON.stringify(ids) + '\\n');
        if (ids.includes(${REFUSED})) throw new Error('refused');
        const data = new Float32Array(ids.length * 384);
        ids.forEach((id, index) => (data[index * 384 + id] = 1));
        return { states: { data, dims: [1, ids.length, 384] } };
      },
    }),
  };`;

const directory = scratch({ after });
before(async () => {
  await build({
    entryPoints: [join(ROOT, 'src/model/main.ts')],
    outfile: join(directory, 'worker.js'),
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    logLevel: 'warning',
    plugins: [
      {
        name: 'stand-ins',
        setup({ onResolve, onLoad }) {
          onResolve({ filter: /^onnxruntime-web\/wasm$/ }, () => ({ path: 'runtime', namespace: 'stand-in' }));
          onLoad({ filter: /.*/, namespace: 'stand-in' }, () => ({ contents: RUNTIME }));
          // The files of this test are the pinned ones.
          onLoad({ filter: /\/model\/files\.ts$/ }, ({ path }) => ({
            loader: 'ts',
            contents: readFileSync(path, 'utf8')
              .replace('da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0', sha256(TOKENIZER))
              .replace('18dec105109b6004369799ca4761fb8fb413c64172c02147bcfac186b5c5f6cb', sha256(MODEL)),
          }));
        },
      },
    ],
  });
  writeFileSync(join(directory, 'package.json'), '{"type":"module"}');
  writeFileSync(join(directory, 'ort.wasm.br'), brotliCompressSync(''));
  writeFileSync(join(directory, 'tokenizer.json'), TOKENIZER);
  writeFileSync(join(directory, 'model_quantized.onnx'), MODEL);
});

/** Asks for `texts` and reads until every vector is there or the worker has ended. */
async function ask(texts: readonly string[], model = directory): Promise<{ vectors: Float32Array[]; ids: number[][]; code: number | null }> {
  const worker = spawn(process.execPath, [join(directory, 'worker.js'), model]);
  let out = Buffer.alloc(0);
  let err = '';
  worker.stdout.on('data', (chunk: Buffer) => {
    out = Buffer.concat([out, chunk]);
    if (out.length >= texts.length * 1536) worker.stdin.end();
  });
  worker.stderr.on('data', (chunk) => (err += chunk));
  worker.stdin.on('error', () => {});
  worker.stdin.write(`${JSON.stringify(texts)}\n`);
  const code = await new Promise<number | null>((resolve) => worker.on('close', resolve));
  const bytes = new Uint8Array(out);
  return {
    vectors: Array.from({ length: Math.floor(bytes.length / 1536) }, (_, index) => new Float32Array(bytes.slice(index * 1536, (index + 1) * 1536).buffer)),
    ids: err.split('\n').filter((line) => line.startsWith('[')).map((line) => JSON.parse(line) as number[]),
    code,
  };
}

describe('the worker', () => {
  for (const [damaged, content] of [['tokenizer.json', TOKENIZER.replace('"a":4', '"a":5')], ['model_quantized.onnx', MODEL.replace('s', 'S')]] as const) {
    test(`gives no vector when a byte of ${damaged} is another`, async (t) => {
      const model = scratch(t);
      writeFileSync(join(model, 'tokenizer.json'), TOKENIZER);
      writeFileSync(join(model, 'model_quantized.onnx'), MODEL);
      assert.equal((await ask(['a'], model)).vectors.length, 1);
      writeFileSync(join(model, damaged), content);
      const { vectors, code } = await ask(['a'], model);
      assert.equal(vectors.length, 0);
      assert.equal(code, 3);
    });
  }

  test('gives a text the model refuses no vector, and the others theirs', async () => {
    const { vectors, code } = await ask(['refused', 'a', 'refused', 'b']);
    assert.equal(code, 0);
    assert.deepEqual(vectors.map((vector) => [vector[A!]! > 0, vector[B!]! > 0, vector.some((value) => value !== 0)]), [
      [false, false, false],
      [true, false, true],
      [false, false, false],
      [false, true, true],
    ]);
  });

  test('cuts a text at 512 tokens and keeps its closing one', async () => {
    const { ids } = await ask(['a '.repeat(510), 'a '.repeat(511), 'a '.repeat(2000)]);
    const whole = [START, ...Array(510).fill(A), END];
    assert.deepEqual(ids, [whole, whole, whole]);
  });

  test('takes the first 10,000 characters of a text and splits none', async () => {
    const spaces = ' '.repeat(9999);
    const { ids } = await ask([`${spaces}ab`, `${spaces}\u{1f600}`, `${spaces.slice(1)}\u{1f600}b`]);
    assert.deepEqual(ids, [
      [START, A, END],
      [START, END],
      [START, UNKNOWN, END],
    ]);
  });
});
