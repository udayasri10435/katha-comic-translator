// Convert the detector probability map into horizontal text crops. The
// detector marks only the inside of a line, so restore its margins for CTC.
export function boxes(data, width, height, w, h) {
  const seen = new Uint8Array(data.length);
  const queue = new Int32Array(data.length);
  const result = [];
  for (let i = 0; i < data.length; i++) {
    if (seen[i] || data[i] < .3) continue;
    let count = 1, sum = 0, left = width, right = 0, top = height, bottom = 0;
    seen[i] = 1;
    queue[0] = i;
    for (let k = 0; k < count; k++) {
      const j = queue[k], x = j % width, y = Math.floor(j / width);
      sum += data[j];
      left = Math.min(x, left);
      right = Math.max(x, right);
      top = Math.min(y, top);
      bottom = Math.max(y, bottom);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (x+dx < 0 || x+dx >= width) continue;
          const n = j + dy*width + dx;
          if (n >= 0 && n < data.length && !seen[n] && data[n] >= .3) {
            seen[n] = 1;
            queue[count++] = n;
          }
        }
      }
    }
    if (count < 12 || sum/count < .55 || bottom-top < 2 || right-left < 3) continue;
    const pad = .8 * count / (right-left + bottom-top + 2);
    const x = Math.max(0, Math.floor((left-pad)*w/width));
    const y = Math.max(0, Math.floor((top-pad)*h/height));
    const r = Math.min(w, Math.ceil((right+1+pad)*w/width));
    const b = Math.min(h, Math.ceil((bottom+1+pad)*h/height));
    if (r-x > .35*(b-y)) result.push({x,y,r,b,h:b-y,cy:(y+b)/2});
  }
  return result;
}

// Only repair a split at a detected line break. Keep stutters and common
// hyphenated prefixes such as "W-WAIT" and "SELF-DEFENSE".
export function joinLines(lines) {
  let text = '';
  for (const line of lines) {
    const split = text.match(/([a-z]+)-$/i);
    if (split && /^[a-z]/i.test(line.text)) {
      if (!/^(?:[a-z]|non|self|well|ex)$/i.test(split[1])) text = text.slice(0,-1);
    } else if (text) text += ' ';
    text += line.text;
  }
  return text;
}

export function groupLines(lines) {
  const groups = [];
  for (const line of lines.sort((a,b) => a.cy-b.cy || a.x-b.x)) {
    let best = null, distance = Infinity;
    for (const group of groups) {
      const prev = group.at(-1);
      const height = (prev.h+line.h)/2, gap = line.cy-prev.cy;
      const offset = Math.abs(line.x+line.r-prev.x-prev.r)/2;
      // A centered sentence can have wider leading inside a single balloon.
      const continued = offset < .55*height && Math.abs(prev.h-line.h) < .3*height &&
        !/[.!?…]["')\]]*$/.test(prev.text.trim());
      if (gap <= .48*height || gap >= (continued ? 1.9 : 1.55)*height ||
          Math.max(prev.h,line.h) > 2*Math.min(prev.h,line.h)) continue;
      const overlap = Math.min(prev.r,line.r) - Math.max(prev.x,line.x);
      if (overlap < .42*Math.min(prev.r-prev.x,line.r-line.x)) continue;
      if (offset > 1.8*height && Math.abs(line.x-prev.x) > height) continue;
      if (gap+offset/2 < distance) {
        best = group;
        distance = gap + offset/2;
      }
    }
    if (best) best.push(line);
    else groups.push([line]);
  }
  return groups.sort((a,b) => a[0].y-b[0].y || a[0].x-b[0].x);
}

export function decode({data, dims}, alphabet) {
  const size = dims[2];
  if (size !== alphabet.length) throw new Error('The English alphabet and reading model do not match.');
  let text = '', sum = 0, count = 0, last = 0;
  for (let p = 0; p < data.length; p += size) {
    let index = 0;
    for (let i = 1; i < size; i++) if (data[p+i] > data[p+index]) index = i;
    if (index && index !== last) {
      text += alphabet[index];
      sum += data[p+index];
      count++;
    }
    last = index;
  }
  return {text:text.trim(), score:sum/Math.max(1,count)};
}
