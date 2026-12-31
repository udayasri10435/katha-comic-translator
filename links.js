const MB = 1024 * 1024;
const maxImages = 50;
const types = new Map([
  ['image/jpeg','jpg'], ['image/png','png'], ['image/webp','webp'], ['image/avif','avif'],
  ['image/gif','gif'], ['image/bmp','bmp'], ['application/pdf','pdf']
]);

// All network access is from the user's browser, without cookies or a relay.
export function linkURL(value, base) {
  if (!value?.trim()) return null;
  try {
    let input = value.trim();
    if (!base && !/^[a-z][\w+.-]*:/i.test(input)) input = 'https://' + input.replace(/^\/\//,'');
    const url = new URL(input, base);
    const host = url.hostname.toLowerCase().replace(/\.$/,'');
    if (url.username || url.password || url.protocol !== 'https:' || !host.includes('.') ||
        /(?:^|\.)(?:localhost|local|internal)$/.test(host) || /^[\d.]+$/.test(host)) return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

function largest(set, base) {
  // Width (w) and density (x) descriptors are relative within a single srcset.
  const candidates = [];
  if (set.trim().startsWith('data:')) return;
  for (const entry of set.split(',')) {
    const [src, descriptor = ''] = entry.trim().split(/\s+/);
    const url = linkURL(src, base);
    if (url) candidates.push({url, size:parseFloat(descriptor) || 1});
  }
  return candidates.sort((a,b)=>b.size-a.size)[0]?.url;
}

export function imageLinks(root, page) {
  const base = linkURL(root.querySelector('base[href]')?.getAttribute('href'), page) || page;
  const images = new Set();
  for (const img of root.querySelectorAll('img')) {
    const attr = name => img.getAttribute(name);
    const width = parseInt(attr('width')), height = parseInt(attr('height'));
    if (width < 64 || height < 64) continue;
    const source = img.closest('picture')?.querySelector('source[srcset],source[data-srcset]');
    const url = largest(attr('data-srcset') || '', base) ||
      ['data-original','data-lazy-src','data-src','data-url'].map(name=>linkURL(attr(name), base)).find(Boolean) ||
      largest(source?.getAttribute('data-srcset') || source?.getAttribute('srcset') || attr('srcset') || '', base) ||
      linkURL(attr('src'), base);
    if (!url || /\.(?:svg|ico|pdf)$/i.test(new URL(url).pathname)) continue;
    images.add(url);
    if (images.size > maxImages) break;
  }
  return [...images];
}

export async function download(url, signal, budget, nested = false) {
  const stop = AbortSignal.any([signal, AbortSignal.timeout(nested ? 15000 : 45000)]);
  const response = await fetch(url, {
    mode:'cors', credentials:'omit', referrerPolicy:'no-referrer', signal:stop
  });
  const finalURL = linkURL(response.url || url);
  const type = (response.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  const html = !nested && ['text/html','application/xhtml+xml'].includes(type);
  let ext = types.get(type);
  if (!type || type === 'application/octet-stream') {
    ext = finalURL && new URL(finalURL).pathname.match(/\.(jpe?g|png|webp|avif|gif|bmp|pdf)$/i)?.[1].toLowerCase();
    if (ext === 'jpeg') ext = 'jpg';
  }
  const max = (html ? 3 : nested ? 20 : 100)*MB;
  const reader = response.body?.getReader();
  if (!reader) throw new Error('empty');
  try {
    if (!response.ok || !finalURL) throw new Error('unavailable');
    if (!html && (!ext || (nested && ext === 'pdf'))) throw new Error('unsupported');
    if (Number(response.headers.get('Content-Length')) > Math.min(max,budget.remaining)) throw new Error('limit');
    const chunks = [];
    let bytes = 0;
    while (true) {
      const {value, done} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      budget.remaining -= value.byteLength;
      if (bytes > max || budget.remaining < 0) throw new Error('limit');
      chunks.push(value);
    }
    if (!bytes) throw new Error('empty');
    if (html) return {html:await new Blob(chunks).text(), url:finalURL};
    const name = new URL(finalURL).pathname.split('/').at(-1).replace(/\.\w+$/,'')
      .replace(/[^\p{L}\p{N} _-]/gu,'').slice(0,72) || 'Comic';
    const mime = [...types].find(([,suffix])=>suffix===ext)[0];
    return {file:new File(chunks, name+'.'+ext, {type:mime})};
  } finally {
    await reader.cancel().catch(()=>{});
  }
}

async function preview(file, nested = false) {
  if (file.type === 'application/pdf') return {file};
  const bitmap = await createImageBitmap(file);
  try {
    if (nested && (Math.min(bitmap.width,bitmap.height) < 64 || Math.max(bitmap.width,bitmap.height) < 180)) return;
    const scale = Math.min(1, 320/Math.max(bitmap.width,bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(scale*bitmap.width));
    canvas.height = Math.max(1, Math.round(scale*bitmap.height));
    canvas.getContext('2d').drawImage(bitmap,0,0,canvas.width,canvas.height);
    return {file, canvas};
  } finally { bitmap.close(); }
}

export async function collectImages(urls, signal, budget, update, makePreview = preview) {
  const results = [];
  let next = 0, finished = 0;
  async function worker() {
    while (next < urls.length && budget.remaining > 0) {
      signal.throwIfAborted();
      const index = next++;
      try {
        const {file} = await download(urls[index],signal,budget,true);
        results[index] = await makePreview(file,true);
      } catch {
        // A missing, invalid or blocked image should not discard the rest of the comic.
        signal.throwIfAborted();
      }
      signal.throwIfAborted();
      update(++finished);
    }
  }
  await Promise.all(Array.from({length:Math.min(3,urls.length)},worker));
  return results.filter(Boolean);
}

export function setupLinks({t,openBook}) {
  const $ = key => document.getElementById(key);
  const dialog = $('links'), address = $('link-address'), status = $('link-status');
  const previews = $('link-previews'), all = $('link-all');
  let pending, items = [];

  function reset() {
    pending?.abort();
    pending = null;
    items = [];
    previews.replaceChildren();
    $('find-images').disabled = false;
    $('link-results').hidden = $('link-fallback').hidden = true;
    $('example-link').hidden = false;
    status.textContent = '';
  }
  function selection() {
    const count = items.filter(item=>item.check.checked).length;
    $('link-translate').disabled = !count;
    $('link-count').textContent = '('+count+')';
    all.checked = count === items.length;
    all.indeterminate = !!count && !all.checked;
  }
  function show(found) {
    items = found;
    for (const [i, item] of items.entries()) {
      const label = document.createElement('label');
      const name = document.createElement('span');
      name.textContent = item.canvas ? t('Image ', 'රූපය ')+(i+1) : item.file.name;
      label.title = item.file.name;
      const check = item.check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = true;
      if (item.canvas) label.append(item.canvas);
      label.append(check,name);
      previews.append(label);
    }
    $('select-row').hidden = items.length < 2;
    $('link-results').hidden = false;
    selection();
  }
  async function find(event) {
    event.preventDefault();
    reset();
    const url = linkURL(address.value);
    if (!url) {
      status.textContent = t('Enter a public HTTPS website, image or PDF link.', 'පොදු HTTPS වෙබ් පිටුවක, රූපයක හෝ PDF ගොනුවක සබැඳිය ඇතුළත් කරන්න.');
      address.focus();
      return;
    }
    pending = new AbortController();
    const {signal} = pending;
    const budget = {remaining:100*MB};
    $('example-link').hidden = $('find-images').disabled = true;
    status.textContent = t('Opening link…','සබැඳිය විවෘත කරමින්…');
    // Offer a local copy while the request continues, even on a slow connection.
    const slow = setTimeout(() => {
      if (signal.aborted) return;
      status.textContent = t('Still waiting for the site. You can choose a saved copy now.',
        'තවමත් වෙබ් අඩවියෙන් ප්‍රතිචාරයක් ලැබී නැහැ. සුරැකි ගොනුවක් දැන් තෝරාගත හැකියි.');
      $('link-fallback').hidden = false;
    }, 8000);
    try {
      let result;
      try {
        result = await download(url,signal,budget);
      } catch (error) {
        if (signal.aborted || error.name !== 'TimeoutError' || budget.remaining !== 100*MB) throw error;
        status.textContent = t('The site is slow to respond. Trying again…','වෙබ් අඩවිය ප්‍රමාදයි. නැවත උත්සාහ කරමින්…');
        result = await download(url,signal,budget);
      }
      signal.throwIfAborted();
      clearTimeout(slow);
      $('link-fallback').hidden = true;
      let found, skipped = 0, truncated = false;
      if (result.file) {
        found = [await preview(result.file)];
      } else {
        // Template contents stay inert. Never attach remote nodes, scripts or styles to ASHEMU KATHA.
        const template = document.createElement('template');
        template.innerHTML = result.html;
        const urls = imageLinks(template.content,result.url);
        truncated = urls.length > maxImages;
        if (truncated) urls.length = maxImages;
        if (!urls.length) throw new Error('no-images');
        const progress = n => status.textContent = t('Checking images… ','රූප පරීක්ෂා කරමින්… ')+n+' / '+urls.length;
        progress(0);
        found = await collectImages(urls,signal,budget,progress);
        skipped = urls.length-found.length;
      }
      signal.throwIfAborted();
      if (!found.length) throw new Error('no-images');
      status.textContent = found[0].file.type === 'application/pdf' ?
        t('PDF ready. All pages will be translated.','PDF ගොනුව සූදානම්. සියලු පිටු පරිවර්තනය වේ.') :
        t('Choose images to translate in page order.','පිටුවේ අනුපිළිවෙළට පරිවර්තනය කිරීමට රූප තෝරන්න.');
      if (skipped) status.textContent += t(' Skipped '+skipped+' small or unavailable image(s).', ' මඟ හැරුණු කුඩා හෝ ලබාගත නොහැකි රූප ගණන '+skipped+'.');
      if (truncated) status.textContent += t(' Only the first 50 images were checked.', ' පළමු රූප 50 පමණක් පරීක්ෂා කරන ලදී.');
      show(found);
    } catch (error) {
      if (signal.aborted) return;
      status.textContent = error.name === 'TimeoutError' ?
        t('The site took too long to respond. Try again or use a saved copy.', 'වෙබ් අඩවිය ප්‍රතිචාර නොදක්වයි. නැවත උත්සාහ කරන්න හෝ සුරැකි ගොනුවක් තෝරන්න.') :
        error.message === 'limit' ?
        t('This link exceeds the size limit (3 MB for a web page, 100 MB for a file).','වෙබ් පිටුව 3 MB හෝ ගොනුව 100 MB සීමාව ඉක්මවයි.') :
        error.message === 'no-images' ?
        t('No readable images found. Try a direct image link.', 'කියවිය හැකි රූප හමු නොවීය. රූපයක සබැඳියක් උත්සාහ කරන්න.') :
        t('Couldn’t read this link. Check the address or try a direct image link.', 'සබැඳිය කියවිය නොහැක. ලිපිනය පරීක්ෂා කරන්න හෝ රූපයක සබැඳියක් උත්සාහ කරන්න.');
      $('link-fallback').hidden = false;
      $('example-link').hidden = false;
    } finally {
      clearTimeout(slow);
      if (!signal.aborted) {
        $('find-images').disabled = false;
        pending = null;
      }
    }
  }

  $('from-link').onclick = () => {
    reset();
    address.value = '';
    dialog.showModal();
  };
  dialog.onclose = reset;
  address.oninput = reset;
  $('link-form').onsubmit = find;
  $('example-link').onclick = () => {
    address.value = location.protocol === 'https:' ? new URL('./train.html',import.meta.url).href :
      'https://udayasri10435.github.io/katha-comic-translator/train.html';
    $('link-form').requestSubmit();
  };
  previews.onchange = selection;
  all.onchange = () => {
    for (const item of items) item.check.checked = all.checked;
    selection();
  };
  $('link-translate').onclick = () => {
    const selected = items.filter(item=>item.check.checked).map(item=>item.file);
    if (selected.length) {
      dialog.close();
      openBook(selected);
    }
  };
  $('link-files').onclick = () => {
    dialog.close();
    $('files').click();
  };
  window.addEventListener('paste', event => {
    if ($('home').hidden || document.querySelector('dialog[open]:not(#links)')) return;
    const files = Array.from(event.clipboardData?.files || []).filter(f=>types.has(f.type));
    if (!files.length) return;
    event.preventDefault();
    if (dialog.open) dialog.close();
    openBook(files);
  });
}
