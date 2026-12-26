export const clamp = (value, low, high) => Math.min(high, Math.max(low, value));
export const ready = Promise.all([
  document.fonts.load('700 54px Sinhala', 'අපි යමු'),
  document.fonts.load('700 54px DM'),
  document.fonts.load('700 54px Comic')
]);

export function toBlob(canvas, type = 'image/png') {
  return new Promise((resolve, reject) => {
    canvas.toBlob(b => b ? resolve(b) : reject(new Error('Cannot export this image.')), type, 0.95);
  });
}

// Only the sample lettering is drawn here. It passes through the same OCR and
// translation pipeline as an uploaded book.
export async function sampleFile(image) {
  await Promise.all([image.decode(), ready]);
  const canvas = document.createElement('canvas');
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#131313';
  ctx.font = '700 84px Comic';
  ctx.fillText("LET'S GO!", canvas.width * .72, canvas.height * .22);
  ctx.font = '700 71px Comic';
  ctx.fillText("I'M READY!", canvas.width * .248, canvas.height * .695);
  return new File([await toBlob(canvas)], 'Adventure.png', {type:'image/png'});
}

function wrap(ctx, text, width) {
  const rows = [];
  for (const paragraph of text.trim().split(/\r?\n/)) {
    let row = '';
    for (const word of paragraph.trim().split(/\s+/)) {
      // Measure complete words, preserving Sinhala conjuncts and vowel marks.
      if (ctx.measureText(word).width > width) return null;
      const next = row ? row + ' ' + word : word;
      if (ctx.measureText(next).width > width) {
        rows.push(row);
        row = word;
      } else {
        row = next;
      }
    }
    rows.push(row);
  }
  return rows;
}

function lettering(ctx, block) {
  const { x, y, w, h, color, sinhala } = block;
  const lineSpacing = 1.42;
  let low = .1, high = Math.min(h, block.lineHeight * 1.04);
  let fit;
  for (let i = 0; i < 12; i++) {
    const size = (low + high) / 2;
    ctx.font = `700 ${size}px Sinhala, DM, sans-serif`;
    const rows = wrap(ctx, sinhala, w * .99);
    if (rows && size * (1.1 + (rows.length - 1) * lineSpacing) <= h) {
      low = size;
      fit = rows;
    } else high = size;
  }
  if (!fit) return;
  ctx.font = `700 ${low}px Sinhala, DM, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = color[0] * .299 + color[1] * .587 + color[2] * .114 > 136 ? '#151515' : '#fff';
  const middle = y + h / 2;
  const metrics = ctx.measureText('සිංහල');
  const offset = (metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2;
  fit.forEach((line, i) => {
    ctx.fillText(line, x + w/2, middle + offset + (i - (fit.length-1)/2) * low * lineSpacing);
  });
}

export function paint(canvas, image, blocks) {
  if (canvas.width !== image.width || canvas.height !== image.height) {
    canvas.width = image.width;
    canvas.height = image.height;
  }
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const active = blocks.filter(b => b.sinhala?.trim());
  for (const b of active) {
    ctx.fillStyle = `rgb(${b.color.join(',')})`;
    const pad = b.masks ? Math.ceil(b.lineHeight * .065) : 0;
    const masks = b.masks ?? [[b.x, b.y, b.w, b.h]];
    for (const [x,y,w,h] of masks) {
      ctx.fillRect(x-pad, y-pad, w+2*pad, h+2*pad);
    }
  }
  for (const b of active) lettering(ctx, b);
}

let pdfReady;
function loadPdf() {
  return pdfReady ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('./jspdf.js', import.meta.url).href;
    script.onload = () => resolve(window.jspdf.jsPDF);
    script.onerror = () => {
      pdfReady = null;
      reject(new Error('PDF export is unavailable. Please restart Katha.'));
    };
    document.head.append(script);
  });
}

export async function exportBook(pages, index, format, signal, update) {
  if (format === 'txt') {
    const text = pages.map((page, i) => `Page ${i+1}\n` + page.blocks.map(b =>
      `${b.english}\n${b.sinhala}`).join('\n\n')).join('\n\n');
    return new Blob(['\ufeff',text], {type:'text/plain;charset=utf-8'});
  }
  const canvas = document.createElement('canvas');
  if (format !== 'pdf') {
    const image = await createImageBitmap(pages[index].blob);
    paint(canvas, image, pages[index].blocks);
    image.close();
    return toBlob(canvas, format === 'png' ? 'image/png' : 'image/jpeg');
  }
  const PDF = await loadPdf();
  let pdf;
  for (const [i, page] of pages.entries()) {
    signal.throwIfAborted();
    update(i);
    const image = await createImageBitmap(page.blob);
    paint(canvas, image, page.blocks);
    image.close();
    const {width, height} = canvas;
    const orientation = width > height ? 'landscape' : 'portrait';
    const size = [width * 0.5, height * 0.5];
    if (!pdf) pdf = new PDF({orientation, unit:'pt', format:size});
    else pdf.addPage(size, orientation);
    const jpeg = await toBlob(canvas, 'image/jpeg');
    pdf.addImage(new Uint8Array(await jpeg.arrayBuffer()), 'JPEG', 0, 0, ...size, 'page' + i);
  }
  return pdf.output('blob');
}
