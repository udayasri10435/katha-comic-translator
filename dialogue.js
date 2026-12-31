// The web model can omit a trailing time constraint. Only move it when
// it applies to a single action, never across a second clause or a quote.
function clarifyTime(source) {
  const match = source.match(/^(I|we|you|they|he|she|it) ((?:must|should|will|can|need to|have to|has to) [a-z0-9' -]+) ((?:before|after) (?:dawn|sunrise|noon|sunset|dusk|midnight))$/i);
  if (!match || /\b(and|or|but|that|who|if|when|while|because|until|before|after|unless)\b/i.test(match[2])) return source;
  const [,subject,action,time] = match;
  return time.toLowerCase() + ', ' + (subject.toLowerCase() === 'i' ? 'I' : subject.toLowerCase()) + ' ' + action;
}

// Prepare the lettering on a copy, so the editor keeps the exact OCR text.
export function passages(text, {phrases, contractions, acronyms, rules}) {
  const clean = text.normalize('NFKC').trim().replace(/\s+/g,' ')
    .replace(/[’‘´ʼ]/g,"'").replace(/ *' *(?=(?:ll|re|ve|m|d|s|t)\b)/gi,"'")
    .replace(/\b[1l]'(?=m\b|ve\b|ll\b|d\b)/gi,"I'")
    .replace(/\b(I|YOU|THEY|WE) (M|RE|VE|LL)\b/g,"$1'$2")
    .replace(/\b(HE|SHE|IT|WHAT|WHO|HOW|WHERE|THAT|THERE|LET) S\b/g,"$1'S")
    .replace(/\bD0N/gi,'DON').replace(/\b(CAN|DON|DIDN|DOESN|WON|COULDN|WOULDN|ISN) T\b/g,"$1'T")
    .replace(/ +([,?!.])/g,'$1').replace(/([!?,])(?=[a-z])/gi,'$1 ')
    // OCR often joins two sentences. Limit repairs to common dialogue
    // openings so decimals, initials and file extensions stay intact.
    .replace(/([a-z]{2}\.|\.\.\.)(?=(?:I|we|you|they|he|she|it|let|don|what|why|how|where|wait|stop|help|no|yes)\b)/gi,'$1 ')
    .replace(/\b[a-z]+\b/gi,(word, offset, value)=>{
      const key = word.toLowerCase();
      if (key === 'lets' && /[a-z] $/i.test(value.slice(0,offset))) return word;
      if (key === 'cant' && /\b(the|a) $/i.test(value.slice(0,offset))) return word;
      return Object.hasOwn(contractions,key) ? contractions[key] : word;
    });
  const parts = [];
  let from = 0;
  for (const m of clean.matchAll(/([.?!]+)(["'”)]*)(?:\s+|$)/g)) {
    const end = m.index + m[0].length;
    if (m[1] === '.' && end < clean.length &&
      /\b(dr|mr|mrs|ms|prof|capt|sgt|gen|lt|col|rev|st|vs|e\.g|i\.e|[a-z])$/i.test(clean.slice(from,m.index))) continue;
    parts.push(clean.slice(from,end).trim());
    from = end;
  }
  if (from < clean.length) parts.push(clean.slice(from));
  return parts.flatMap(part => part.split(/(?<=^(?:hey|oh no|look out|watch out|hurry up|phew|yeah|oops),) /i))
    .map(part => {
      const [,prefix,body,ending,suffix] = part.match(/^(["“'(]*)(.*?)([.!?,]*)(["”')]*)$/);
      const key = body.toLowerCase().replace(/^(no|yes|help|wow|hey|ouch)(.)\2+$/, (s,stem,c)=>stem.endsWith(c) ? stem : s);
      const letter = value => prefix + (ending ? value.replace(/[ .!?,…]+$/,'') : value) + ending + suffix;
      if (!/[a-z]/i.test(body)) return {options:[part]};
      if (Object.hasOwn(phrases,key)) return {options:phrases[key].map(letter)};
      let source = body.replace(/\b[A-Z]{2,}\b/g, word=>acronyms.includes(word) ? word : word.toLowerCase());
      for (const [rule,replacement] of rules) {
        source = source.replace(new RegExp('(?<!\\w)' + rule + '\\b','gi'), replacement);
      }
      if (!ending.includes('?')) source = clarifyTime(source);
      source = source[0].toUpperCase() + source.slice(1);
      return {source:source+(ending.includes('?') ? '?' : ending.slice(0,1)),letter};
    });
}

// The model sometimes drops "station" and locates the speaker on or beside a
// train. Keep unambiguous location phrases separate from references to a train.
function cleanSinhala(source, output) {
  let text = output.normalize('NFC').trim().replace(/\s+([.,!?])/g,'$1')
    .replaceAll('පුලුවන්','පුළුවන්').replaceAll('හොද','හොඳ')
    .replaceAll('බැසයන්න','බැස යන්න');
  if (/\bat (?:the |a )?(?:train|railway) station\b/i.test(source) &&
      source.match(/\b(?:train|railway)\b/gi)?.length === 1 &&
      !/(?:ස්ථාන|නැවතු|ස්ටේෂ|පොළ|පොල)/.test(text)) {
    text = text.replace(/(^|\s)(?:කෝච්චිය|දුම්රිය)(?: ළඟ|ේ)(?=\s|[.,!?]|$)/,'$1දුම්රිය ස්ථානයේ');
  }
  return text;
}

export function combine(parts, translations) {
  const choices = parts.map(p=>p.options ||
    (translations.get(p.source) || []).map(value=>p.letter(cleanSinhala(p.source,value))));
  if (!choices.length || choices.some(c=>!c[0])) return [];
  const best = choices.map(c=>c[0]);
  const results = new Set([best.join(' ')]);
  for (const [index,options] of choices.entries()) {
    for (const alternative of options.slice(1)) {
      const copy = best.slice();
      copy[index] = alternative;
      results.add(copy.join(' '));
      if (results.size === 3) return [...results];
    }
  }
  return [...results];
}
