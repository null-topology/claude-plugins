/**
 * Entry of `dist/worker.js`: node worker.js <model directory>. Loads the model and answers until
 * its stdin ends, which also happens when the process that started it dies.
 *
 * stdin: one JSON array of texts per line. stdout: per text, in order, one vector of length 1 as
 * 32-bit floats in the machine's byte order, all zeros for a text the model cannot embed, and nothing
 * else. Ends with the code NOT_PINNED when a file of the model is another than the pinned one.
 */

import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import { brotliDecompressSync } from 'node:zlib';
import { Tokenizer } from '@huggingface/tokenizers';
import * as ort from 'onnxruntime-web/wasm';
import { DIMENSIONS } from '../contract.ts';
import { MODEL_FILE, NOT_PINNED, readPinned, TOKENIZER_FILE } from './files.ts';

/** What the model was trained for. */
const MAX_TOKENS = 512;
/** Far more than MAX_TOKENS hold. A text is split into tokens before the cut, which takes seconds for a megabyte. */
const MAX_CHARACTERS = 10_000;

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
  // Damaged files can still give vectors, wrong ones, which would stay in the database.
  const tokenizerFile = readPinned(directory, TOKENIZER_FILE);
  const modelFile = readPinned(directory, MODEL_FILE);
  if (!tokenizerFile || !modelFile) process.exit(NOT_PINNED);

  const tokenizer = new Tokenizer(JSON.parse(tokenizerFile.toString('utf8')), TOKENIZER_CONFIG);
  ort.env.wasm.wasmBinary = brotliDecompressSync(readFileSync(new URL('./ort.wasm.br', import.meta.url)));
  ort.env.wasm.numThreads = 1;
  const session = await ort.InferenceSession.create(modelFile, { executionProviders: ['wasm'] });

  // One text at a time: the model's 8-bit steps are scaled by all of the input, so in a batch the
  // vector of a text would depend on its neighbours.
  return async (text) => {
    let { ids } = tokenizer.encode(start(text));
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

/** The first characters of `text`, without half of a surrogate pair at the end. */
function start(text: string): string {
  if (text.length <= MAX_CHARACTERS) return text;
  const last = text.charCodeAt(MAX_CHARACTERS - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? MAX_CHARACTERS - 1 : MAX_CHARACTERS);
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
    const vector = await embed(text).catch(() => new Float32Array(DIMENSIONS));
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
