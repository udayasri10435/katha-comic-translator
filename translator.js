import { env, pipeline } from './transformers.min.js';

env.allowLocalModels = false;
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.wasmPaths = {
  mjs:new URL('./ort-wasm-simd-threaded.jsep.js',import.meta.url).href,
  wasm:new URL('./ort-wasm-simd-threaded.jsep.wasm',import.meta.url).href
};
let translator;

async function load({model,revision}) {
  const sizes = new Map();
  let last = 0;
  return pipeline('translation', model, {
    revision, dtype:'q8', device:'wasm',
    progress_callback: info => {
      if (info.status !== 'progress') return;
      sizes.set(info.file, info.loaded);
      const bytes = [...sizes.values()].reduce((n,b)=>n+b,0);
      if (bytes-last < 500000) return;
      last = bytes;
      self.postMessage({loading:Math.round(bytes/1e6)});
    }
  });
}

async function translate(source) {
  const words = source.split(/\s+/);
  const pieces = [];
  // Keep long captions within the encoder window and preserve whole words.
  let chunk = '';
  for (const word of words) {
    if (chunk && chunk.length+word.length > 340) {
      pieces.push(chunk);
      chunk = '';
    }
    chunk = chunk ? chunk+' '+word : word;
  }
  if (chunk) pieces.push(chunk);
  const results = [];
  for (const part of pieces) {
    const [result] = await translator(part, {
      src_lang:'eng_Latn', tgt_lang:'sin_Sinh', max_new_tokens:256,
      num_beams:1, no_repeat_ngram_size:4
    });
    const value = result.translation_text.trim();
    if (!/[අ-ෆ]/.test(value) && /[a-z]/i.test(part)) return [];
    results.push(value);
  }
  return [results.join(' ')];
}

self.onmessage = async ({data}) => {
  try {
    translator ??= await load(data);
    const result = [];
    for (const [i,source] of data.sources.entries()) {
      self.postMessage({progress:i/data.sources.length});
      result.push([source,await translate(source)]);
    }
    self.postMessage({result});
  } catch (error) {
    self.postMessage({error:error.message});
  }
};
