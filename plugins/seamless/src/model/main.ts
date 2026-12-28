/**
 * Entry of `dist/worker.js`: node worker.js <model directory>. Loads the model and answers until
 * its stdin ends, which also happens when the process that started it dies.
 *
 * stdin: one JSON array of texts per line. stdout: per text, in order, one vector of length 1 as
 * 32-bit floats in the machine's byte order, and nothing else.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { brotliDecompressSync } from 'node:zlib';
import { Tokenizer } from '@huggingface/tokenizers';
import * as ort from 'onnxruntime-web/wasm';
import { MODEL_FILE, TOKENIZER_FILE } from './files.ts';

/** What the model was trained for. */
const MAX_TOKENS = 512;

// The settings of the model's tokenizer_config.json that the tokenizer reads.
const TOKENIZER_CONFIG = {
  tokenizer_class: 'BertTokenizer',
  do_lower_case: true,
  clean_up_tokenization_spaces: true,
  unk_token: '[UNK]',
  sep_token: '[SEP]',
  pad_token: '[PAD]',
  cls_token: '[CLS]',
  mask_token: '[MASK]',
};

type Embed = (text: string) => Promise<Float32Array>;

async function loadModel(directory: string): Promise<Embed> {
  const tokenizer = new Tokenizer(JSON.parse(readFileSync(join(directory, TOKENIZER_FILE), 'utf8')), TOKENIZER_CONFIG);
  ort.env.wasm.wasmBinary = brotliDecompressSync(readFileSync(new URL('./ort.wasm.br', import.meta.url)));
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(readFileSync(join(directory, MODEL_FILE)), {
    executionProviders: ['wasm'],
  });

  // One text at a time: the model's 8-bit steps are scaled by all of the input, so in a batch the
  // vector of a text would depend on its neighbours.
  return async (text) => {
    let { ids } = tokenizer.encode(text);
    // The closing [SEP] stays when a text is cut.
    if (ids.length > MAX_TOKENS) ids = [...ids.slice(0, MAX_TOKENS - 1), ids.at(-1)!];
    const tensor = (value: (index: number) => number): ort.Tensor =>
      new ort.Tensor('int64', BigInt64Array.from(ids, (_, index) => BigInt(value(index))), [1, ids.length]);
    const output = await session.run({
      input_ids: tensor((index) => ids[index]!),
      attention_mask: tensor(() => 1),
      token_type_ids: tensor(() => 0),
    });
    const { data, dims } = output[session.outputNames[0]!]!;
    return unitMean(data as Float32Array, dims[2]!);
  };
}

/** The mean over the rows of `states`, scaled to length 1. */
function unitMean(states: Float32Array, dimensions: number): Float32Array {
  const sum = new Float64Array(dimensions);
  for (let index = 0; index < states.length; index++) sum[index % dimensions]! += states[index]!;
  const length = Math.hypot(...sum);
  if (!(length > 0 && length < Infinity)) throw new Error('the model returned no usable vector');
  return Float32Array.from(sum, (value) => value / length);
}

async function answer(model: Promise<Embed>, line: string): Promise<void> {
  const embed = await model;
  for (const text of JSON.parse(line) as string[]) {
    const vector = await embed(text);
    process.stdout.write(new Uint8Array(vector.buffer));
    // Lets the end of stdin through.
    await setImmediate();
  }
}

function fail(error: unknown): never {
  process.stderr.write(`seamless worker: ${error instanceof Error ? error.message : 'failed'}\n`);
  process.exit(1);
}

const model = loadModel(process.argv[2] ?? '.');
model.catch(fail);

let rest = '';
let work = Promise.resolve();
process.stdin.setEncoding('utf8');
process.stdin.on('end', () => process.exit(0));
process.stdin.on('data', (chunk: string) => {
  const lines = (rest + chunk).split('\n');
  rest = lines.pop()!;
  for (const line of lines) work = work.then(() => answer(model, line)).catch(fail);
});
