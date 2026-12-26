import { toBlob } from './render.js';

const imageType = /\.(?:jpe?g|png|bmp|webp|avif|gif)$/i;
const maxEdge = 2800;
const fileLimit = 100 * 1024 * 1024;

function canvasFor(width, height, preferredScale = 1) {
  const scale = Math.min(maxEdge / Math.max(width, height), preferredScale);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  return canvas;
}

async function imagePage(file) {
  const image = await createImageBitmap(file);
  try {
    const canvas = canvasFor(image.width, image.height);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await toBlob(canvas, file.type === 'image/jpeg' ? 'image/jpeg' : 'image/png');
  } finally {
    image.close();
  }
}

function checkCount(count, remaining) {
  if (!count) throw new Error('No readable pages found in this file.');
  if (count > remaining) throw new Error('Choose up to 200 pages in total.');
}

let pdfLibrary;
async function loadPDF(signal) {
  if (pdfLibrary) return pdfLibrary;
  try {
    pdfLibrary = await import('./pdf.js');
  } catch {
    // Browsers can remember failed imports for the lifetime of the tab.
    signal.throwIfAborted();
    try {
      pdfLibrary = await import('./pdf.js?retry='+Date.now());
    } catch {
      throw new Error('The PDF reader could not download. Check your connection and open the file again.');
    }
  }
  return pdfLibrary;
}

async function* pdfPages(file, remaining, signal) {
  const pdf = await loadPDF(signal);
  signal.throwIfAborted();
  pdf.GlobalWorkerOptions.workerSrc = new URL('./pdf.worker.js', import.meta.url).href;
  const task = pdf.getDocument({
    data: new Uint8Array(await file.arrayBuffer()), isEvalSupported: false,
    useSystemFonts: true, wasmUrl: new URL('./', import.meta.url).href,
    maxImageSize: 64000000
  });
  const cancel = () => task.destroy().catch(() => {});
  signal.addEventListener('abort', cancel, {once: true});
  try {
    const doc = await task.promise;
    checkCount(doc.numPages, remaining);
    for (let n = 1; n <= doc.numPages; n++) {
      signal.throwIfAborted();
      const page = await doc.getPage(n);
      const view = page.getViewport({scale: 1});
      const scale = Math.min(3, maxEdge / Math.max(view.width, view.height));
      const canvas = canvasFor(view.width, view.height, scale);
      await page.render({canvas, viewport: page.getViewport({scale})}).promise;
      page.cleanup();
      yield {blob: await toBlob(canvas), count: doc.numPages};
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    await task.destroy();
  }
}

async function* zipPages(file, remaining, signal) {
  const {Unzip, UnzipInflate} = await import('./fflate.js');
  const images = [];
  // Defer decompression until a page is needed. Bound actual output, including
  // archives whose header doesn't specify an uncompressed size.
  const archive = new Unzip(entry => {
    if (!imageType.test(entry.name) || /(^|\/)[_.]/.test(entry.name)) return;
    checkCount(images.length + 1, remaining);
    if (entry.originalSize > fileLimit) throw new Error('Image inside the CBZ exceeds 100 MB.');
    images.push(entry);
  });
  archive.register(UnzipInflate);
  archive.push(new Uint8Array(await file.arrayBuffer()), true);
  checkCount(images.length, remaining);
  images.sort((a,b) => a.name.localeCompare(b.name, 'en', {numeric: true}));
  let total = 0;
  for (const entry of images) {
    signal.throwIfAborted();
    const chunks = [];
    let size = 0;
    entry.ondata = (error, data) => {
      if (error) throw error;
      size += data.length;
      total += data.length;
      if (size > fileLimit || total > 5 * fileLimit) throw new Error('This CBZ expands to too much data.');
      chunks.push(data);
    };
    entry.start();
    yield {blob: await imagePage(new Blob(chunks)), count: images.length};
  }
}

export async function* readPages(file, remaining, signal) {
  signal.throwIfAborted();
  if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
    yield* pdfPages(file, remaining, signal);
  } else if (/\.(?:cbz|zip)$/i.test(file.name)) {
    yield* zipPages(file, remaining, signal);
  } else {
    checkCount(1, remaining);
    if (!imageType.test(file.name)) throw new Error('Choose JPG, PNG, PDF, WebP, BMP, GIF, AVIF or CBZ.');
    yield {blob: await imagePage(file), count: 1};
  }
}
