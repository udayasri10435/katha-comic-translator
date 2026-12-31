import { createBackend } from './backend.js';
import { sampleFile, exportBook, ready } from './render.js';
import { Editor } from './editor.js';
import { setupLinks } from './links.js';

const $ = key => document.getElementById(key);
let language = localStorage.getItem('katha-language') === 'si' ? 'si' : 'en';
const t = (en, si) => language === 'si' ? si : en;
let job = null;
let book = null;
let editor;

function localize(parent) {
  for (const el of parent.querySelectorAll('[data-si]')) {
    el.dataset.en ??= el.textContent;
    el.textContent = t(el.dataset.en, el.dataset.si);
  }
}

function setLanguage(lang) {
  language = lang;
  document.documentElement.lang = lang;
  localStorage.setItem('katha-language', lang);
  localize(document);
  for (const button of document.querySelectorAll('[data-lang]')) {
    button.setAttribute('aria-pressed', button.dataset.lang === lang);
  }
  editor?.refreshLanguage();
}

function closeMenus() {
  for (const button of document.querySelectorAll('.menu-button')) {
    $(button.getAttribute('aria-controls')).hidden = true;
    button.setAttribute('aria-expanded', false);
  }
}
document.addEventListener('click', e => {
  const button = e.target.closest('.menu-button');
  const wasOpen = button?.getAttribute('aria-expanded') === 'true';
  closeMenus();
  if (button && !wasOpen) {
    $(button.getAttribute('aria-controls')).hidden = false;
    button.setAttribute('aria-expanded', true);
  }
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenus(); });
document.querySelectorAll('[data-lang]').forEach(b => b.onclick = () => setLanguage(b.dataset.lang));
setLanguage(language);

$('help').onclick = () => $('guide').showModal();
document.querySelectorAll('.exit').forEach(b => b.onclick = () => b.closest('dialog').close());
for (const dialog of document.querySelectorAll('dialog:not(#busy)')) {
  dialog.addEventListener('click', e => {
    if (e.target === dialog && !dialog.matches(':hover')) dialog.close();
  });
}

function message(title, content, ask = false) {
  $('message-title').textContent = title;
  $('message-text').textContent = content;
  $('confirm').hidden = !ask;
  $('message').showModal();
}
function report(error) {
  if (error.name === 'AbortError') return;
  message(t('Something went wrong', 'දෝෂයක් ඇති විය'), error.message);
}

const backend = createBackend(t, progress);
const { readPages, read, translate } = backend;

function progress(title, detail, amount) {
  $('stage').textContent = title;
  $('detail').textContent = detail;
  if (amount == null) $('progress').removeAttribute('value');
  else $('progress').value = amount;
}
function startJob(title, description) {
  job = new AbortController();
  progress(title, description);
  $('busy').showModal();
  return job.signal;
}
function stopJob() {
  job = null;
  $('busy').close();
}
$('cancel').onclick = () => job?.abort();
$('busy').oncancel = e => { e.preventDefault(); job?.abort(); };

async function openBook(files) {
  if (job || book) return;
  const signal = startJob(t('Opening comic', 'විවෘත කරමින්'), files?.[0]?.name || 'Adventure.png');
  const pages = [];
  let error;
  try {
    if (!files) files = [await sampleFile($('art'))];
    if (files.length > 200) throw new Error(t('Select up to 200 pages at a time.', 'වරකට පිටු 200 දක්වා තෝරන්න.'));
    for (const [i, file] of files.entries()) {
      if (file.size > 100 * 1024 * 1024) {
        throw new Error(t('Maximum file size is 100 MB.', 'උපරිම ගොනු ප්‍රමාණය 100 MB.'));
      }
      let pos = 0;
      progress(t('Opening comic', 'විවෘත කරමින්'), file.name, i/files.length);
      for await (const {blob, count} of readPages(file, 200 - pages.length, signal)) {
        const label = file.name + ' · ' + t('Page ', 'පිටුව ') + (pos+1) + ' / ' + count;
        progress(t('Reading dialogue', 'දෙබස් හඳුනාගනිමින්'), label, (i + (pos+.2)/count) / files.length);
        const blocks = await read(blob, signal);
        progress(t('Translating to Sinhala', 'සිංහලට පරිවර්තනය කරමින්'), label, (i + (pos+.55)/count) / files.length);
        const lines = await translate(blocks.map(b => b.english), signal, {batch: true});
        blocks.forEach((b, j) => {
          b.readings = lines[j];
          b.sinhala = b.readings[0] || '';
          b.lastEnglish = b.english;
        });
        signal.throwIfAborted();
        pages.push({blob, blocks});
        pos++;
      }
    }
    if (!pages.length) throw new Error(t('No readable pages.', 'කියවිය හැකි පිටු නොමැත.'));
  } catch (e) {
    error = e;
  } finally {
    stopJob();
  }
  if (pages.length) {
    book = {pages, name:files[0].name.replace(/\.[^.]+$/, '') || 'ASHEMU KATHA'};
    $('home').hidden = true;
    $('work').hidden = false;
    window.scrollTo(0,0);
    await ready;
    await editor.open(pages);
  }
  if (error && pages.length) {
    const reason = error.name === 'AbortError' ? t('Cancelled.', 'අවලංගු කරන ලදී.') : error.message;
    message(t('Part of the comic is ready', 'පිටු කිහිපයක් සූදානම්'),
      reason + ' ' + t(`Kept ${pages.length} completed page(s).`, `සම්පූර්ණ කළ පිටු ගණන ${pages.length}.`));
  } else if (error) report(error);
  else if (backend.warning) message(t('Review the dialogue', 'දෙබස් පරීක්ෂා කරන්න'), backend.warning);
  backend.resetBatch?.();
}

$('files').onchange = e => {
  const files = Array.from(e.target.files);
  e.target.value = '';
  if (files.length) openBook(files).catch(report);
};
$('dropzone').onclick = e => {
  if (e.target !== $('files') && !e.target.closest('#from-link')) $('files').click();
};
setupLinks({t, openBook: files => openBook(files).catch(report)});
$('sample').onclick = () => openBook().catch(report);
window.addEventListener('dragover', e => {
  e.preventDefault();
  if (!book && !job && !document.querySelector('dialog[open]')) $('dropzone').classList.add('over');
});
window.addEventListener('dragleave', e => {
  if (!e.relatedTarget) $('dropzone').classList.remove('over');
});
window.addEventListener('drop', e => {
  e.preventDefault();
  $('dropzone').classList.remove('over');
  if (e.dataTransfer.files.length && !document.querySelector('dialog[open]')) openBook(Array.from(e.dataTransfer.files)).catch(report);
});

async function retranslate(texts) {
  const signal = startJob(t('Translating to Sinhala', 'සිංහලට පරිවර්තනය කරමින්'), texts[0].slice(0, 90));
  try {
    return await translate(texts, signal);
  } finally {
    stopJob();
  }
}

editor = new Editor({t, localize, translate: retranslate, report});
async function translateBlanks() {
  if (!book || job) return;
  const title = t('Translating to Sinhala', 'සිංහලට පරිවර්තනය කරමින්');
  const signal = startJob(title, book.name);
  let remaining;
  try {
    remaining = await editor.fillBlanks(async (texts, offset, total) => {
      progress(title, `${offset + 1}–${offset + texts.length} / ${total}`, offset / total);
      const results = await translate(texts, signal);
      signal.throwIfAborted();
      return results;
    });
  } finally {
    stopJob();
  }
  if (remaining) message(t('Review the dialogue', 'දෙබස් පරීක්ෂා කරන්න'),
    t('Some lines are still blank. Check the English or enter the Sinhala text yourself.',
      'සමහර පේළි තවමත් හිස්. ඉංග්‍රීසි දෙබස් පරීක්ෂා කරන්න හෝ සිංහල දෙබස් ඇතුළත් කරන්න.'));
}
$('fill-blanks').onclick = () => translateBlanks().catch(report);
$('restart').onclick = () => message(t('Start a new comic?', 'නව කොමික් එකක් අරඹන්නද?'),
  t('Download your work first. Starting over will clear these pages and edits.', 'වත්මන් කාර්යය බාගන්න. නැවත ආරම්භ කිරීමෙන් මෙම පිටු සහ සංස්කරණ ඉවත් වේ.'), true);
document.querySelector('.brand').onclick = e => {
  e.preventDefault();
  if (book) $('restart').click();
};
$('confirm').onclick = () => {
  $('message').close();
  editor.close();
  book = null;
  $('home').hidden = false;
  $('work').hidden = true;
  window.scrollTo(0,0);
};
window.addEventListener('beforeunload', e => {
  if (editor.dirty) { e.preventDefault(); e.returnValue = ''; }
});

async function download(format) {
  if (!book || job) return;
  const signal = startJob(t('Preparing download', 'බාගැනීමට සූදානම් කරමින්'), book.name);
  const {pages, name} = book;
  const index = editor.index;
  try {
    const blob = await exportBook(pages, index, format, signal, i => {
      progress(t('Preparing PDF','PDF සූදානම් කරමින්'), `${i+1} / ${pages.length}`, i/pages.length);
    });
    signal.throwIfAborted();
    const link = document.createElement('a');
    const pageNumber = pages.length > 1 && ['jpg','png'].includes(format) ? '-' + (index+1) : '';
    link.download = name + '-Sinhala' + pageNumber + '.' + format;
    link.href = URL.createObjectURL(blob);
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60000);
    if (format === 'pdf' || (pages.length === 1 && format !== 'txt')) editor.dirty = false;
  } finally {
    stopJob();
  }
}
document.querySelectorAll('[data-format]').forEach(b => {
  b.onclick = () => download(b.dataset.format).catch(report);
});
