import * as ort from './ort.min.js';
import { boxes, decode, groupLines } from './regions.js';
import { alphabet } from './alphabet.js';

ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = {
  mjs:new URL('./ort-wasm-simd-threaded.jsep.js',import.meta.url).href,
  wasm:new URL('./ort-wasm-simd-threaded.jsep.wasm',import.meta.url).href
};
const options = {executionProviders:['wasm']};
let detector, reader;

async function infer(session, image, x, y, w, h, width, height) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, x, y, w, h, 0, 0, width, height);
  const pixels = ctx.getImageData(0, 0, width, height).data;
  const area = width * height;
  const input = new Float32Array(3 * area);
  for (let i = 0; i < area; i++) {
    for (let c = 0; c < 3; c++) input[c*area+i] = pixels[4*i+2-c]/127.5 - 1;
  }
  canvas.width = 0;
  const tensor = new ort.Tensor('float32', input, [1,3,height,width]);
  const output = await session.run({x:tensor});
  return output[session.outputNames[0]];
}

function makeBlock(lines, ctx) {
  const x = Math.min(...lines.map(l=>l.x)), y = Math.min(...lines.map(l=>l.y));
  const w = Math.max(...lines.map(l=>l.r))-x, h = Math.max(...lines.map(l=>l.b))-y;
  const lineHeight = lines.map(l=>l.h).sort((a,b)=>a-b)[Math.floor(lines.length/2)];
  const masks = lines.map(l=>[l.x,l.y,l.r-l.x,l.h]);
  const bins = new Map();
  let mode = [0], total = 0;
  for (const mask of masks) {
    const pixels = ctx.getImageData(...mask).data;
    for (let i = 0; i < pixels.length; i+=12) {
      const key = (pixels[i]>>4)*256 + (pixels[i+1]>>4)*16 + (pixels[i+2]>>4);
      if (!bins.has(key)) bins.set(key,[0,0,0,0]);
      const bin = bins.get(key);
      bin[0]++;
      total++;
      for (let c=0; c<3; c++) bin[c+1] += pixels[i+c];
      if (bin[0] > mode[0]) mode = bin;
    }
  }
  const color = mode[0] < .18*total ? [255,255,255] : mode.slice(1).map(v=>Math.round(v/mode[0]));
  const english = lines.map(l=>l.text).join(' ').replace(/([a-z]{2})- (?=[a-z])/gi,'$1');
  return {x,y,w,h,lineHeight,masks,color,english,score:Math.min(...lines.map(l=>l.score))};
}

async function recognize(image) {
  const {width:w,height:h} = image;
  if (Math.min(w,h) < 15) return [];
  detector ??= await ort.InferenceSession.create('./detect.onnx', options);
  reader ??= await ort.InferenceSession.create('./english.onnx', options);
  const scale = Math.min(2.5, 1536/Math.max(w,h));
  const edge = n=>Math.max(32, 32*Math.round(n*scale/32));
  const map = await infer(detector,image,0,0,w,h,edge(w),edge(h));
  const regions = boxes(map.data, map.dims[3], map.dims[2], w, h);
  const lines = [];
  for (const [i,box] of regions.entries()) {
    self.postMessage({progress:(i+1)/regions.length});
    const width = box.r-box.x;
    const size = Math.max(32, Math.min(1536, Math.ceil(48*width/box.h)));
    const {text,score} = decode(await infer(reader,image,box.x,box.y,width,box.h,size,48), alphabet);
    if (/[a-z]/i.test(text) && score >= (text.length <= 2 ? .9 : .60)) lines.push({...box,text,score});
  }
  const ctx = new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true});
  ctx.drawImage(image,0,0);
  return groupLines(lines).map(group=>makeBlock(group,ctx));
}

self.onmessage = async ({data}) => {
  try {
    const image = await createImageBitmap(data);
    try {
      self.postMessage({result:await recognize(image)});
    } finally {
      image.close();
    }
  } catch (error) {
    self.postMessage({error:error.message});
  }
};
