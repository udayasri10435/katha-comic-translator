import { readPages } from './pages.js';
import { passages, combine } from './dialogue.js';
import { lexicon } from './lexicon.js';

const model = 'Xenova/nllb-200-distilled-600M';
const revision = '261c31d1a5732c67cdd16d80e8d6088507c7ccea';

async function cached() {
  try {
    const cache = await caches.open('transformers-cache');
    const keys = (await cache.keys()).map(r=>r.url);
    return ['encoder_model','decoder_model_merged'].every(name =>
      keys.includes('https://huggingface.co/'+model+'/resolve/'+revision+'/onnx/'+name+'_quantized.onnx'));
  } catch {
    return false;
  }
}

function askDownload() {
  const dialog = document.getElementById('model-choice');
  dialog.returnValue = '';
  return new Promise(resolve => {
    dialog.addEventListener('close',()=>resolve(dialog.returnValue === 'download'),{once:true});
    dialog.showModal();
  });
}

// The editor has one job at a time. Reuse initialized models between pages and
// stop inference immediately on Cancel, including a pending network request.
function workerTask(path) {
  let worker;
  return (input, signal, update) => new Promise((resolve, reject) => {
    signal.throwIfAborted();
    worker ??= new Worker(new URL(path, import.meta.url),{type:'module'});
    function finish(error, output) {
      signal.removeEventListener('abort', cancel);
      worker.onmessage = worker.onerror = null;
      if (error) {
        worker.terminate();
        worker = null;
        reject(error);
      } else resolve(output);
    }
    const cancel = ()=>finish(signal.reason);
    signal.addEventListener('abort',cancel,{once:true});
    worker.onerror = e=>finish(new Error(e.message || 'Unable to load the browser engine. Refresh and try again.'));
    worker.onmessage = ({data}) => {
      if (data.error) finish(new Error(data.error));
      else if (data.result) finish(null,data.result);
      else update(data);
    };
    worker.postMessage(input);
  });
}

export function createBackend(t, progress) {
  const recognize = workerTask('./ocr.js'), predict = workerTask('./translator.js');
  let loaded = false;
  let skipped = false;
  const service = {
    readPages,
    resetBatch() { skipped = false; service.warning = ''; },
    read(blob, signal) {
      const label = document.getElementById('detail').textContent;
      return recognize(blob, signal, data=>progress(t('Reading dialogue','දෙබස් හඳුනාගනිමින්'), label, data.progress));
    },
    async translate(texts, signal, {batch=false}={}) {
      const groups = texts.map(text=>passages(text,lexicon));
      const sources = [...new Set(groups.flat().map(p=>p.source).filter(Boolean))];
      let results = new Map();
      if (sources.length && !skipped) {
        const onDisk = loaded || await cached();
        signal.throwIfAborted();
        if (!onDisk && !await askDownload()) {
          if (!batch) throw new DOMException('Skipped','AbortError');
          skipped = true;
        } else {
          const title = t('Preparing Sinhala translator','සිංහල පරිවර්තකය සූදානම් කරමින්');
          const label = document.getElementById('detail').textContent;
          progress(title, onDisk ? t('Loading on this device…','පූරණය වෙමින්…') : 'Hugging Face · ~920 MB');
          try {
            results = new Map(await predict({sources,model,revision},signal, data=>{
              if (data.loading != null) progress(title,data.loading+' MB / ~920 MB',Math.min(.99,data.loading/920));
              else progress(t('Translating to Sinhala','සිංහලට පරිවර්තනය කරමින්'),label,data.progress);
            }));
            loaded = true;
          } catch (error) {
            loaded = false;
            if (error.name === 'AbortError') throw error;
            const reason = t('The full translator could not load. Check your connection and available memory. Use “Translate all blank lines” to retry across all pages, or edit a line yourself.',
              'පරිවර්තකය පූරණය කළ නොහැක. සම්බන්ධතාව සහ මතකය පරීක්ෂා කරන්න. සියලු පිටු සඳහා “සියලු හිස් පේළි පරිවර්තනය කරන්න” තෝරන්න හෝ පේළි අතින් පුරවන්න.');
            if (!batch) throw new Error(reason);
            service.warning = reason;
            skipped = true;
          }
        }
      }
      return groups.map(parts=>combine(parts,results));
    }
  };
  return service;
}
