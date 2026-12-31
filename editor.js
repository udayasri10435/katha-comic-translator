import { clamp, paint } from './render.js';

const $ = key => document.getElementById(key);
const needsTranslation = block => block.english.trim() && !block.sinhala.trim();

export class Editor {
  constructor(options) {
    Object.assign(this, options);
    this.close();
    $('prev').onclick = () => this.show(this.index - 1);
    $('next').onclick = () => this.show(this.index + 1);
    $('page-list').onchange = e => this.show(Number(e.target.value));
    $('original').onclick = () => this.view(false);
    $('translated').onclick = () => this.view(true);
    $('fit').onclick = () => this.zoom(1);
    $('smaller').onclick = () => this.zoom(this.factor - .25);
    $('larger').onclick = () => this.zoom(this.factor + .25);
    $('add').onclick = () => this.drawing(!this.adding);
    $('regions').onpointerdown = e => this.beginDrag(e);
    $('regions').onpointermove = e => this.dragTo(e);
    $('regions').onlostpointercapture = () => this.endDrag();
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && this.pages.length) {
        this.drawing(false);
        this.select(null);
      }
    });
    new ResizeObserver(() => this.zoom(this.factor)).observe(document.querySelector('.preview'));
  }

  close() {
    this.version = (this.version || 0) + 1;
    this.pages = [];
    this.blocks = [];
    this.image?.close();
    this.image = null;
    this.factor = 1;
    this.index = 0;
    this.dirty = false;
    this.selected = null;
    this.drag = null;
    $('cards').replaceChildren();
    $('regions').replaceChildren();
    $('page').width = 1;
  }

  async open(pages) {
    this.close();
    this.pages = pages;
    this.refreshLanguage();
    await this.show(0);
  }

  refreshLanguage() {
    if (!this.pages.length) return;
    $('page-list').replaceChildren(...this.pages.map((_,i) =>
      new Option(this.t('Page ', 'පිටුව ') + (i+1) + ' / ' + this.pages.length, i)));
    $('page-list').value = this.index;
    this.drawing(false);
  }

  async show(index) {
    if (!this.pages[index]) return;
    const version = ++this.version;
    const image = await createImageBitmap(this.pages[index].blob);
    if (version !== this.version) { image.close(); return; }
    this.index = index;
    this.image?.close();
    this.image = image;
    this.blocks = this.pages[index].blocks;
    this.selected = null;
    $('page-list').value = index;
    $('prev').disabled = index === 0;
    $('next').disabled = index === this.pages.length - 1;
    this.view(true);
    this.build();
    this.zoom(1);
    document.querySelector('.preview').scrollTo(0,0);
    $('cards').scrollTo(0,0);
  }

  view(translated) {
    this.translated = translated;
    $('original').setAttribute('aria-pressed', !translated);
    $('translated').setAttribute('aria-pressed', translated);
    $('regions').hidden = !translated;
    if (!translated) this.drawing(false);
    this.redraw();
  }

  redraw() {
    if (this.image) paint($('page'), this.image, this.translated ? this.blocks : []);
  }

  refreshBlanks() {
    let count = 0;
    for (const {blocks} of this.pages) {
      for (const block of blocks) if (needsTranslation(block)) count++;
    }
    $('fill-blanks').hidden = count === 0;
    $('blank-count').textContent = '(' + count + ')';
    return count;
  }

  async fillBlanks(translate) {
    const missing = this.pages.flatMap(page => page.blocks.filter(needsTranslation));
    let filled = 0;
    try {
      // Keep completed groups on cancellation. Eight 5,000-character fields
      // also fit within the desktop translator's 40,000-character limit.
      for (let i = 0; i < missing.length; i += 8) {
        const group = missing.slice(i, i + 8);
        const texts = group.map(block => block.english);
        const results = await translate(texts, i, missing.length);
        group.forEach((block, j) => {
          const choices = results[j];
          if (!choices?.[0]?.trim() || block.english !== texts[j] || !needsTranslation(block)) return;
          block.readings = choices;
          block.sinhala = choices[0];
          block.lastEnglish = texts[j];
          filled++;
        });
      }
    } finally {
      if (filled) {
        this.dirty = true;
        this.build();
        this.view(true);
      }
    }
    return this.refreshBlanks();
  }

  zoom(factor) {
    if (!this.image) return;
    this.factor = clamp(factor, .5, 5);
    const el = document.querySelector('.preview');
    const pad = 2 * parseFloat(getComputedStyle(el).paddingLeft);
    const scale = Math.min((el.clientWidth - pad)/this.image.width,
      (el.clientHeight - pad)/this.image.height);
    $('sheet').style.width = Math.max(1, this.image.width * scale * this.factor) + 'px';
    $('fit').textContent = Math.round(this.factor * 100) + '%';
    $('larger').disabled = this.factor >= 5;
    $('smaller').disabled = this.factor <= .5;
  }

  drawing(on) {
    this.adding = on;
    if (on) { this.select(null); this.view(true); }
    $('add').setAttribute('aria-pressed', on);
    $('regions').classList.toggle('drawing', on);
    $('hint').textContent = on
      ? this.t('Draw a rectangle around the English text on the page. Then type the dialogue below.',
          'පිටුවේ ඉංග්‍රීසි දෙබස් වටා කොටුවක් ඇඳ පහත දෙබස් ඇතුළත් කරන්න.')
      : this.blocks.length
      ? this.t('Edit the text below. Select a bubble on the page to move or resize it.',
          'දෙබස් මෙහි සංස්කරණය කරන්න. ප්‍රමාණය හෝ පිහිටීම වෙනස් කිරීමට පිටුවේ බුබුළ තෝරන්න.')
      : this.t('No English dialogue found. Use Add bubble to enter text manually.',
          'ඉංග්‍රීසි දෙබස් හමු නොවීය. බුබුළක් එක් කර දෙබස් ඇතුළු කරන්න.');
  }

  select(block, scroll = false) {
    this.selected = block;
    const index = this.blocks.indexOf(block);
    for (const stack of [$('cards'), $('regions')]) {
      Array.from(stack.children).forEach((el, i) => el.classList.toggle('active', index === i));
    }
    if (scroll && index >= 0) {
      const card = $('cards').children[index];
      if (card) $('cards').scrollTop = card.offsetTop - $('cards').firstElementChild.offsetTop;
    }
  }

  build() {
    this.drawing(false);
    $('regions').replaceChildren();
    $('cards').replaceChildren();
    this.blocks.forEach((block, i) => {
      const region = document.createElement('button');
      region.className = 'region';
      region.setAttribute('aria-label', `${i+1}. ${block.english}`);
      const handle = document.createElement('span');
      handle.className = 'handle';
      region.append(handle);
      this.place(region, block);
      region.onfocus = () => this.select(block, true);
      region.onclick = () => this.select(block, true);
      $('regions').append(region);

      const card = $('card-template').content.firstElementChild.cloneNode(true);
      this.localize(card);
      card.querySelector('.number').textContent = i+1;
      card.querySelector('.warning').hidden = block.score >= .83 && !!block.sinhala;
      const source = card.querySelector('.source');
      const target = card.querySelector('.target');
      const button = card.querySelector('.retranslate');
      const choices = card.querySelector('.readings');
      source.value = block.english;
      target.id = 'si-' + i;
      card.querySelector('.target-label').htmlFor = target.id;
      target.value = block.sinhala;
      const update = () => {
        button.disabled = !block.english.trim();
        const changed = block.english !== block.lastEnglish;
        button.classList.toggle('changed', changed);
        choices.hidden = changed || !(block.readings?.length > 1);
        if (choices.hidden) choices.open = false;
      };
      const setTranslation = text => {
        block.sinhala = text;
        this.refreshBlanks();
        if (target.value !== text) target.value = text;
        for (const choice of choices.querySelectorAll('button')) {
          choice.setAttribute('aria-pressed', choice.textContent === text);
        }
        this.dirty = true;
        this.view(true);
      };
      const showChoices = () => {
        const list = choices.querySelector('div');
        list.replaceChildren();
        for (const text of block.readings ?? []) {
          const choice = document.createElement('button');
          choice.textContent = text;
          choice.setAttribute('aria-pressed', text === block.sinhala);
          choice.onclick = () => {
            setTranslation(text);
            choices.open = false;
            choices.querySelector('summary').focus();
          };
          list.append(choice);
        }
      };
      showChoices();
      update();
      source.oninput = () => {
        block.english = source.value;
        this.refreshBlanks();
        region.setAttribute('aria-label', `${i+1}. ${block.english}`);
        this.dirty = true;
        update();
      };
      target.oninput = () => setTranslation(target.value);
      button.onclick = async () => {
        const version = this.version;
        button.disabled = source.disabled = target.disabled = true;
        choices.open = false;
        choices.hidden = true;
        try {
          const [readings] = await this.translate([block.english]);
          if (this.version !== version || !card.isConnected) return;
          if (!readings[0]) throw new Error(this.t('Try a different English phrase.', 'වෙනත් ඉංග්‍රීසි වාක්‍යයක් උත්සාහ කරන්න.'));
          block.readings = readings;
          block.lastEnglish = block.english;
          setTranslation(readings[0]);
          showChoices();
          card.querySelector('.warning').hidden = true;
        } catch (error) {
          this.report(error);
        } finally {
          source.disabled = target.disabled = false;
          update();
        }
      };
      card.querySelector('.remove').onclick = e => {
        e.stopPropagation();
        this.blocks.splice(i,1);
        this.dirty = true;
        this.selected = null;
        this.build();
        this.redraw();
      };
      card.onclick = () => this.select(block);
      card.addEventListener('focusin', () => this.select(block));
      $('cards').append(card);
    });
    this.refreshBlanks();
    this.select(this.selected);
  }

  place(el, b) {
    const w = this.image.width / 100, h = this.image.height / 100;
    Object.assign(el.style, {left:b.x/w+'%', top:b.y/h+'%', width:b.w/w+'%', height:b.h/h+'%'});
  }

  point(e) {
    const rect = $('regions').getBoundingClientRect();
    const {width, height} = this.image;
    return {x:clamp(Math.round((e.clientX - rect.left) * width/rect.width), 0, width),
            y:clamp(Math.round((e.clientY - rect.top) * height/rect.height), 0, height)};
  }

  beginDrag(e) {
    if (!e.isPrimary || e.button !== 0 || !this.image) return;
    let el = e.target.closest('.region');
    let block, action;
    if (this.adding) {
      action = 'draw';
      el = document.createElement('div');
      el.className = 'region draft';
      $('regions').append(el);
      block = {...this.point(e), w:0, h:0, english:'', lastEnglish:'', sinhala:'', score:1, color:[255,255,255]};
      this.place(el, block);
    } else {
      if (!el) { this.select(null); return; }
      block = this.blocks[Array.from($('regions').children).indexOf(el)];
      this.select(block, true);
      action = e.target.classList.contains('handle') ? 'resize' : 'move';
    }
    this.drag = {el, block, action, start:this.point(e), original:{...block}};
    $('regions').setPointerCapture(e.pointerId);
    e.preventDefault();
  }

  dragTo(e) {
    if (!this.drag || !e.isPrimary) return;
    const {el, block:b, action, start, original} = this.drag;
    const {width, height} = this.image;
    const p = this.point(e), dx = p.x - start.x, dy = p.y - start.y;
    if (action === 'draw') {
      Object.assign(b, {x:Math.min(p.x,start.x), y:Math.min(p.y,start.y), w:Math.abs(dx), h:Math.abs(dy)});
    } else {
      if (action === 'resize') {
        b.w = clamp(original.w+dx, 12, width-b.x);
        b.h = clamp(original.h+dy, 12, height-b.y);
        b.lineHeight = b.h;
      } else {
        b.x = clamp(original.x+dx, 0, width-b.w);
        b.y = clamp(original.y+dy, 0, height-b.h);
      }
      // A user-adjusted rectangle specifies both the erase area and the type area.
      b.masks = null;
      this.dirty = true;
      this.redraw();
    }
    this.place(el,b);
  }

  endDrag() {
    if (!this.drag) return;
    const {action, block:b, el} = this.drag;
    this.drag = null;
    if (action !== 'draw') return;
    el.remove();
    if (b.w < 12 || b.h < 12) return;
    b.lineHeight = b.h;
    this.blocks.push(b);
    this.dirty = true;
    this.build();
    this.select(b,true);
    $('cards').lastElementChild.querySelector('.source').focus();
  }
}
