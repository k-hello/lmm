(function(){
'use strict';
const C = FrameCore;
const $ = (id)=>document.getElementById(id);
const MAXDEC = 7000, SRC = 1100, THUMB_W = 240, FULL_MAX = 1280;
const IMG_RE = /\.(jpe?g|png|webp|bmp|gif|avif|heic|heif)$/i;

const RM = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
const S = { orient:'landscape', res:'auto', loop:'loop' };
let photos = [], frames = [], sel = 0, nextId = 1;
let PRJ = null; // projects.js (autosave); set at the end of this file
window.__lmmHasWork = ()=>frames.length>0;
let R = { a:null, b:null }; // trim range as positions among the frames that are in the animation (null = open end)
let playing = false, dir = 1, rev = false, timer = null, nextAt = 0;
let audioFile = null, audioEl = null, audioUrl = null;
let downloadsCap = null;
const blobCache = new Map();

/* ---------- small helpers ---------- */
const sleep = (ms)=>new Promise(r=>setTimeout(r,ms));
const pad = (n,total)=>String(n).padStart(Math.max(3,String(total).length),'0');
function setStatus(t){ $('status').textContent = t; }
let lastFrac = null;
function setBar(id,f){ const b=$(id); b.style.display = f==null?'none':'block'; if(f!=null) b.firstElementChild.style.width=(f*100)+'%'; if(id!=='bar') lastFrac = f; }

/* ---------- activity notice (top of the screen) ---------- */
const notice = (function(){
  const el=$('toast'), T=$('toastT'), S=$('toastS'), B=$('toastB'), BB=$('toastBar'); let hideT=0, busy=false;
  const showEl=()=>{ clearTimeout(hideT); el.classList.add('show'); };
  const mode=(m)=>{ el.classList.remove('done','err'); if(m) el.classList.add(m); };
  const prog=(f)=>{ if(f==null){ BB.classList.add('ind'); B.style.width=''; } else { BB.classList.remove('ind'); B.style.width=Math.round(f*100)+'%'; } };
  return {
    get busy(){ return busy; },
    start(title,sub){ busy=true; mode(); showEl(); T.textContent=title; S.textContent=sub||''; prog(null); },
    update(sub,f,title){ busy=true; mode(); showEl(); if(title) T.textContent=title; S.textContent=sub||''; prog(f); },
    done(msg,sub){ busy=false; mode('done'); showEl(); T.textContent=msg; S.textContent=sub||''; hideT=setTimeout(()=>el.classList.remove('show'),4500); },
    fail(msg,sub){ busy=false; mode('err'); showEl(); T.textContent=msg; S.textContent=sub||''; hideT=setTimeout(()=>el.classList.remove('show'),8000); },
    hide(){ busy=false; clearTimeout(hideT); el.classList.remove('show'); }
  };
})();
function mirror(el){
  const titleFor = (t)=> /^Opening/.test(t)?'Opening your video' : /^Making sheet/.test(t)?'Making your print sheets' : /^(Rendering|Packing)/.test(t)?'Getting your photos ready' : /^(Encoding|Reading)/.test(t)?'Making your video' : 'Working';
  new MutationObserver(()=>{
    const t = el.textContent.trim();
    if(!t){ if(notice.busy) notice.hide(); return; }
    if(/^Drawing/.test(t)) return;
    if(/^Save cancelled/.test(t)){ notice.hide(); return; }
    if(/^(Export failed|Video export failed|Could not|This video|This browser|Drop a video)/.test(t)){ notice.fail(t); return; }
    if(/^(Opening|Making sheet|Rendering|Packing|Encoding|Reading)/.test(t)){ notice.update(t,lastFrac,titleFor(t)); return; }
    notice.done(t);
  }).observe(el,{childList:true,characterData:true,subtree:true});
}
mirror($('status2')); mirror($('pStatus'));
function canvasFrom(img){ const c=document.createElement('canvas'); c.width=img.width; c.height=img.height; c.getContext('2d').putImageData(new ImageData(img.data,img.width,img.height),0,0); return c; }
function toBlob(canvas,fmt){ return new Promise((res,rej)=>canvas.toBlob(b=>b?res(b):rej(new Error('Could not encode the image')), fmt==='jpg'?'image/jpeg':'image/png', 0.95)); }
// No quality picker: use the smallest standard size that keeps the detail of your crops (720 to 4K).
function autoRes(){
  const sh = frames.filter(f=>!f.excluded).map(f=>{ const q=C.quadSize(f.corners); return Math.min(q.w,q.h); }).sort((x,y)=>x-y);
  if(!sh.length) return 1080;
  const med = sh[sh.length>>1];
  return [720,1080,1440,2160].find(r=>r>=med) || 2160;
}
function settings(){
  return { orient:S.orient, aspect:$('sAspect').value, res:(S.res==='auto'?autoRes():+S.res), turn:$('sTurn').value, trim:+$('sTrim').value/100,
    sens:+$('sSens').value, sort:$('sSort').value, fps:Math.max(1,Math.min(25,+$('sFps').value||8)), fmt:$('sFmt').value, prefix:$('sPrefix').value||'frame_' };
}
function seg(id,cb){
  const el=$(id);
  el.addEventListener('click',e=>{
    const b=e.target.closest('button'); if(!b) return;
    [...el.children].forEach(x=>x.classList.toggle('on',x===b)); cb(b.dataset.v);
  });
}
function active(){ return frames.filter(f=>!f.excluded); }
// Trim range: positions (0-based, inclusive) among the active frames. An open end means the first or last frame.
function rangeBounds(){
  const n = active().length; if(!n) return {lo:0,hi:-1,n:0};
  const lo = R.a==null ? 0 : Math.min(Math.max(R.a,0),n-1);
  const hi = R.b==null ? n-1 : Math.min(Math.max(R.b,0),n-1);
  return {lo:Math.min(lo,hi), hi:Math.max(lo,hi), n};
}
function rangeFrames(){ const r = rangeBounds(); return active().slice(r.lo,r.hi+1); }
function rangeIdx(){ const r = rangeBounds(); return activeIdx().slice(r.lo,r.hi+1); }

/* ---------- decode ---------- */
const heicCache = new WeakMap();
const isHeic = (f)=>/\.(heic|heif)$/i.test(f.name||'') || /image\/hei[cf]/i.test(f.type||'');
let heicLoader = null;
function loadHeic(){
  if(window.heic2any) return Promise.resolve();
  if(heicLoader) return heicLoader;
  heicLoader = new Promise((res,rej)=>{
    const s = document.createElement('script'); s.src = 'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js';
    s.onload = res; s.onerror = ()=>{ heicLoader = null; rej(new Error('Could not load the HEIC converter. Check your connection, or export the photos as JPG.')); };
    document.head.appendChild(s);
  });
  return heicLoader;
}
async function toBitmap(file){
  const src = heicCache.get(file) || file;
  try{ return await createImageBitmap(src,{imageOrientation:'from-image'}); }catch(e){}
  try{ return await createImageBitmap(src); }catch(e){ if(!isHeic(file)) throw e; }
  await loadHeic();
  let out = await window.heic2any({blob:file,toType:'image/jpeg',quality:0.92});
  if(Array.isArray(out)) out = out[0];
  heicCache.set(file,out);
  return createImageBitmap(out);
}
/* ---------- scanner PDFs ---------- */
let pdfLoader = null;
const PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/';
function loadPdfjs(){
  if(window.pdfjsLib) return Promise.resolve();
  if(pdfLoader) return pdfLoader;
  pdfLoader = new Promise((res,rej)=>{
    const s = document.createElement('script'); s.src = PDFJS+'pdf.min.js';
    s.onload = ()=>{ try{ pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS+'pdf.worker.min.js'; res(); }catch(e){ rej(e); } };
    s.onerror = ()=>{ pdfLoader = null; rej(new Error('Could not load the PDF reader. Check your connection.')); };
    document.head.appendChild(s);
  });
  return pdfLoader;
}
const isPdf = (f)=>/\.pdf$/i.test(f.name||'') || f.type==='application/pdf';
async function pdfToFiles(file,onPage){
  await loadPdfjs();
  const data = new Uint8Array(await file.arrayBuffer());
  let doc;
  try{ doc = await pdfjsLib.getDocument({data}).promise; }
  catch(e){ throw new Error(e && e.name==='PasswordException' ? file.name+' is password protected.' : 'Could not read '+file.name+'.'); }
  const n = Math.min(doc.numPages,200), base = file.name.replace(/\.pdf$/i,''), out = [];
  for(let p=1;p<=n;p++){
    if(onPage) onPage(p,n);
    const page = await doc.getPage(p), v1 = page.getViewport({scale:1});
    const sc = Math.min(300/72, 4200/Math.max(v1.width,v1.height)), vp = page.getViewport({scale:sc});
    const cv = document.createElement('canvas'); cv.width = Math.round(vp.width); cv.height = Math.round(vp.height);
    const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0,0,cv.width,cv.height);
    await page.render({canvasContext:ctx,viewport:vp}).promise;
    const blob = await toBlob(cv,'jpg');
    out.push(new File([blob], base+'_p'+String(p).padStart(3,'0')+'.jpg', {type:'image/jpeg',lastModified:file.lastModified}));
    page.cleanup(); cv.width = 1;
  }
  doc.destroy(); return out;
}
// Export reuses two canvases instead of creating one per photo: Chromium frees canvas memory late,
// and a new full-size canvas per photo ran laptops out of memory after about 200 photos.
const workCv = {};
function workCanvas(key,w,h,read){
  let c = workCv[key];
  if(!c){ c = document.createElement('canvas'); c._ctx = c.getContext('2d', read?{willReadFrequently:true}:undefined); workCv[key] = c; }
  if(c.width!==w) c.width = w; if(c.height!==h) c.height = h;
  return c;
}
function releaseWork(){ for(const k in workCv){ workCv[k].width = 1; workCv[k].height = 1; } }
async function decodeFile(file, maxSide, frac, reuse){
  const bmp = await toBitmap(file);
  const nw = bmp.width, nh = bmp.height;
  const s = Math.min(1, maxSide/Math.max(nw,nh), frac||1);
  const w = Math.max(1,Math.round(nw*s)), h = Math.max(1,Math.round(nh*s));
  let c, ctx;
  if(reuse){ c = workCanvas('dec',w,h,true); ctx = c._ctx; ctx.clearRect(0,0,w,h); }
  else { c = document.createElement('canvas'); c.width=w; c.height=h; ctx = c.getContext('2d',{willReadFrequently:true}); }
  ctx.imageSmoothingQuality='high';
  ctx.drawImage(bmp,0,0,w,h); if(bmp.close) bmp.close();
  const id = ctx.getImageData(0,0,w,h);
  return { data:id.data, width:w, height:h, nw, nh, scale:s };
}

/* ---------- output geometry ---------- */
function medianAspect(){
  const a = active().map(f=>{const q=C.quadSize(f.corners);return Math.max(q.w,q.h)/Math.min(q.w,q.h);}).sort((x,y)=>x-y);
  return a.length ? a[a.length>>1] : 16/9;
}
function outputSize(){
  const s = settings(); let r;
  if(s.aspect==='match') r = medianAspect(); else { const p=s.aspect.split(':').map(Number); r=p[0]/p[1]; }
  r = Math.max(1,r);
  const short = s.res, long = Math.round(short*r/2)*2;
  return s.orient==='landscape' ? {w:long,h:short} : {w:short,h:long};
}
function rotationFor(f){
  const s = settings(); const q = C.quadSize(f.corners); let k0 = 0;
  if(s.turn!=='none'){
    const wantLandscape = s.orient==='landscape';
    if(wantLandscape !== (q.w>=q.h)) k0 = s.turn==='cw'?1:3;
  }
  return (k0 + f.rot) % 4;
}
function renderFrameCanvas(f,w){
  const o = outputSize(); const h = Math.round(w*o.h/o.w); const ph = f.photo; const k = ph.small.scale;
  const cs = f.corners.map(p=>[p[0]*k,p[1]*k]);
  return canvasFrom(C.warpQuad(ph.small, C.rotateCorners(cs, rotationFor(f)), w, h, settings().trim));
}
function resetCanvases(){ frames.forEach(f=>{ f.thumb=null; f.prev=null; }); }

/* ---------- detection ---------- */
async function analysePhoto(ph){
  const full = await decodeFile(ph.file, SRC);
  ph.nw = full.nw; ph.nh = full.nh;
  ph.small = { data:full.data, width:full.width, height:full.height, scale:full.scale };
  const dets = C.detectFrames({data:full.data,width:full.width,height:full.height},{sensitivity:settings().sens,maxSide:900});
  const up = full.nw/full.width;
  let list = dets.map(d=>({corners:d.corners.map(p=>[p[0]*up,p[1]*up]), conf:d.confidence, notes:d.notes}));
  if(!list.length){
    const m = 0.06;
    list = [{corners:[[ph.nw*m,ph.nh*m],[ph.nw*(1-m),ph.nh*m],[ph.nw*(1-m),ph.nh*(1-m)],[ph.nw*m,ph.nh*(1-m)]], conf:0, notes:['No frame found. Drag the corners.']}];
  }
  return list.map((d,i)=>({ id:nextId++, photo:ph, sheetIdx:i, corners:d.corners, auto:d.corners.map(p=>p.slice()), conf:d.conf, notes:d.notes, rot:0, excluded:false, edited:false, thumb:null, prev:null }));
}
function insertFramesFor(ph, newFrames){
  // replace this photo's frames, keeping the position of the first one
  let at = frames.findIndex(f=>f.photo===ph);
  frames = frames.filter(f=>f.photo!==ph);
  if(at<0) at = frames.length;
  frames.splice(at,0,...newFrames);
}


/* ---------- import: warn before slow work, allow cancel ---------- */
let importCancel = false;
(function(){
  const st=document.createElement('style');
  st.textContent='#toast .tcancel{pointer-events:auto;cursor:pointer;border:0;border-radius:99px;padding:8px 14px;font:800 13px var(--display);background:#241a10;color:var(--cream)}#toast .tcancel[hidden]{display:none}'
    +'.askov{position:fixed;inset:0;z-index:120;background:rgba(10,8,6,.78);display:flex;align-items:center;justify-content:center;padding:16px}'
    +'.askbox{background:var(--cream);color:#241a10;border-radius:22px;padding:22px 24px;width:min(460px,100%);box-shadow:0 18px 50px rgba(0,0,0,.55),0 0 0 3px var(--yellow)}'
    +'.askbox h2{margin:0 0 8px;font:800 19px var(--display)}.askbox p{margin:0 0 16px;font-size:14px;line-height:1.45;color:#4a3b2c}'
    +'.askbox .row{display:flex;gap:10px;justify-content:flex-end}.askbox button{cursor:pointer;border:0;border-radius:99px;padding:10px 18px;font:800 14px var(--display)}'
    +'.askbox .go{background:var(--yellow);color:#241a10}.askbox .no{background:#e4d9c3;color:#241a10}';
  document.head.appendChild(st);
  const t=$('toast'); const b=document.createElement('button'); b.type='button'; b.className='tcancel'; b.id='toastCancel'; b.textContent='Cancel'; b.hidden=true;
  b.onclick=()=>{ importCancel=true; b.disabled=true; b.textContent='Stopping...'; };
  t.appendChild(b);
})();
function importCancelBtn(on){ const b=$('toastCancel'); b.hidden=!on; b.disabled=false; b.textContent='Cancel'; }
function askHeic(count){
  return new Promise(res=>{
    const mins = Math.max(1,Math.round(count/60));
    const ov=document.createElement('div'); ov.className='askov'; ov.setAttribute('role','alertdialog'); ov.setAttribute('aria-modal','true'); ov.setAttribute('aria-labelledby','askT');
    ov.innerHTML='<div class="askbox"><h2 id="askT">These photos are in iPhone format (HEIC)</h2>'
      +'<p>'+count+' photo'+(count===1?'':'s')+' need converting to JPG first. This can take '+(mins<2?'a minute or so':'about '+mins+' minutes')+'. It all happens on this computer, and you can cancel at any time.</p>'
      +'<div class="row"><button type="button" class="no">Cancel</button><button type="button" class="go">Convert</button></div></div>';
    const done=(v)=>{ document.removeEventListener('keydown',key,true); ov.remove(); res(v); };
    const key=(e)=>{ if(e.key==='Escape'){ e.stopPropagation(); done(false); } };
    ov.querySelector('.no').onclick=()=>done(false); ov.querySelector('.go').onclick=()=>done(true);
    document.addEventListener('keydown',key,true); document.body.appendChild(ov); ov.querySelector('.go').focus();
  });
}

/* ---------- export: check there is room on the disk before starting ---------- */
const fmtSize = (b)=>b>=1e9 ? (b/1e9).toFixed(1)+' GB' : Math.max(1,Math.round(b/1e6))+' MB';
// Rough number of bytes an export will write: 'frames' for the folder and the zip, 'video' for the MP4.
function exportEstimate(kind){
  const n = rangeFrames().length, o = outputSize(), s = settings();
  if(kind==='video'){
    const W = o.w-(o.w%2), H = o.h-(o.h%2), dur = n/s.fps;
    const bitrate = Math.min(40e6, Math.max(6e6, W*H*s.fps*0.45));
    return Math.round(bitrate*dur/8*1.05 + (audioFile ? 192000*dur/8 : 0) + 1e6);
  }
  // Frames already rendered for this size tell us the real size; otherwise guess from the pixels.
  let sum = 0, got = 0; for(const f of rangeFrames()){ const c = blobCache.get(f.id); if(c && c.blob && c.sig===frameSig(f,o,s)){ sum += c.blob.size; got++; } }
  const per = (got ? sum/got*1.15 : (s.fmt==='jpg' ? o.w*o.h*0.5 : o.w*o.h*1.8)) + 300;
  return Math.round(n*per + 1e5);
}
// Asks whether to go on when the disk looks too full. Cancel always; Continue only when the shortfall is small (or when the number is only a browser estimate).
function askSpace(need, free, canContinue){
  return new Promise(res=>{
    const ov=document.createElement('div'); ov.className='askov'; ov.id='askSpace'; ov.setAttribute('role','alertdialog'); ov.setAttribute('aria-modal','true'); ov.setAttribute('aria-labelledby','askT');
    ov.innerHTML='<div class="askbox"><h2 id="askT">'+(canContinue?'The disk is nearly full':'Not enough free space')+'</h2>'
      +'<p>This export needs about '+fmtSize(need)+' and there is about '+fmtSize(free)+' free. '
      +(canContinue?'It may still fit, because the size above is an estimate. You can continue, or cancel and free up some space first.':'Free up some space or choose another place to save, then try again.')+'</p>'
      +'<div class="row"><button type="button" class="no">Cancel</button>'+(canContinue?'<button type="button" class="go">Continue</button>':'')+'</div></div>';
    const done=(v)=>{ document.removeEventListener('keydown',key,true); ov.remove(); res(v); };
    const key=(e)=>{ if(e.key==='Escape'){ e.stopPropagation(); done(false); } };
    ov.querySelector('.no').onclick=()=>done(false); if(canContinue) ov.querySelector('.go').onclick=()=>done(true);
    document.addEventListener('keydown',key,true); document.body.appendChild(ov); (ov.querySelector('.go')||ov.querySelector('.no')).focus();
  });
}
// true = go ahead. free: bytes free where the export goes, or null when that cannot be found out (then never block). viaBrowser: free is only the browser's storage estimate.
async function spaceOk(kind, free, viaBrowser){
  if(typeof free!=='number' || !isFinite(free) || free<0) return true;
  const need = exportEstimate(kind);
  if(free >= need*1.1 + 50e6) return true;
  return askSpace(need, free, viaBrowser || free >= need*0.6);
}
async function browserFree(){
  try{ if(navigator.storage && navigator.storage.estimate){ const e = await navigator.storage.estimate(); if(e && isFinite(e.quota) && isFinite(e.usage) && e.quota>0) return Math.max(0, e.quota-e.usage); } }catch(e){}
  return null;
}
async function deskFree(D,h){ try{ const r = await D.freeSpace(h); return r && typeof r.free==='number' ? r.free : null; }catch(e){ return null; } }
const spaceErr = ()=>{ const e = new Error('nospace'); e.code = 'nospace'; return e; };

/* ---------- ingest ---------- */
async function ingest(files){
  const pdfs = files.filter(isPdf); let pdfErr = '';
  if(pdfs.length){
    files = files.filter(f=>!isPdf(f));
    for(const pdf of pdfs){
      notice.start('Reading '+pdf.name,'Your scan stays on this computer.');
      try{ files.push(...await pdfToFiles(pdf,(p,n)=>notice.update('Page '+p+' of '+n,(p-1)/n,'Reading '+pdf.name))); }
      catch(e){ pdfErr = (e&&e.message)||'Could not read the PDF.'; }
    }
    if(!files.length){ setStatus(pdfErr); notice.fail('Could not read the PDF',pdfErr); return; }
  }
  files = files.filter(f=>IMG_RE.test(f.name) || /^image\//.test(f.type||''));
  if(!files.length){ setStatus('No supported files found. Use JPG, PNG, WebP, HEIC or PDF.'); notice.fail('No supported files found','Use JPG, PNG, WebP, HEIC or PDF.'); return; }
  const heicCount = files.filter(f=>isHeic(f) && !heicCache.has(f)).length;
  if(heicCount && !(await askHeic(heicCount))){ setStatus('Import cancelled. No photos were added.'); return; }
  importCancel = false;
  const wasEmpty = frames.length===0;
  const n = files.length;
  const fresh = files.map(f=>({id:nextId++,file:f,name:(f.webkitRelativePath?f.webkitRelativePath.split('/').pop():f.name),time:f.lastModified||0,small:null,nw:0,nh:0}));
  fresh.sort(photoCmp);
  document.body.classList.add('compact');
  photos.push(...fresh);
  notice.start('Adding '+n+' photo'+(n===1?'':'s'),'Your photos stay on this computer.');
  let failed = 0, lastErr = '', stopped = false;
  importCancelBtn(true);
  for(let i=0;i<fresh.length;i++){
    if(importCancel){ stopped = true; photos = photos.filter(p=>!fresh.slice(i).includes(p)); break; }
    const heic = isHeic(fresh[i].file) && !heicCache.has(fresh[i].file);
    notice.update((heic?'Converting iPhone photo (HEIC), photo ':'Finding frames, photo ')+(i+1)+' of '+n, i/n);
    try{
      const nf = await analysePhoto(fresh[i]);
      frames.push(...nf);
    }catch(e){ failed++; lastErr = (e&&e.message)||''; photos = photos.filter(p=>p!==fresh[i]); }
    if(i===0 || i%4===3) { refreshAll(i===0); }
    await sleep(0);
  }
  importCancelBtn(false);
  const total = frames.length;
  const msg = (stopped?'Stopped. ':'')+total+' frame'+(total===1?'':'s')+' found in '+photos.length+' photo'+(photos.length===1?'':'s')+'.';
  setStatus(msg+(failed?' '+failed+' could not be opened.':''));
  if(failed && !photos.length) notice.fail('Could not open the photos', lastErr||'Use JPG, PNG, WebP or HEIC.');
  else notice.done(msg, failed?failed+' photo'+(failed===1?'':'s')+' could not be opened.':'');
  refreshAll(true);
  // Result first: the first load starts playing straight away.
  if(wasEmpty && frames.length>1 && !playing) play();
}
function photoCmp(a,b){
  return settings().sort==='time' ? (a.time-b.time || C.naturalCompare(a.name,b.name)) : C.naturalCompare(a.name,b.name);
}
function sortFrames(){
  frames.sort((a,b)=> a.photo===b.photo ? a.sheetIdx-b.sheetIdx : photoCmp(a.photo,b.photo));
}

/* ---------- knobs (round controls that drive a hidden range input) ---------- */
function makeKnob(el, input, o){
  const min=+input.min, max=+input.max, step=+input.step||1, def=+input.value, bi = min<0;
  const P=(r,deg)=>{ const a=deg*Math.PI/180; return [42+r*Math.sin(a), 42-r*Math.cos(a)]; };
  const arc=(r,a0,a1)=>{ if(Math.abs(a1-a0)<0.5) return ''; const [x0,y0]=P(r,a0),[x1,y1]=P(r,a1); return 'M'+x0+' '+y0+' A'+r+' '+r+' 0 '+(Math.abs(a1-a0)>180?1:0)+' '+(a1>a0?1:0)+' '+x1+' '+y1; };
  const ang = v=> -135 + 270*(v-min)/(max-min);
  function draw(){
    const v=+input.value, th=ang(v), z = bi ? ang(0) : -135;
    const ticks = [-135,-90,-45,0,45,90,135].map(d=>{ const [a,b]=P(34,d),[c,e]=P(38,d); return '<path d="M'+a+' '+b+'L'+c+' '+e+'" stroke="#f6f0e2" stroke-opacity=".35" stroke-width="2" stroke-linecap="round"/>'; }).join('');
    const col = bi && v<0 ? '#ff4fa3' : '#19c3b0';
    const [px,py]=P(21,th), [qx,qy]=P(8,th);
    el.innerHTML = '<svg viewBox="0 0 84 84" width="84" height="84" aria-hidden="true">'+ticks+
      '<path d="'+arc(30,-135,135)+'" stroke="#0b1a18" stroke-width="7" fill="none" stroke-linecap="round"/>'+
      '<path d="'+arc(30,Math.min(z,th),Math.max(z,th))+'" stroke="'+col+'" stroke-width="7" fill="none" stroke-linecap="round"/>'+
      '<circle cx="42" cy="42" r="22" fill="#f6f0e2" stroke="#1a1411" stroke-width="2.6"/>'+
      '<path d="M'+qx+' '+qy+'L'+px+' '+py+'" stroke="#1a1411" stroke-width="4" stroke-linecap="round"/>'+
      '<circle cx="'+px+'" cy="'+py+'" r="3.5" fill="#ff7a45" stroke="#1a1411" stroke-width="1.6"/></svg>';
    el.setAttribute('aria-valuenow',v);
  }
  input.addEventListener('input',draw); // keeps the knob in step when the value is set from code (restoring a project)
  function set(v){ v=Math.min(max,Math.max(min,Math.round(v/step)*step)); v=+v.toFixed(3); if(v===+input.value) return; input.value=v; input.dispatchEvent(new Event('input',{bubbles:true})); draw(); }
  el.setAttribute('role','slider'); el.tabIndex=0; el.setAttribute('aria-label',o.label); el.setAttribute('aria-valuemin',min); el.setAttribute('aria-valuemax',max);
  el.addEventListener('pointerdown',e=>{ e.preventDefault(); el.setPointerCapture(e.pointerId); el.focus();
    const mv=ev=>{ const r=el.getBoundingClientRect(); let d=Math.atan2(ev.clientX-(r.left+r.width/2), -(ev.clientY-(r.top+r.height/2)))*180/Math.PI; d=Math.max(-135,Math.min(135,d)); set(min+(d+135)/270*(max-min)); };
    mv(e); el.addEventListener('pointermove',mv); const up=()=>{ el.removeEventListener('pointermove',mv); el.removeEventListener('pointerup',up); }; el.addEventListener('pointerup',up); });
  el.addEventListener('wheel',e=>{ e.preventDefault(); set(+input.value+(e.deltaY<0?1:-1)*step*(e.shiftKey?5:1)); },{passive:false});
  el.addEventListener('keydown',e=>{ const k=e.key; const d={ArrowRight:1,ArrowUp:1,ArrowLeft:-1,ArrowDown:-1}[k];
    if(d){ e.preventDefault(); set(+input.value+d*step*(e.shiftKey?5:1)); } else if(k==='Home'){ e.preventDefault(); set(min); } else if(k==='End'){ e.preventDefault(); set(max); } });
  el.addEventListener('dblclick',()=>set(def)); // double-click: back to the default
  draw();
}

/* ---------- undo / redo (Ctrl+Z, Ctrl+Y) ---------- */
const undoStack = [], redoStack = [];
let dragCancel = null; // set while a drag is in progress; Esc calls it to restore the pre-drag state
function updSelCount(){ const n = selSet.size, el = $('selCount'); if(!el) return; el.textContent = n+' selected'; el.classList.toggle('has',n>0); }
const selSet = new (class extends Set{
  add(x){ super.add(x); updSelCount(); return this; }
  delete(x){ const r = super.delete(x); updSelCount(); return r; }
  clear(){ super.clear(); updSelCount(); }
})();
function paintSel(){ document.querySelectorAll('#strip .tl').forEach(el=>{ const f=frames[+el.dataset.i]; el.classList.toggle('multi',!!f && selSet.has(f)); }); }
function selectAll(){ selSet.clear(); frames.forEach(f=>{ if(!f.excluded) selSet.add(f); }); paintSel(); setStatus(selSet.size+' frame'+(selSet.size===1?'':'s')+' selected.'); }
let selAnchor = null;
function snapState(){ return { list:frames.slice(), sel, rng:{a:R.a,b:R.b}, st:frames.map(f=>({f,c:f.corners.map(p=>p.slice()),rot:f.rot,ex:f.excluded,ed:f.edited})) }; }
function pushUndo(){ undoStack.push(snapState()); if(undoStack.length>150) undoStack.shift(); redoStack.length=0; }
function restoreState(s){
  frames.splice(0,frames.length,...s.list);
  s.st.forEach(x=>{ x.f.corners=x.c.map(p=>p.slice()); x.f.rot=x.rot; x.f.excluded=x.ex; x.f.edited=x.ed; x.f.thumb=null; x.f.prev=null; blobCache.delete(x.f.id); });
  if(s.rng){ R.a = s.rng.a; R.b = s.rng.b; }
  sel = Math.max(0,Math.min(s.sel,frames.length-1)); selSet.clear();
  if(edF){ if(frames.includes(edF)){ placeOverlay(); drawEditorPreview(); } else closeEditor(); }
  refreshAll(true);
}
function undo(){ if(!undoStack.length){ setStatus('Nothing to undo.'); return; } redoStack.push(snapState()); restoreState(undoStack.pop()); }
function redo(){ if(!redoStack.length) return; undoStack.push(snapState()); restoreState(redoStack.pop()); }
document.addEventListener('keydown',e=>{
  if(!(e.ctrlKey||e.metaKey) || /INPUT|SELECT|TEXTAREA/.test((e.target.tagName||''))) return;
  const k = e.key.toLowerCase(), v = document.body.dataset.view;
  if(k==='z' && !e.shiftKey){ e.preventDefault(); if(v==='paint') { PT.strokes[PT.idx].pop(); paintDraw(); } else undo(); }
  else if(k==='y' || (k==='z' && e.shiftKey)){ e.preventDefault(); redo(); }
  else if(k==='a' && v==='asm' && !edF){ e.preventDefault(); selectAll(); }
});
// Esc: cancel a drag in progress (restoring the state before it), otherwise clear the selection.
document.addEventListener('keydown',e=>{
  if(e.key!=='Escape') return;
  if(ctxOpen()){ e.preventDefault(); e.stopImmediatePropagation(); closeCtx(true); return; }
  if(dragCancel){ e.preventDefault(); e.stopImmediatePropagation(); const c = dragCancel; dragCancel = null; c(); return; }
  if(dragIdx>=0){ dragIdx=-1; clearDropMarks(); return; }
  if(!edF && selSet.size){ selSet.clear(); selAnchor = null; paintSel(); return; }
  escHome(e);
},true);
// Esc goes back to the home view from any tool view, but only when nothing else wants the key: not while typing, with a dialog, menu
// or the corner editor open, during an export, or when it just cleared a selection (handled above).
function escHome(e){
  if(e.repeat || e.isComposing || e.defaultPrevented || edF || document.body.dataset.view==='home') return;
  const t = e.target, tag = (t && t.tagName) || '';
  if(/INPUT|SELECT|TEXTAREA/.test(tag) || (t && t.isContentEditable)) return;
  const tp = $('trimPanel'); if(tp && !tp.hidden && !document.querySelector('.askov,.modal.open')){ openTrim(false); return; } // Esc closes the trim panel first
  if(document.querySelector('.askov,.modal.open,details.menu[open],details.help[open],[aria-expanded="true"]')) return;
  const sc = $('setConfirm'); if(sc && !sc.hidden) return;
  const ce = $('btnCancelExp'); if(ce && !ce.hidden) return;
  if(importBusyNow()) return;
  setView('home');
}
function importBusyNow(){ const b = $('toastCancel'); return !!(b && !b.hidden); }

/* ---------- strip (timeline carousel) ---------- */
let dragIdx = -1;
function buildStrip(){
  const strip = $('strip'); strip.textContent='';
  let n = 0;
  frames.forEach((f,i)=>{
    if(!f.thumb) f.thumb = renderFrameCanvas(f,THUMB_W);
    const d = document.createElement('div'); d.className = 'tl'+(f.excluded?' out':'')+(selSet.has(f)?' multi':''); d.draggable = true; d.dataset.i = i;
    d.appendChild(f.thumb);
    const nb = document.createElement('div'); nb.className='n'; nb.textContent = f.excluded ? 'out' : pad(++n, active().length); d.appendChild(nb);
    d.tabIndex = 0; d.setAttribute('role','button'); d.setAttribute('aria-label','Frame '+(f.excluded?'left out':nb.textContent)+', '+f.photo.name+'. Press Enter to select, E to adjust corners.');
    d.addEventListener('keydown',e=>{ if(e.key==='Enter'){ e.preventDefault(); e.stopPropagation(); if(playing) pause(); select(i,true); } else if(e.key==='e'||e.key==='E'){ openEditor(i); } });
    d.addEventListener('click',(e)=>{
      if(playing) pause();
      if(e.ctrlKey||e.metaKey){ selSet.has(f)?selSet.delete(f):selSet.add(f); selSet.add(frames[sel]); d.classList.toggle('multi',selSet.has(f)); return; }
      if(e.shiftKey){ const lo=Math.min(sel,i), hi=Math.max(sel,i); selSet.clear(); for(let k=lo;k<=hi;k++) selSet.add(frames[k]); buildStrip(); return; }
      if(selSet.size){ selSet.clear(); document.querySelectorAll('.tl.multi').forEach(x=>x.classList.remove('multi')); }
      select(i,true);
    });
    d.addEventListener('dblclick',()=>openEditor(i));
    d.addEventListener('dragstart',e=>{ dragIdx=i; d.classList.add('dragging'); e.dataTransfer.effectAllowed='move'; try{e.dataTransfer.setData('text/plain',String(i));}catch(_){} });
    d.addEventListener('dragend',()=>{ dragIdx=-1; d.classList.remove('dragging'); clearDropMarks(); });
    d.addEventListener('dragover',e=>{
      if(dragIdx<0) return; e.preventDefault(); clearDropMarks();
      const r = d.getBoundingClientRect(); d.classList.add(e.clientX < r.left + r.width/2 ? 'drop-before':'drop-after');
    });
    d.addEventListener('drop',e=>{
      if(dragIdx<0) return; e.preventDefault();
      const r = d.getBoundingClientRect(); const after = e.clientX >= r.left + r.width/2;
      let to = i + (after?1:0); const from = dragIdx; if(from<to) to--;
      clearDropMarks(); dragIdx=-1; moveFrame(from,to);
    });
    strip.appendChild(d);
  });
  updateStrip(true);
}
function clearDropMarks(){ document.querySelectorAll('.tl.drop-before,.tl.drop-after').forEach(x=>x.classList.remove('drop-before','drop-after')); }
function updateStrip(instant){
  const els = $('strip').children, inR = new Set(rangeIdx()), ranged = R.a!=null || R.b!=null;
  for(let i=0;i<els.length;i++){
    const d = Math.abs(i-sel);
    els[i].classList.toggle('oor', ranged && !frames[i].excluded && !inR.has(i));
    els[i].classList.toggle('active', i===sel);
    if(i===sel) els[i].setAttribute('aria-current','true'); else els[i].removeAttribute('aria-current');
    els[i].style.opacity = i===sel ? 1 : Math.max(0.18, 1 - 0.2*d);
  }
  const el = els[sel]; const strip = $('strip');
  if(el) strip.scrollTo({left: el.offsetLeft - strip.clientWidth/2 + el.offsetWidth/2, behavior: (instant||RM)?'auto':'smooth'});
}
function moveFrame(from,to){
  if(from===to || from<0 || to<0 || to>=frames.length) return;
  pushUndo();
  const [f] = frames.splice(from,1); frames.splice(to,0,f); sel = to;
  refreshAll(true);
}

/* ---------- stage ---------- */
// The tag at the top right of the preview says only what needs saying: a frame the app was unsure about,
// or a frame changed by hand (corners moved, turned, added). Frames found automatically and confidently get no tag.
function chipFor(f){
  if(f.edited) return ['edited','Adjusted by hand','You changed this frame by hand (corners, turn or added frame). Find the frames again leaves it as it is.'];
  if(f.conf<0.7) return ['check','Check corners','The app was not sure about this frame. Open Adjust corners (E) and check the four dots.'];
  return null;
}
/* ---------- preview buffer: pre-decoded, downscaled bitmaps for smooth playback ---------- */
// Playback draws ImageBitmaps (decoded once, at a proxy size) from a ring buffer around the playhead.
// Stopped, the stage refines to the full-quality canvas. Export never touches this: it renders from the photos.
const PB = { cache:new Map(), bytes:0, hits:0, misses:0, stalls:0, inflight:new Map(), q:'auto', autoStep:0, times:[], refineT:0, filling:false,
  stall:false, stallTok:0, bufT:0, audioPaused:false, failed:false, cssW:0, lastAsp:0, prevLru:[] };
try{ const q = localStorage.getItem('lmm.previewQ'); if(['auto','1','2','3','4'].includes(q)) PB.q = q; }catch(e){}
const AHEAD_SEC = 1.5, BEHIND_MIN = 3;
const pbCap = ()=> (typeof window.__lmmCacheCap==='number' && window.__lmmCacheCap>0) ? window.__lmmCacheCap : 300*1024*1024;
function pbCtx(){
  const o = outputSize(), trim = settings().trim, fw = Math.max(160, Math.min(FULL_MAX, o.w));
  let w;
  if(PB.q==='auto') w = Math.ceil((PB.cssW||640)*(window.devicePixelRatio||1)) * Math.pow(0.7,PB.autoStep);
  else w = fw / +PB.q;
  w = Math.max(96, Math.min(fw, Math.round(w/2)*2));
  return { o, trim, fw, w, h:Math.round(w*o.h/o.w) };
}
function contentKey(f,c){ return f.photo.id+'|'+f.corners.map(p=>Math.round(p[0]*10)+','+Math.round(p[1]*10)).join(';')+'|'+rotationFor(f)+'|'+c.o.w+'x'+c.o.h+'|'+c.trim; }
function pbGet(f,c,exact){ const e = PB.cache.get(f.id); if(!e || e.ck!==contentKey(f,c)) return null; if(exact && e.w!==c.w) return null; return e; }
function pbDrop(id){ const e = PB.cache.get(id); if(!e) return; try{ e.bmp.close(); }catch(_){} PB.bytes -= e.bytes; PB.cache.delete(id); }
function pbClear(){ [...PB.cache.keys()].forEach(pbDrop); }
function pbBuild(f,c){
  const ck = contentKey(f,c), ex = PB.cache.get(f.id);
  if(ex && ex.ck===ck && ex.w===c.w) return Promise.resolve(ex);
  const tag = ck+'@'+c.w, inf = PB.inflight.get(f.id);
  if(inf && inf.tag===tag) return inf.p;
  const p = (async()=>{
    try{
      const src = (f.prev && f.prev.width>=c.w) ? f.prev : renderFrameCanvas(f,c.w);
      const bmp = await createImageBitmap(src,{resizeWidth:c.w,resizeHeight:c.h,resizeQuality:'medium'});
      const now = pbCtx();
      if(!frames.includes(f) || contentKey(f,now)!==ck || now.w!==c.w){ bmp.close(); return null; } // went stale while decoding
      pbDrop(f.id);
      const e = { ck, w:c.w, h:c.h, bmp, bytes:c.w*c.h*4 };
      PB.cache.set(f.id,e); PB.bytes += e.bytes; pbPub();
      return e;
    }catch(err){ PB.failed = true; return null; } // no ImageBitmap support: fall back to drawing canvases
    finally{ if(PB.inflight.get(f.id) && PB.inflight.get(f.id).tag===tag) PB.inflight.delete(f.id); }
  })();
  PB.inflight.set(f.id,{tag,p});
  return p;
}
// One step of play order, shared by step() and the look-ahead so they can never disagree.
function advance(act,pos,d){
  let wrapped = false;
  if(S.loop==='boom'){
    pos += d;
    if(pos>=act.length){ d=-1; pos=Math.max(0,act.length-2); }
    else if(pos<0){ d=1; pos=Math.min(1,act.length-1); wrapped=true; }
  } else {
    pos += rev ? -1 : 1;
    if(pos>=act.length || pos<0){
      if(S.loop==='once') return null;
      pos = rev ? act.length-1 : 0; wrapped = true;
    }
  }
  return { pos, d, wrapped };
}
// Frames wanted in the buffer (nearest first) and frames to keep just behind the playhead.
function pbWanted(){
  const act = rangeIdx(), want = [], keep = [];
  const cur = frames[sel]; if(cur) want.push(cur);
  if(!act.length) return { want, keep };
  let pos = act.indexOf(sel); if(pos<0) pos = 0;
  const fps = settings().fps;
  if(playing){
    let st = { pos, d:dir };
    const n = Math.max(2,Math.ceil(AHEAD_SEC*fps));
    for(let i=0;i<n;i++){ const nx = advance(act,st.pos,st.d); if(!nx) break; st = nx; want.push(frames[act[nx.pos]]); }
    const back = Math.max(BEHIND_MIN,Math.ceil(fps*0.25)), sgn = (S.loop==='boom'?dir:(rev?-1:1));
    for(let k=1;k<=back;k++){ let q = pos-k*sgn; if(S.loop==='loop') q = ((q%act.length)+act.length)%act.length; if(q>=0 && q<act.length) keep.push(frames[act[q]]); }
  } else {
    for(let k=1;k<=3;k++){ [pos+k,pos-k].forEach(q=>{ if(q>=0&&q<act.length) want.push(frames[act[q]]); }); }
  }
  return { want:[...new Set(want)], keep };
}
function pbPurge(c,want,keep){
  const live = new Set(frames.map(f=>f.id)), keepIds = new Set([...want,...keep].map(f=>f.id));
  for(const [id,e] of [...PB.cache]){
    const f = frames.find(x=>x.id===id);
    if(!live.has(id) || !f || e.ck!==contentKey(f,c) || e.w!==c.w || !keepIds.has(id)) pbDrop(id);
  }
  pbPub();
}
function pbKick(){ if(PB.filling || PB.failed || !frames.length) return; PB.filling = true; pbFill().catch(()=>{}).then(()=>{ PB.filling = false; }); }
async function pbFill(){
  for(;;){
    if(!frames.length || PB.failed) return;
    const c = pbCtx(), { want, keep } = pbWanted();
    pbPurge(c,want,keep);
    let miss = null, at = -1;
    for(let i=0;i<want.length;i++){ if(!pbGet(want[i],c,true)){ miss = want[i]; at = i; break; } }
    if(miss){
      const need = c.w*c.h*4;
      if(PB.bytes+need > pbCap()){
        // Memory cap: drop the frames furthest ahead first (never the current or next one), then only fill what fits.
        const prot = new Set(want.slice(0,2).map(f=>f.id));
        for(let i=want.length-1;i>=0 && PB.bytes+need>pbCap();i--){ if(!prot.has(want[i].id) && PB.cache.has(want[i].id)) pbDrop(want[i].id); }
        for(const f of keep){ if(PB.bytes+need<=pbCap()) break; pbDrop(f.id); }
        if(PB.bytes+need > pbCap() && at>1) miss = null;
      }
    }
    if(miss){ await pbBuild(miss,c); await sleep(0); continue; }
    if(!playing) return;
    await sleep(15);
  }
}
function pbPub(){
  const cv = $('stage'); cv.dataset.cacheHits = PB.hits; cv.dataset.cacheMisses = PB.misses; cv.dataset.stalls = PB.stalls;
  cv.dataset.cacheBytes = PB.bytes; cv.dataset.cacheCount = PB.cache.size;
}
function pbBufShow(on){
  clearTimeout(PB.bufT); const el = $('buf');
  if(on){ PB.bufT = setTimeout(()=>{ el.classList.add('on'); $('stage').dataset.buffering = '1'; },150); }
  else { el.classList.remove('on'); delete $('stage').dataset.buffering; }
}
// Playback waits here for the next frame in order; it never jumps ahead.
function pbWait(nf,c){
  PB.stall = true; const tok = ++PB.stallTok; PB.stalls++; pbPub(); pbBufShow(true);
  if(audioEl && !rev){ try{ audioEl.pause(); PB.audioPaused = true; }catch(e){} }
  pbKick();
  pbBuild(nf,c).then(()=>{
    if(tok!==PB.stallTok) return;
    PB.stall = false; pbBufShow(false);
    if(!playing) return;
    if(PB.audioPaused){ PB.audioPaused = false; startAudio(); }
    nextAt = performance.now(); step();
  });
}
function pbNoteDraw(ms){
  PB.times.push(ms); if(PB.times.length>10) PB.times.shift();
  if(PB.q!=='auto' || PB.times.length<10 || PB.autoStep>=3) return;
  const avg = PB.times.reduce((a,b)=>a+b,0)/PB.times.length;
  if(avg > 1000/settings().fps){ PB.autoStep++; PB.times.length = 0; } // too slow for the frame budget: smaller proxies
}
// The stage is sized by CSS from the available space, not by the bitmap, so a smaller proxy is just a lighter picture.
function layoutStage(){
  const wrap = $('stageWrap'), cv = $('stage'); const aw = wrap.clientWidth; if(!aw) return;
  const o = outputSize(), asp = o.w/o.h;
  // Height: whatever is left in the window once the player, timeline and frame tools below the preview fit too
  // (an open trim panel may scroll), never below 200 px (less only in very small windows).
  let maxH = innerHeight*0.42;
  const main = $('appmain'), card = wrap.closest('.card');
  if(main && card && main.clientHeight){
    const mr = main.getBoundingClientRect(), wr = wrap.getBoundingClientRect(), cr = card.getBoundingClientRect(), tp = $('trimPanel');
    const tpH = (tp && !tp.hidden) ? tp.getBoundingClientRect().height+12 : 0;
    const fit = main.clientHeight - (wr.top - mr.top + main.scrollTop) - (cr.bottom - wr.bottom - tpH) - 22;
    maxH = Math.max(Math.min(innerHeight*0.56, fit), Math.min(innerHeight*0.32, 200));
  }
  const dw = Math.max(80, Math.min(aw, maxH*asp)), dh = dw/asp;
  cv.style.width = dw+'px'; cv.style.height = dh+'px';
  if(Math.abs(PB.cssW-dw)>1){ PB.cssW = dw; PB.autoStep = 0; }
  PB.lastAsp = asp;
}
if(window.ResizeObserver) new ResizeObserver(()=>{ layoutStage(); }).observe($('stageWrap'));
addEventListener('resize',layoutStage);
function ensurePrev(f){
  const w = pbCtx().fw;
  if(f.prev && f.prev.width===w) return f.prev;
  f.prev = renderFrameCanvas(f,w);
  PB.prevLru = PB.prevLru.filter(x=>x!==f); PB.prevLru.push(f);
  while(PB.prevLru.length>12){ const o = PB.prevLru.shift(); if(o!==f) o.prev = null; }
  return f.prev;
}
function paintStage(src){
  const cv = $('stage'), ctx = cv.getContext('2d'), w = src.width, h = src.height;
  if(cv.width!==w || cv.height!==h){ cv.width = w; cv.height = h; }
  ctx.drawImage(src,0,0);
}
function drawStage(){
  const cv = $('stage'), ctx = cv.getContext('2d');
  const f = frames[sel];
  clearTimeout(PB.refineT);
  if(!f){ ctx.clearRect(0,0,cv.width,cv.height); $('tagN').textContent=''; $('tagS').textContent=''; $('tagS').hidden = true; updateTrimHead(); return; }
  const c = pbCtx();
  if(Math.abs(PB.lastAsp - c.o.w/c.o.h) > 1e-6) layoutStage();
  let src = 'full', e = null;
  if(!PB.failed) e = pbGet(f,c,playing);
  if(playing && e){ paintStage(e.bmp); src = 'bitmap'; }
  else if(!playing && f.prev && f.prev.width===c.fw){ paintStage(f.prev); }       // already refined
  else if(!playing && e){ paintStage(e.bmp); src = 'bitmap'; }                     // buffered bitmap now, refine when stopped
  else paintStage(ensurePrev(f));
  if(playing){ if(src==='bitmap') PB.hits++; else PB.misses++; }
  cv.dataset.drawSrc = src; cv.dataset.proxyW = c.w; cv.dataset.quality = PB.q; cv.dataset.bitmapW = e ? e.w : '';
  pbPub();
  if(!playing && src==='bitmap') PB.refineT = setTimeout(()=>{ if(playing || frames[sel]!==f) return; paintStage(ensurePrev(f)); cv.dataset.drawSrc='full'; cv.dataset.bitmapW=''; },120);
  const act = active(); const pos = act.indexOf(f);
  $('stage').setAttribute('aria-label','Frame '+(frames.indexOf(f)+1)+' of '+frames.length+(f.excluded?', left out':''));
  $('tagN').textContent = f.excluded ? 'Left out' : (pad(pos+1,act.length)+' / '+pad(act.length,act.length));
  const chip = chipFor(f), t = $('tagS');
  t.hidden = !chip;
  if(chip){ t.className = 'tag '+chip[0]; t.textContent = chip[1]; t.title = chip[2]+((f.notes&&f.notes.length)?' ('+f.notes.join(', ')+')':''); }
  updateTrimHead();
  $('aOut').title = $('aOut').ariaLabel = f.excluded ? 'Put back in the animation' : 'Leave out of the animation'; $('aOut').classList.toggle('on',!!f.excluded);
  pbKick();
}
function select(i,center){
  if(!frames.length) return;
  sel = Math.max(0,Math.min(frames.length-1,i));
  drawStage(); updateStrip(!center);
  if(!playing) syncAudioPos();
}
function refreshAll(centerInstant){
  if(PRJ) PRJ.touch();
  if(sel>=frames.length) sel = Math.max(0,frames.length-1);
  buildStrip(); layoutStage(); drawStage(); updateSummary();
  if(centerInstant) updateStrip(true);
}

/* ---------- box selection on the timeline ---------- */
(function(){
  const wrap = $('tlWrap'); let box = null, x0=0, y0=0, base=null, pre=null, pid=0;
  wrap.addEventListener('pointerdown',e=>{
    if(e.button!==0 || e.target.closest('.tl')) return;
    if(e.target.id==='strip'){ const r=e.target.getBoundingClientRect(); if(e.clientY>r.bottom-14) return; } // keep the scrollbar usable
    x0=e.clientX; y0=e.clientY; base = (e.ctrlKey||e.metaKey) ? new Set(selSet) : new Set();
    pre = [...selSet]; pid = e.pointerId;
    box = document.createElement('div'); box.className='marq'; document.body.appendChild(box);
    wrap.setPointerCapture(e.pointerId); e.preventDefault();
    dragCancel = ()=>{ if(!box) return; box.remove(); box=null; try{ wrap.releasePointerCapture(pid); }catch(_){} selSet.clear(); pre.forEach(f=>selSet.add(f)); paintSel(); };
  });
  wrap.addEventListener('pointermove',e=>{
    if(!box) return;
    const l=Math.min(x0,e.clientX), t=Math.min(y0,e.clientY), w=Math.abs(e.clientX-x0), h=Math.abs(e.clientY-y0);
    Object.assign(box.style,{left:l+'px',top:t+'px',width:w+'px',height:h+'px'});
    selSet.clear(); base.forEach(f=>selSet.add(f));
    document.querySelectorAll('#strip .tl').forEach(el=>{
      const r=el.getBoundingClientRect(), f=frames[+el.dataset.i];
      const hit = r.left<l+w && r.right>l && r.top<t+h && r.bottom>t;
      if(hit && f) selSet.add(f);
      el.classList.toggle('multi', !!f && selSet.has(f));
    });
  });
  const end = (e)=>{
    if(!box) return; const moved = box.offsetWidth>4 || box.offsetHeight>4; box.remove(); box=null; dragCancel=null;
    if(!moved){ selSet.clear(); document.querySelectorAll('.tl.multi').forEach(x=>x.classList.remove('multi')); }
    else setStatus(selSet.size+' frame'+(selSet.size===1?'':'s')+' selected.');
  };
  wrap.addEventListener('pointerup',end); wrap.addEventListener('pointercancel',end);
})();

/* ---------- playback ---------- */
function activeIdx(){ const r=[]; frames.forEach((f,i)=>{ if(!f.excluded) r.push(i); }); return r; }
function setPlayIcon(){ $('icoPlay').innerHTML = playing ? '<path d="M6 5h4v14H6zM14 5h4v14h-4z"/>' : '<path d="M8 5v14l11-7z"/>'; }
function play(r){
  const act = rangeIdx(); if(!act.length) return;
  rev = !!r;
  if(!act.includes(sel)) sel = rev ? act[act.length-1] : act[0];
  if(S.loop==='once' && sel===act[rev?0:act.length-1]) sel = rev ? act[act.length-1] : act[0];
  playing = true; dir = rev?-1:1; PB.times.length = 0; setPlayIcon(); drawStage(); updateStrip(false);
  if(!rev) startAudio(); nextAt = performance.now() + 1000/settings().fps; schedule();
}
function pause(){
  playing=false; clearTimeout(timer); stopAudio(); setPlayIcon();
  PB.stall = false; PB.stallTok++; PB.audioPaused = false; pbBufShow(false);
  drawStage(); // show the buffered bitmap straight away, then refine
}
function schedule(){ clearTimeout(timer); timer = setTimeout(step, Math.max(0,nextAt-performance.now())); }
function step(){
  if(!playing || PB.stall) return;
  const act = rangeIdx(); if(!act.length){ pause(); return; }
  let pos = act.indexOf(sel); if(pos<0) pos = 0;
  const nx = advance(act,pos,dir);
  if(!nx){ pause(); return; }
  if(!PB.failed){
    const c = pbCtx(), nf = frames[act[nx.pos]];
    if(!pbGet(nf,c,true)){ pbWait(nf,c); return; } // wait for this frame rather than skipping ahead
  }
  dir = nx.d; sel = act[nx.pos];
  const t0 = performance.now(); drawStage(); updateStrip(false); pbNoteDraw(performance.now()-t0);
  if(nx.wrapped && !rev) restartAudio();
  const iv = 1000/settings().fps; nextAt += iv; if(nextAt < performance.now()-iv) nextAt = performance.now()+iv;
  schedule();
}
$('bPlay').onclick = ()=>{ playing ? pause() : play(); };
$('bPrev').onclick = ()=>{ if(playing) pause(); select(sel-1,true); };
$('bNext').onclick = ()=>{ if(playing) pause(); select(sel+1,true); };
seg('segLoop',v=>{ S.loop=v; });
(function(){
  const btn = $('bQual'), menu = $('qMenu'), items = [...menu.querySelectorAll('button')];
  const names = { auto:'Auto', '1':'Full', '2':'1/2', '3':'1/3', '4':'1/4' };
  const close = (back)=>{ menu.hidden = true; btn.setAttribute('aria-expanded','false'); if(back) btn.focus(); };
  const paint = ()=>{ items.forEach(b=>b.setAttribute('aria-checked', b.dataset.q===PB.q?'true':'false')); $('qBadge').textContent = names[PB.q]; btn.title = btn.ariaLabel = 'Preview quality: '+names[PB.q]; };
  btn.onclick = ()=>{ if(menu.hidden){ menu.hidden = false; btn.setAttribute('aria-expanded','true'); (items.find(b=>b.dataset.q===PB.q)||items[0]).focus(); } else close(true); };
  items.forEach(b=>b.onclick = ()=>{ PB.q = b.dataset.q; PB.autoStep = 0; PB.times.length = 0; try{ localStorage.setItem('lmm.previewQ',PB.q); }catch(e){} paint(); close(true); drawStage(); });
  menu.addEventListener('keydown',e=>{
    const i = items.indexOf(document.activeElement);
    if(e.key==='Escape'){ e.preventDefault(); e.stopPropagation(); close(true); }
    else if(e.key==='ArrowDown'||e.key==='ArrowUp'){ e.preventDefault(); e.stopPropagation(); items[(i+(e.key==='ArrowDown'?1:items.length-1))%items.length].focus(); }
    else if(e.key.startsWith('Arrow')||e.key==='Home'||e.key==='End'){ e.stopPropagation(); }
  });
  document.addEventListener('pointerdown',e=>{ if(!menu.hidden && !e.target.closest('.qwrap')) close(false); });
  paint();
})();

/* ---------- soundtrack ---------- */
function fmtTime(s){ s=Math.round(s); return Math.floor(s/60)+':'+String(s%60).padStart(2,'0'); }
$('btnAudio').onclick = ()=>$('inAudio').click();
$('inAudio').onchange = (e)=>{
  const f = e.target.files[0]; e.target.value=''; if(!f) return;
  if(audioUrl) URL.revokeObjectURL(audioUrl);
  audioFile = f; audioUrl = URL.createObjectURL(f);
  audioEl = new Audio(audioUrl); audioEl.preload='auto';
  audioEl.onloadedmetadata = updateAudioHint;
  $('audioChip').innerHTML = '';
  const chip = document.createElement('span'); chip.className='chip';
  const nm = document.createElement('span'); nm.textContent = '♫ '+f.name;
  const x = document.createElement('button'); x.textContent='×'; x.title='Remove the soundtrack';
  x.onclick = ()=>{ stopAudio(); audioFile=null; audioEl=null; if(audioUrl) URL.revokeObjectURL(audioUrl); audioUrl=null; $('audioChip').textContent=''; $('fadeBox').style.display='none'; $('audioHint').textContent=''; };
  chip.append(nm,x); $('audioChip').appendChild(chip);
  $('fadeBox').style.display='inline';
  updateAudioHint();
};
function updateAudioHint(){
  if(!audioEl) return;
  const d = audioEl.duration; const vid = rangeFrames().length / settings().fps;
  $('audioHint').textContent = isFinite(d) ? 'Music '+fmtTime(d)+', animation '+vid.toFixed(1)+' s. The music is cut to the length of the animation.' : '';
}
function startAudio(){
  if(!audioEl) return;
  syncAudioPos();
  const p = audioEl.play(); if(p && p.catch) p.catch(()=>{ $('audioHint').textContent='Your browser blocked the sound preview. The soundtrack is still included in the exported video.'; });
}
function stopAudio(){ if(audioEl){ try{ audioEl.pause(); }catch(e){} } }
function restartAudio(){ if(audioEl){ try{ audioEl.currentTime = 0; if(playing) audioEl.play().catch(()=>{}); }catch(e){} } }
function syncAudioPos(){
  if(!audioEl) return;
  const pos = Math.max(0, rangeIdx().indexOf(sel));
  try{ const t = pos / settings().fps; audioEl.currentTime = isFinite(audioEl.duration) ? Math.min(t, audioEl.duration-0.05) : t; }catch(e){}
}

/* ---------- frame actions ---------- */
$('aSelAll').onclick = selectAll;
$('aUndo').onclick = ()=>undo(); $('aRedo').onclick = ()=>redo();
$('aAdjust').onclick = ()=>{ if(frames[sel]) openEditor(sel); };
function flipFrame(f){ f.rot=(f.rot+2)%4; f.edited=true; f.thumb=null; f.prev=null; blobCache.delete(f.id); }
// Frame-wide tools act on the selection, or on every frame when nothing is selected.
function targetFrames(){ return selSet.size ? frames.filter(f=>selSet.has(f)) : frames.slice(); }
$('aFlip').onclick = ()=>{
  const list = targetFrames(); if(!list.length) return;
  pushUndo(); list.forEach(flipFrame); refreshAll(true);
  setStatus(list.length+' frame'+(list.length===1?'':'s')+' turned upside down'+(selSet.size?'.':' (all frames).'));
};
function reverseFrames(set, all){
  const cur = frames[sel];
  const idx = []; frames.forEach((f,i)=>{ if(all || set.has(f)) idx.push(i); });
  if(idx.length<2){ setStatus('Select at least two frames to reverse them.'); return; }
  pushUndo();
  const vals = idx.map(i=>frames[i]).reverse(); idx.forEach((i,k)=>{ frames[i] = vals[k]; });
  sel = Math.max(0,frames.indexOf(cur)); refreshAll(true);
  setStatus(idx.length+' frame'+(idx.length===1?'':'s')+' reversed'+(all?' (all frames).':'.'));
}
$('aReverse').onclick = ()=>reverseFrames(selSet, !selSet.size);
$('edFlip').onclick = ()=>{ pushUndo(); flipFrame(edF); drawEditorPreview(); };
$('aOut').onclick = ()=>{ const f=frames[sel]; if(!f) return; pushUndo(); f.excluded=!f.excluded; refreshAll(); };
const plural = (n,w)=>n+' '+w+(n===1?'':'s');

/* ---------- zoom on the preview: drives the Trim inset, so exports match what you see ---------- */
// Zooming out shows the printed paper around the frame (negative inset, filled with paper colour where the photo ends).
// Zooming in comes back to the normal framing; past that, Zoom in opens Adjust corners enlarged, for precise corners.
const TRIM_DEF = 0.4;
let zoomPend = null, zoomT = 0, zoomHinted = false;
const trimNow = ()=> zoomPend!=null ? zoomPend : +$('sTrim').value;
function updateZoomUi(v){
  if(v==null) v = trimNow();
  const z = $('vZoom'), out = v<0;
  z.textContent = Math.round(100*(1-2*TRIM_DEF/100)/(1-2*v/100))+'%'; z.classList.toggle('out',out);
  const tz = $('tagZ'); tz.hidden = !out; tz.textContent = out ? 'Paper showing, '+Math.abs(v).toFixed(1)+'%' : '';
  $('aZoomOut').disabled = v <= +$('sTrim').min + 1e-6;
  const zi = $('aZoomIn'), atDef = v >= TRIM_DEF - 1e-6;
  const lab = atDef ? 'Zoom in: open Adjust corners enlarged, to place the corners precisely' : 'Zoom in: back towards the frame';
  zi.title = lab+' (plus key)'; zi.setAttribute('aria-label', lab);
}
function setTrimSoon(v){
  const el = $('sTrim'); v = Math.max(+el.min, Math.min(+el.max, Math.round(v*10)/10));
  if(v===trimNow()) return;
  zoomPend = v; updateZoomUi(v);
  const cur = +el.value, sc = (1-2*cur/100)/(1-2*v/100), cv = $('stage');
  cv.style.transform = (!playing && Math.abs(sc-1)>1e-3) ? 'scale('+sc.toFixed(4)+')' : ''; // instant feedback; the real render follows when the wheel rests
  clearTimeout(zoomT); zoomT = setTimeout(commitZoom, 220);
}
function commitZoom(){
  clearTimeout(zoomT); zoomT = 0;
  const v = zoomPend; zoomPend = null; $('stage').style.transform = '';
  if(v==null) return;
  const el = $('sTrim');
  if(+el.value!==v){ el.value = v; el.dispatchEvent(new Event('input',{bubbles:true})); } else updateZoomUi();
}
function zoomBy(d){ // d < 0 zooms out
  if(!frames.length) return;
  const v = trimNow(), top = Math.max(TRIM_DEF, +$('sTrim').value);
  if(d>0 && v>=top-1e-6){ if(!zoomHinted){ zoomHinted = true; setStatus('To look closer, use Zoom in or Adjust corners (E): the photo opens enlarged so you can place the corners precisely.'); } return; }
  setTrimSoon(d>0 ? Math.min(top, v+d) : v+d);
}
$('aZoomOut').onclick = ()=>zoomBy(-2);
$('aZoomIn').onclick = ()=>{
  if(!frames.length) return;
  if(trimNow() < TRIM_DEF-1e-6){ setTrimSoon(Math.min(TRIM_DEF, trimNow()+2)); return; }
  commitZoom(); openEditor(sel,{zoom:2.5});
};
$('stageWrap').addEventListener('wheel',e=>{
  if(!frames.length || e.ctrlKey) return;
  e.preventDefault();
  const px = e.deltaY*(e.deltaMode===1?33:e.deltaMode===2?400:1);
  if(!px) return;
  zoomBy(-(px/100)*(e.shiftKey?0.2:1)); // one wheel notch: 1% of the frame
},{passive:false});
// Anything else you do (export, settings, keys) first applies a zoom still waiting for the wheel to rest.
document.addEventListener('pointerdown',e=>{ if(zoomPend!=null && !(e.target.closest && e.target.closest('#stageWrap,.zoomgrp'))) commitZoom(); },true);
document.addEventListener('keydown',()=>{ if(zoomPend!=null) commitZoom(); },true);

/* ---------- right-click menu on the frames selected on the timeline ---------- */
const CM = { list:[], back:null };
function copyFrame(f){ return Object.assign({}, f, { id:nextId++, corners:f.corners.map(p=>p.slice()), auto:f.auto ? f.auto.map(p=>p.slice()) : f.auto, notes:(f.notes||[]).slice(), thumb:null, prev:null }); }
function canShift(set,d){
  for(let i=0;i<frames.length;i++){ const j = i+d; if(set.has(frames[i]) && j>=0 && j<frames.length && !set.has(frames[j])) return true; }
  return false;
}
function shiftFrames(set,d){ // moves every chosen frame one place; a block moves together
  const n = frames.length, sw = (i,j)=>{ const t = frames[i]; frames[i] = frames[j]; frames[j] = t; };
  if(d<0){ for(let i=1;i<n;i++) if(set.has(frames[i]) && !set.has(frames[i-1])) sw(i,i-1); }
  else { for(let i=n-2;i>=0;i--) if(set.has(frames[i]) && !set.has(frames[i+1])) sw(i,i+1); }
}
// Duplicate: each run of chosen frames is copied right after itself (one frame: held twice as long; a run: repeated).
// The copies point at the same photo, so they add no disk space, and they are saved and exported like any other frame.
function duplicateFrames(list){
  const set = new Set(list), out = [], copies = [];
  for(let i=0;i<frames.length;){
    if(!set.has(frames[i])){ out.push(frames[i++]); continue; }
    const run = []; while(i<frames.length && set.has(frames[i])) run.push(frames[i++]);
    const cp = run.map(copyFrame); out.push(...run,...cp); copies.push(...cp);
  }
  pushUndo(); frames.splice(0,frames.length,...out);
  const hadSel = selSet.size>0; selSet.clear(); if(hadSel) copies.forEach(f=>selSet.add(f));
  sel = frames.indexOf(copies[0]); refreshAll(true);
  setStatus(plural(copies.length,'frame')+' duplicated. The copies use the same photo, so they take no extra space.');
}
function deleteFrames(list){
  const set = new Set(list), cur = frames[sel], first = Math.min(...list.map(f=>frames.indexOf(f)));
  pushUndo();
  list.forEach(f=>{ blobCache.delete(f.id); selSet.delete(f); });
  frames.splice(0,frames.length,...frames.filter(f=>!set.has(f)));
  sel = set.has(cur) ? Math.max(0,Math.min(first,frames.length-1)) : Math.max(0,frames.indexOf(cur));
  refreshAll(true);
  setStatus(plural(list.length,'frame')+' deleted. Ctrl+Z brings '+(list.length===1?'it':'them')+' back.');
}
function ctxOpen(){ return !$('tlMenu').hidden; }
function openCtx(x,y,list,back){
  if(playing) pause();
  commitZoom();
  CM.list = list; CM.back = back || null; CM.top = $('appmain').scrollTop;
  const m = $('tlMenu'), n = list.length, set = new Set(list);
  $('tlMenuHead').textContent = n===1 ? 'Frame '+(frames.indexOf(list[0])+1)+' of '+frames.length : n+' frames selected';
  $('cmAdjust').disabled = n!==1;
  $('cmRev').disabled = n<2;
  $('cmEarlier').disabled = !canShift(set,-1); $('cmLater').disabled = !canShift(set,1);
  $('cmHide').querySelector('span').textContent = list.every(f=>f.excluded) ? 'Show again (put back in)' : 'Hide (leave out)';
  m.style.left = '0px'; m.style.top = '0px'; m.hidden = false;
  const r = m.getBoundingClientRect();
  m.style.left = Math.max(6,Math.min(x, innerWidth-r.width-6))+'px';
  m.style.top = Math.max(6,Math.min(y, innerHeight-r.height-6))+'px';
  const first = [...m.querySelectorAll('button')].find(b=>!b.disabled); if(first) first.focus();
}
function focusActiveTl(){ const el = $('strip').children[sel]; if(el && !edF) try{ el.focus({preventScroll:true}); }catch(_){} }
function closeCtx(refocus){
  const m = $('tlMenu'); if(m.hidden) return;
  m.hidden = true;
  if(refocus){ if(CM.back && document.contains(CM.back)) try{ CM.back.focus({preventScroll:true}); }catch(_){} else focusActiveTl(); }
}
function cmDo(fn){
  const list = CM.list.filter(f=>frames.includes(f)); closeCtx(true);
  if(!list.length) return;
  fn(list); if(!edF) focusActiveTl();
}
$('cmAdjust').onclick = ()=>cmDo(l=>openEditor(frames.indexOf(l[0])));
$('cmFlip').onclick = ()=>cmDo(l=>{ pushUndo(); l.forEach(flipFrame); refreshAll(true); setStatus(plural(l.length,'frame')+' turned upside down.'); });
$('cmEarlier').onclick = ()=>cmDo(l=>{ const cur = frames[sel]; pushUndo(); shiftFrames(new Set(l),-1); sel = frames.indexOf(cur); refreshAll(true); });
$('cmLater').onclick = ()=>cmDo(l=>{ const cur = frames[sel]; pushUndo(); shiftFrames(new Set(l),1); sel = frames.indexOf(cur); refreshAll(true); });
$('cmRev').onclick = ()=>cmDo(l=>reverseFrames(new Set(l),false));
$('cmDup').onclick = ()=>cmDo(duplicateFrames);
$('cmDel').onclick = ()=>cmDo(deleteFrames);
$('cmHide').onclick = ()=>cmDo(l=>{
  const back = l.every(f=>f.excluded); pushUndo(); l.forEach(f=>{ f.excluded = !back; }); refreshAll(true);
  setStatus(plural(l.length,'frame')+(back?' put back in the animation.':' hidden. They stay on the timeline, greyed out, and are left out of the video.'));
});
// Right-click a frame: the menu acts on the selection if that frame is part of it, otherwise on that frame alone.
$('strip').addEventListener('contextmenu',e=>{
  const el = e.target.closest && e.target.closest('.tl'); if(!el) return;
  e.preventDefault();
  const i = +el.dataset.i, f = frames[i]; if(!f) return;
  let list;
  if(selSet.size && selSet.has(f)) list = frames.filter(x=>selSet.has(x));
  else { if(selSet.size){ selSet.clear(); paintSel(); } if(playing) pause(); select(i,true); list = [f]; }
  openCtx(e.clientX, e.clientY, list, $('strip').children[frames.indexOf(f)] || null);
});
// Keyboard: the context-menu key or Shift+F10 opens the same menu for the selection, or the current frame.
document.addEventListener('keydown',e=>{
  if(!(e.key==='ContextMenu' || (e.key==='F10' && e.shiftKey))) return;
  if(document.body.dataset.view!=='asm' || edF || !frames.length || ctxOpen()) return;
  const t = e.target, tag = (t && t.tagName) || '';
  if(/INPUT|SELECT|TEXTAREA/.test(tag) || document.querySelector('.askov,.modal.open')) return;
  e.preventDefault();
  const onTl = t && t.closest && t.closest('#strip .tl');
  if(onTl && frames[+onTl.dataset.i] && !(selSet.size && selSet.has(frames[+onTl.dataset.i]))){ selSet.clear(); paintSel(); select(+onTl.dataset.i,true); }
  const list = selSet.size ? frames.filter(x=>selSet.has(x)) : [frames[sel]];
  const el = $('strip').children[frames.indexOf(list[0])] || $('strip');
  const r = el.getBoundingClientRect();
  openCtx(r.left + r.width/2, r.top + r.height/2, list, el);
});
$('tlMenu').addEventListener('keydown',e=>{
  const items = [...$('tlMenu').querySelectorAll('button:not(:disabled)')], i = items.indexOf(document.activeElement);
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){ e.preventDefault(); e.stopPropagation(); if(items.length) items[(i+(e.key==='ArrowDown'?1:items.length-1)+items.length)%items.length].focus(); }
  else if(e.key==='Home'||e.key==='End'){ e.preventDefault(); e.stopPropagation(); if(items.length) items[e.key==='Home'?0:items.length-1].focus(); }
  else if(e.key==='Tab'){ e.preventDefault(); closeCtx(true); }
  else if(e.key!=='Escape' && e.key!=='Enter' && e.key!==' '){ e.stopPropagation(); }
});
document.addEventListener('pointerdown',e=>{ if(ctxOpen() && !(e.target.closest && e.target.closest('#tlMenu'))) closeCtx(false); },true);
addEventListener('resize',()=>closeCtx(false));
$('appmain').addEventListener('scroll',()=>{ if(ctxOpen() && Math.abs($('appmain').scrollTop-CM.top)>24) closeCtx(false); },{passive:true});

/* ---------- inputs ---------- */
['btnFolder','btnFolder2'].forEach(id=>$(id).onclick=()=>$('inFolder').click());
['btnFiles','btnFiles2'].forEach(id=>$(id).onclick=()=>$('inFiles').click());
$('inFolder').onchange = (e)=>{ ingest([...e.target.files]); e.target.value=''; };
$('inFiles').onchange = (e)=>{ ingest([...e.target.files]); e.target.value=''; };
async function readEntries(entry,out){
  if(entry.isFile){ await new Promise(res=>entry.file(f=>{ out.push(f); res(); },res)); }
  else if(entry.isDirectory){
    const reader = entry.createReader();
    for(;;){
      const batch = await new Promise(res=>reader.readEntries(res,()=>res([])));
      if(!batch.length) break;
      for(const e of batch) await readEntries(e,out);
    }
  }
}
const drop = $('drop');
['dragenter','dragover'].forEach(ev=>drop.addEventListener(ev,e=>{ e.preventDefault(); drop.classList.add('over'); }));
['dragleave','drop'].forEach(ev=>drop.addEventListener(ev,e=>{ e.preventDefault(); drop.classList.remove('over'); }));
async function handleDrop(e){
  e.preventDefault();
  const out = []; const its = e.dataTransfer.items;
  if(its && its.length && its[0].webkitGetAsEntry){
    const entries = [...its].map(i=>i.webkitGetAsEntry()).filter(Boolean);
    for(const en of entries) await readEntries(en,out);
  } else out.push(...e.dataTransfer.files);
  // Drop anywhere: a video goes to Prepare, anything else to Assemble. No tool to pick first.
  const vid = out.find(f=>/^video\//.test(f.type)||/\.(mp4|mov|webm|m4v|mkv)$/i.test(f.name));
  if(vid){ setView('prep'); prepLoad(vid); return; }
  setView('asm');
  ingest(out);
}
drop.addEventListener('drop',handleDrop);
window.addEventListener('dragover',e=>{ if(dragIdx<0) e.preventDefault(); });
window.addEventListener('drop',e=>{ if(dragIdx<0 && !e.defaultPrevented) { e.preventDefault(); handleDrop(e); } });

let clearArmed = false;
$('btnClear').onclick = ()=>{
  const b = $('btnClear');
  if(!clearArmed){ clearArmed=true; b.textContent='Click again to clear everything'; setTimeout(()=>{ clearArmed=false; b.textContent='Start again'; },3000); return; }
  pause(); photos=[]; frames=[]; sel=0; blobCache.clear(); clearArmed=false; b.textContent='Start again';
  document.body.classList.remove('compact'); setStatus(''); refreshAll(true);
};

/* ---------- settings events ---------- */
function settingsChanged(){ resetCanvases(); refreshAll(true); }
seg('segOrient',v=>{ S.orient=v; settingsChanged(); });
seg('segRes',v=>{ S.res=v; settingsChanged(); });
['sAspect','sTurn','sFmt','sPrefix'].forEach(id=>$(id).addEventListener('input',settingsChanged));
$('sTrim').addEventListener('input',()=>{ const v=+$('sTrim').value; if(zoomPend!=null){ zoomPend = null; clearTimeout(zoomT); $('stage').style.transform=''; } $('vTrim').textContent = v===0 ? 'none' : Math.abs(v).toFixed(1)+'% '+(v>0?'in':'out'); updateZoomUi(v); settingsChanged(); });
$('sSens').addEventListener('input',()=>{ $('vSens').textContent=(+$('sSens').value).toFixed(2); });
makeKnob($('kTrim'),$('sTrim'),{label:'Trim the edges. Turn right to cut into the frame, left to show beyond it. Double-click to reset.'});
makeKnob($('kFps'),$('sFps'),{label:'Speed, frames per second'});
updateZoomUi();
makeKnob($('kSens'),$('sSens'),{label:'Edge detection sensitivity'});
$('sFps').addEventListener('input',()=>{ $('vFps').textContent=$('sFps').value+' fps'; updateSummary(); updateAudioHint(); });
$('sSort').addEventListener('change',()=>{ sortFrames(); refreshAll(true); });
$('btnRedetect').onclick = async ()=>{
  // Photos with frames changed by hand, or with duplicated frames (two frames sharing one spot on the sheet), are left as they are.
  const dupd = new Set(), seen = new Set();
  frames.forEach(f=>{ const k = f.photo.id+'|'+f.sheetIdx; if(seen.has(k)) dupd.add(f.photo); seen.add(k); });
  const todo = photos.filter(p=>!dupd.has(p) && !frames.some(f=>f.photo===p && f.edited));
  if(!todo.length){ setStatus('Every photo has manual edits, so nothing was changed.'); return; }
  setBar('bar',0);
  for(let i=0;i<todo.length;i++){
    setStatus('Finding frames again: '+(i+1)+' of '+todo.length);
    try{ insertFramesFor(todo[i], await analysePhoto(todo[i])); }catch(e){}
    setBar('bar',(i+1)/todo.length); await sleep(0);
  }
  setBar('bar',null); setStatus('Done. '+frames.length+' frames.'); blobCache.clear(); refreshAll(true);
};

/* ---------- summary ---------- */
function updateSummary(){
  if(PRJ) PRJ.touch();
  const act = active(); const s = settings(); const o = outputSize();
  const check = act.filter(f=>f.conf<0.7 && !f.edited).length;
  $('vRes').textContent = o.w+' \u00d7 '+o.h+(S.res==='auto'?' (auto)':'');
  const rg = rangeFrames(), ranged = rg.length!==act.length;
  $('summary').innerHTML = '<b>'+rg.length+'</b> frames'+(ranged?' (of '+act.length+')':'')+' &middot; <b>'+(rg.length/s.fps).toFixed(1)+' s</b> at '+s.fps+' fps &middot; <b>'+o.w+'&times;'+o.h+'</b>'+(check?' &middot; <b style="color:var(--yellow)">'+check+' to check</b>':'');
  $('ffcmd').textContent = 'ffmpeg -framerate '+s.fps+' -i '+s.prefix+'%0'+Math.max(3,String(rg.length||1).length)+'d.'+s.fmt+' -i music.mp3 -c:v libx264 -pix_fmt yuv420p -c:a aac -shortest stopmotion.mp4';
  $('btnVideo').disabled = !act.length || !('VideoEncoder' in window);
  updateTrimPanel();
  $('btnVideo').title = ('VideoEncoder' in window) ? '' : 'Use Chrome or Edge to make the MP4 here';
  $('btnZip').disabled = !act.length; if($('btnSaveDir')) $('btnSaveDir').disabled = !act.length;
}

/* ---------- corner editor ---------- */
let edF = null, edImg = null, edScale = 1, lastFocus = null;
const SVGNS = 'http://www.w3.org/2000/svg';
async function openEditor(i,opt){
  const f = frames[i]; if(!f) return;
  if(playing) pause();
  closeCtx(false); commitZoom();
  setEdZoom(1);
  sel = i; edF = f; edImg = null;
  if(!$('editor').classList.contains('open')){ lastFocus = document.activeElement; }
  $('editor').classList.add('open'); document.body.style.overflow='hidden';
  $('edDone').focus();
  $('edTitle').textContent = f.photo.name;
  const st = $('edStage'); st.width=10; st.height=10;
  clearOverlay();
  try{
    const full = await decodeFile(f.photo.file, 1500);
    if(edF!==f) return;
    st.width=full.width; st.height=full.height;
    st.getContext('2d').putImageData(new ImageData(full.data,full.width,full.height),0,0);
    edImg = {data:full.data,width:full.width,height:full.height};
    edScale = full.width / f.photo.nw;
    buildOverlay(); drawEditorPreview();
    if(opt && opt.zoom>1){ // open enlarged: the whole frame filling the view, or, when it already fills the photo, its top-left corner
      const q = f.corners, xs = q.map(p=>p[0]/f.photo.nw), ys = q.map(p=>p[1]/f.photo.nh);
      const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
      const fit = Math.min(4, 0.86/Math.max(x1-x0, y1-y0, 0.01));
      if(fit>=1.3) setEdZoom(fit,null,null,[(x0+x1)/2,(y0+y1)/2]);
      else setEdZoom(opt.zoom,null,null,[xs[0],ys[0]]);
    }
  }catch(e){ $('edInfo').textContent='Could not open this photo.'; }
}
function clearOverlay(){ const s=$('stageBox').querySelector('svg'); if(s) s.remove(); $('handles').textContent=''; }
function buildOverlay(){
  clearOverlay();
  const ph = edF.photo;
  const svg = document.createElementNS(SVGNS,'svg'); svg.style.cssText='position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
  svg.setAttribute('viewBox','0 0 1000 1000'); svg.setAttribute('preserveAspectRatio','none');
  frames.forEach((fr,idx)=>{
    if(fr.photo!==ph) return;
    const pg = document.createElementNS(SVGNS,'polygon');
    pg.dataset.id = fr.id; pg.style.pointerEvents='all'; pg.style.cursor='pointer';
    pg.setAttribute('vector-effect','non-scaling-stroke');
    pg.addEventListener('click',()=>{ if(fr!==edF){ openEditor(idx); } });
    svg.appendChild(pg);
  });
  $('edInner').insertBefore(svg,$('handles'));
  const hb = $('handles');
  for(let i=0;i<4;i++){
    const h = document.createElement('div'); h.className='handle'; hb.appendChild(h);
    h.tabIndex = 0; h.setAttribute('role','button'); h.setAttribute('aria-label',['Top left','Top right','Bottom right','Bottom left'][i]+' corner. Use the arrow keys to move it. Hold Shift to move faster.');
    h.addEventListener('keydown',e=>{
      const k = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key]; if(!k) return;
      e.preventDefault(); e.stopPropagation();
      pushUndo(); const st = (e.shiftKey?0.01:0.002);
      const p = edF.corners[i];
      edF.corners[i] = [Math.min(ph.nw,Math.max(0,p[0]+k[0]*st*ph.nw)), Math.min(ph.nh,Math.max(0,p[1]+k[1]*st*ph.nh))];
      edF.edited = true; edF.thumb=null; edF.prev=null; blobCache.delete(edF.id);
      placeOverlay(); drawEditorPreview();
    });
    h.addEventListener('pointerdown',e=>{
      e.preventDefault(); h.setPointerCapture(e.pointerId); h.classList.add('drag'); pushUndo(); const mark = undoStack.length-1, c0 = edF.corners[i].slice(), ed0 = edF.edited, pid = e.pointerId, fr0 = edF;
      // Snap targets: this photo's other frame corners, this frame's first detected corners, and the photo's own corners.
      const targets = [[0,0],[ph.nw,0],[ph.nw,ph.nh],[0,ph.nh]];
      frames.forEach(fr=>{ if(fr.photo===ph){ if(fr!==edF) fr.corners.forEach(p=>targets.push(p)); else if(fr.auto) targets.push(fr.auto[i]); } });
      const mv = (ev)=>{
        const r = $('edStage').getBoundingClientRect();
        const x = Math.min(1,Math.max(0,(ev.clientX-r.left)/r.width)), y = Math.min(1,Math.max(0,(ev.clientY-r.top)/r.height));
        let px = x*ph.nw, py = y*ph.nh;
        if(!ev.altKey){ // hold Alt to move freely
          const lim = ph.nw*0.025; let best = null, bd = lim;
          targets.forEach(t=>{ const d = Math.hypot(t[0]-px,t[1]-py); if(d<bd){ bd=d; best=t; } });
          if(best){ px=best[0]; py=best[1]; h.classList.add('snap'); } else h.classList.remove('snap');
        }
        edF.corners[i] = [px, py]; edF.edited = true; edF.thumb=null; edF.prev=null; blobCache.delete(edF.id);
        placeOverlay(); drawEditorPreview();
      };
      const up = ()=>{ dragCancel = null; h.classList.remove('drag'); h.removeEventListener('pointermove',mv); h.removeEventListener('pointerup',up); };
      dragCancel = ()=>{
        h.removeEventListener('pointermove',mv); h.removeEventListener('pointerup',up); try{ h.releasePointerCapture(pid); }catch(_){}
        h.classList.remove('drag','snap'); undoStack.length = Math.min(undoStack.length, mark);
        fr0.corners[i] = c0; fr0.edited = ed0; fr0.thumb=null; fr0.prev=null; blobCache.delete(fr0.id);
        if(edF===fr0){ placeOverlay(); drawEditorPreview(); }
      };
      h.addEventListener('pointermove',mv); h.addEventListener('pointerup',up);
    });
  }
  placeOverlay();
}
function placeOverlay(){
  const ph = edF.photo; const hs = $('handles').children;
  edF.corners.forEach((p,i)=>{ if(hs[i]){ hs[i].style.left=(p[0]/ph.nw*100)+'%'; hs[i].style.top=(p[1]/ph.nh*100)+'%'; } });
  const svg = $('stageBox').querySelector('svg'); if(!svg) return;
  svg.querySelectorAll('polygon').forEach(pg=>{
    const fr = frames.find(x=>String(x.id)===pg.dataset.id); if(!fr) return;
    pg.setAttribute('points', fr.corners.map(p=>(p[0]/ph.nw*1000)+','+(p[1]/ph.nh*1000)).join(' '));
    const cur = fr===edF;
    pg.setAttribute('fill', cur?'rgba(255,200,61,.14)':'rgba(25,195,176,.10)');
    pg.setAttribute('stroke', cur?'#ffc83d':'#19c3b0'); pg.setAttribute('stroke-width', cur?3:2);
    pg.setAttribute('stroke-dasharray', cur?'':'8 6');
  });
}
function drawEditorPreview(){
  if(!edImg||!edF) return;
  if(PRJ) PRJ.touch();
  const o = outputSize(); const tw = 480, th = Math.round(480*o.h/o.w);
  const cs = edF.corners.map(p=>[p[0]*edScale,p[1]*edScale]);
  const out = C.warpQuad(edImg, C.rotateCorners(cs, rotationFor(edF)), tw, th, settings().trim);
  const pc = $('prevCanvas'); pc.width=tw; pc.height=th; pc.getContext('2d').putImageData(new ImageData(out.data,tw,th),0,0);
  const q = C.quadSize(edF.corners);
  $('edInfo').textContent = 'Frame '+(frames.indexOf(edF)+1)+' of '+frames.length+' | '+Math.round(q.w)+' x '+Math.round(q.h)+' px'+((edF.notes&&edF.notes.length)?' | '+edF.notes.join(', '):'');
  $('edExcl').textContent = edF.excluded?'Put back in':'Leave out';
}
function closeEditor(){
  setEdZoom(1);
  $('editor').classList.remove('open'); document.body.style.overflow='';
  clearOverlay(); edF=null; edImg=null; refreshAll(true);
  if(lastFocus && lastFocus.focus){ try{ lastFocus.focus(); }catch(e){} }
}
function stepEditor(d){ const i = frames.indexOf(edF)+d; if(frames[i]) openEditor(i); }
$('edDone').onclick = closeEditor;
$('edPrev').onclick = ()=>stepEditor(-1);
$('edNext').onclick = ()=>stepEditor(1);
$('edRot').onclick = ()=>{ pushUndo(); edF.rot=(edF.rot+1)%4; edF.edited=true; edF.thumb=null; edF.prev=null; blobCache.delete(edF.id); drawEditorPreview(); };
$('edExcl').onclick = ()=>{ pushUndo(); edF.excluded=!edF.excluded; drawEditorPreview(); };
$('edReset').onclick = async ()=>{
  const ph = edF.photo; const at = frames.indexOf(edF);
  try{ const nf = await analysePhoto(ph); pushUndo(); insertFramesFor(ph,nf); blobCache.clear(); const idx = frames.findIndex(x=>x.photo===ph); openEditor(idx>=0?idx:0); }catch(e){}
};
$('edAdd').onclick = ()=>{
  const ph = edF.photo; const q = C.quadSize(edF.corners);
  const w = q.w, h = q.h; const cx = ph.nw/2, cy = ph.nh/2;
  const sc = Math.min(1, 0.5*ph.nw/w, 0.5*ph.nh/h);
  const hw = w*sc/2, hh = h*sc/2;
  const nf = { id:nextId++, photo:ph, sheetIdx:99, corners:[[cx-hw,cy-hh],[cx+hw,cy-hh],[cx+hw,cy+hh],[cx-hw,cy+hh]], conf:1, notes:['Added by hand'], rot:0, excluded:false, edited:true, thumb:null, prev:null };
  pushUndo(); const at = frames.indexOf(edF)+1; frames.splice(at,0,nf); openEditor(at);
};
$('edDel').onclick = ()=>{
  pushUndo(); const at = frames.indexOf(edF); const ph = edF.photo;
  blobCache.delete(edF.id); frames.splice(at,1);
  if(!frames.length){ closeEditor(); return; }
  openEditor(Math.min(at,frames.length-1));
};
window.addEventListener('resize',()=>{ if(edF){ setEdZoom(1); placeOverlay(); } });
// Zoom in the corner editor: the mouse wheel zooms around the pointer, +/- keys and the buttons around the middle,
// dragging the photo (not a dot) pans. The view box keeps its size; the photo grows inside it and scrolls.
let edZoom = 1, edBase = null;
function setEdZoom(z,cx,cy,focus){
  const box = $('stageBox'), cv = $('edStage');
  z = Math.max(1,Math.min(8,Math.round(z*100)/100));
  if(z===1){
    edZoom = 1; edBase = null; box.classList.remove('zoomed'); box.style.width = box.style.height = ''; cv.style.width = cv.style.height = '';
  } else {
    const r = cv.getBoundingClientRect(); if(!r.width || !r.height) return;
    if(!edBase){ edBase = { w:r.width, h:r.height }; }
    const b0 = box.getBoundingClientRect();
    const px = cx==null ? b0.width/2 : cx-b0.left, py = cy==null ? b0.height/2 : cy-b0.top;
    const fx = focus ? focus[0] : (px + box.scrollLeft)/(edBase.w*edZoom), fy = focus ? focus[1] : (py + box.scrollTop)/(edBase.h*edZoom);
    edZoom = z; box.classList.add('zoomed');
    box.style.width = edBase.w+'px'; box.style.height = edBase.h+'px';
    cv.style.width = (edBase.w*z)+'px'; cv.style.height = (edBase.h*z)+'px';
    box.scrollLeft = fx*edBase.w*z - px; box.scrollTop = fy*edBase.h*z - py;
  }
  $('edZoomV').textContent = Math.round(edZoom*100)+'%';
  $('edZoomOut').disabled = edZoom<=1; $('edZoomIn').disabled = edZoom>=8;
}
$('edZoomIn').onclick = ()=>setEdZoom(edZoom*1.5);
$('edZoomOut').onclick = ()=>setEdZoom(edZoom/1.5);
$('stageBox').addEventListener('wheel',e=>{
  if(!edF || !edImg) return; e.preventDefault();
  const px = e.deltaY*(e.deltaMode===1?33:e.deltaMode===2?400:1); if(!px) return;
  setEdZoom(edZoom*Math.pow(1.0015,-px), e.clientX, e.clientY);
},{passive:false});
(function(){ // pan a zoomed photo by dragging it
  const box = $('stageBox'); let pan = null;
  box.addEventListener('pointerdown',e=>{ if(edZoom<=1 || e.button!==0 || e.target!==$('edStage')) return; pan = { x:e.clientX, y:e.clientY, l:box.scrollLeft, t:box.scrollTop, id:e.pointerId }; box.setPointerCapture(e.pointerId); box.style.cursor = 'grabbing'; });
  box.addEventListener('pointermove',e=>{ if(!pan) return; box.scrollLeft = pan.l-(e.clientX-pan.x); box.scrollTop = pan.t-(e.clientY-pan.y); });
  const end = ()=>{ if(!pan) return; try{ box.releasePointerCapture(pan.id); }catch(_){} pan = null; box.style.cursor = ''; };
  box.addEventListener('pointerup',end); box.addEventListener('pointercancel',end);
})();
setEdZoom(1);

/* ---------- keyboard ---------- */
document.addEventListener('keydown',e=>{
  if(e.key==='Tab' && edF){
    const f = [...$('editor').querySelectorAll('button,[tabindex="0"]')].filter(x=>x.offsetParent!==null);
    if(f.length){ const first=f[0], last=f[f.length-1];
      if(e.shiftKey && document.activeElement===first){ e.preventDefault(); last.focus(); }
      else if(!e.shiftKey && document.activeElement===last){ e.preventDefault(); first.focus(); } }
  }
});
document.addEventListener('keydown',e=>{
  const t = e.target, tag = t.tagName||'';
  if(/INPUT|SELECT|TEXTAREA/.test(tag) || t.isContentEditable) return;
  if(edF){
    if(e.key==='+'||e.key==='='){ e.preventDefault(); setEdZoom(edZoom*1.5); return; }
    if(e.key==='-'||e.key==='_'){ e.preventDefault(); setEdZoom(edZoom/1.5); return; }
    if(e.key==='0'){ e.preventDefault(); setEdZoom(1); return; }
    if(e.key==='Escape') closeEditor();
    else if(e.key==='ArrowLeft') stepEditor(-1);
    else if(e.key==='ArrowRight') stepEditor(1);
    return;
  }
  if(document.body.dataset.view!=='asm' || e.ctrlKey || e.metaKey || e.altKey || !frames.length) return;
  if(e.defaultPrevented && t.getAttribute && t.getAttribute('role')==='slider') return; // a knob or slider used the key
  if(ctxOpen()) return;
  const k = e.key; let used = true;
  const halt = ()=>{ if(playing) pause(); };
  const extend = (d)=>{
    halt();
    if(!selSet.size || !selAnchor || !selSet.has(selAnchor)){ selAnchor = frames[sel]; selSet.clear(); selSet.add(selAnchor); }
    const to = Math.max(0,Math.min(frames.length-1,sel+d)), a = frames.indexOf(selAnchor);
    selSet.clear(); for(let i=Math.min(a,to);i<=Math.max(a,to);i++) selSet.add(frames[i]);
    select(to,true); paintSel(); setStatus(selSet.size+' frame'+(selSet.size===1?'':'s')+' selected.');
  };
  if(k===' '||k==='k'||k==='K'){ if(tag==='BUTTON' && k===' '){ used=false; } else playing ? pause() : play(); }
  else if(k==='j'||k==='J'){ (playing && rev) ? pause() : play(true); }
  else if(k==='l'||k==='L'){ if(!(playing && !rev)) play(false); }
  else if(k==='ArrowLeft'){ if(e.shiftKey) extend(-1); else { halt(); select(sel-1,true); } }
  else if(k==='ArrowRight'){ if(e.shiftKey) extend(1); else { halt(); select(sel+1,true); } }
  else if(k===','){ if(!playing) select(sel-1,true); }
  else if(k==='.'){ if(!playing) select(sel+1,true); }
  else if(k==='i'||k==='I'){ if(e.shiftKey) trimClear('a'); else trimSet('a'); }
  else if(k==='o'||k==='O'){ if(e.shiftKey) trimClear('b'); else trimSet('b'); }
  else if(k==='-'||k==='_'){ zoomBy(-2); }
  else if(k==='+'||k==='='){ $('aZoomIn').click(); }
  else if(k==='Home'){ halt(); select(0,true); }
  else if(k==='End'){ halt(); select(frames.length-1,true); }
  else used = false;
  if(used) e.preventDefault();
});

/* ---------- trim panel (in and out points, like a video editor) ---------- */
function trimDesc(){
  const r = rangeBounds(), n = r.n; if(!n) return 'No frames yet';
  if(R.a==null && R.b==null) return 'Whole video, '+n+' frame'+(n===1?'':'s');
  const k = r.hi-r.lo+1;
  return 'In '+pad(r.lo+1,n)+' / Out '+pad(r.hi+1,n)+', '+k+' of '+n+' frames ('+(k/settings().fps).toFixed(1)+' s)';
}
function updateTrimHead(){
  const hd = $('trHead'); if(!hd) return;
  const n = active().length, f = frames[sel], pos = f ? active().indexOf(f) : -1;
  hd.style.display = (pos<0 || !n) ? 'none' : 'block';
  if(pos>=0 && n) hd.style.left = ((pos+0.5)/n*100)+'%';
}
function updateTrimPanel(){
  const n = active().length, r = rangeBounds(), ranged = R.a!=null || R.b!=null;
  $('trInfo').textContent = trimDesc();
  $('trBadge').textContent = ranged && n ? (r.hi-r.lo+1)+' of '+n : '';
  $('trSel').style.left = n ? (r.lo/n*100)+'%' : '0'; $('trSel').style.right = n ? ((n-1-r.hi)/n*100)+'%' : '0';
  const h1 = $('trH1'), h2 = $('trH2');
  h1.style.left = n ? (r.lo/n*100)+'%' : '0'; h2.style.left = n ? ((r.hi+1)/n*100)+'%' : '100%';
  [[h1,r.lo],[h2,r.hi]].forEach(([h,v])=>{ h.setAttribute('aria-valuemin',1); h.setAttribute('aria-valuemax',Math.max(1,n)); h.setAttribute('aria-valuenow',v+1); h.setAttribute('aria-valuetext','Frame '+(v+1)+' of '+n); });
  $('trTicks').style.setProperty('--tw', n ? (100/n)+'%' : '12px');
  $('trClear').disabled = !ranged;
  updateTrimHead();
  const els = $('strip').children, inR = new Set(rangeIdx());
  for(let i=0;i<els.length;i++) els[i].classList.toggle('oor', ranged && !frames[i].excluded && !inR.has(i));
}
function trimChanged(){ if(PRJ) PRJ.touch(); updateTrimPanel(); updateAudioHint(); updateSummary(); if(playing && !rangeIdx().includes(sel)){ const a = rangeIdx(); sel = a[0]; drawStage(); updateStrip(false); } }
function openTrim(on){ $('trimPanel').hidden = !on; $('bTrim').setAttribute('aria-expanded',on?'true':'false'); if(on) updateTrimPanel(); }
$('bTrim').onclick = ()=>openTrim($('trimPanel').hidden);
function trimPos(){ const f = frames[sel]; return f && !f.excluded ? active().indexOf(f) : -1; }
function trimSet(which){
  const pos = trimPos(); if(pos<0){ setStatus('Pick a frame that is in the animation first.'); return; }
  pushUndo(); const r = rangeBounds();
  if(which==='a'){ R.a = pos; if(pos>r.hi) R.b = null; }
  else { R.b = pos; if(pos<r.lo) R.a = null; }
  openTrim(true); trimChanged();
  setStatus(which==='a' ? 'In point set at frame '+(pos+1)+'.' : 'Out point set at frame '+(pos+1)+'.');
}
function trimClear(which){
  if(which==='a' ? R.a==null : R.b==null) return;
  pushUndo(); if(which==='a') R.a = null; else R.b = null; trimChanged(); setStatus((which==='a'?'In':'Out')+' point cleared.');
}
$('trIn').onclick = ()=>trimSet('a'); $('trOut').onclick = ()=>trimSet('b');
$('trClear').onclick = ()=>{ if(R.a==null && R.b==null) return; pushUndo(); R.a = R.b = null; trimChanged(); setStatus('Range cleared.'); };
(function(){
  const bar = $('trBar');
  const posAt = (x)=>{ const r = bar.getBoundingClientRect(), n = active().length; return Math.max(0,Math.min(n-1,Math.floor((x-r.left)/r.width*n))); };
  [['trH1','a'],['trH2','b']].forEach(([id,which])=>{
    const h = $(id);
    h.addEventListener('pointerdown',e=>{
      if(!active().length) return;
      e.preventDefault(); e.stopPropagation(); h.setPointerCapture(e.pointerId); h.classList.add('drag');
      pushUndo(); const mark = undoStack.length-1, a0 = R.a, b0 = R.b, pid = e.pointerId;
      const mv = (ev)=>{
        const p = posAt(ev.clientX), r = rangeBounds();
        if(which==='a') R.a = Math.min(p,r.hi); else R.b = Math.max(p,r.lo);
        trimChanged();
      };
      const up = ()=>{ dragCancel = null; h.classList.remove('drag'); h.removeEventListener('pointermove',mv); h.removeEventListener('pointerup',up); h.removeEventListener('pointercancel',up);
        if(R.a===a0 && R.b===b0){ undoStack.length = Math.min(undoStack.length,mark); } else { const n = active().length; if(R.a===0) R.a = null; if(R.b===n-1) R.b = null; trimChanged(); } };
      dragCancel = ()=>{ h.removeEventListener('pointermove',mv); h.removeEventListener('pointerup',up); h.removeEventListener('pointercancel',up); try{ h.releasePointerCapture(pid); }catch(_){}
        h.classList.remove('drag'); undoStack.length = Math.min(undoStack.length,mark); R.a = a0; R.b = b0; trimChanged(); };
      h.addEventListener('pointermove',mv); h.addEventListener('pointerup',up); h.addEventListener('pointercancel',up);
    });
    h.addEventListener('keydown',e=>{
      const d = {ArrowLeft:-1,ArrowRight:1}[e.key]; if(!d) return;
      e.preventDefault(); e.stopPropagation(); const r = rangeBounds(); if(!r.n) return;
      pushUndo();
      if(which==='a') R.a = Math.max(0,Math.min(r.hi,r.lo+d)); else R.b = Math.min(r.n-1,Math.max(r.lo,r.hi+d));
      trimChanged();
    });
  });
  // Click or drag on the bar moves the playhead.
  const scrub = (e)=>{ const p = posAt(e.clientX), f = active()[p]; if(f){ if(playing) pause(); select(frames.indexOf(f),true); } };
  bar.addEventListener('pointerdown',e=>{
    if(e.target.classList.contains('trh') || !active().length) return;
    e.preventDefault(); bar.setPointerCapture(e.pointerId); scrub(e);
    const mv = (ev)=>scrub(ev), up = ()=>{ bar.removeEventListener('pointermove',mv); bar.removeEventListener('pointerup',up); };
    bar.addEventListener('pointermove',mv); bar.addEventListener('pointerup',up);
  });
})();

/* ---------- export ---------- */
async function saveFile(name, blob){
  if(window.lmmDesktop && window.lmmDesktop.saveFile){ const r = await window.lmmDesktop.saveFile(name, await blob.arrayBuffer()); return r; }
  if(downloadsCap===null){
    try{ downloadsCap = (window.claude && claude.use) ? await claude.use('downloads') : false; }catch(e){ downloadsCap = false; }
  }
  if(downloadsCap) return downloadsCap.save({filename:name,data:blob});
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),10000);
}
function frameSig(f,o,s){ return JSON.stringify([o.w,o.h,s.fmt,s.trim,s.turn,s.orient,f.rot,f.photo.id,f.corners.map(p=>p.map(v=>Math.round(v)))]); }
async function renderFrameBlob(full, f, o, fmt, trim){
  let cs = f.corners.map(p=>[p[0]*full.scale,p[1]*full.scale]);
  let src = {data:full.data,width:full.width,height:full.height};
  const q = C.quadSize(cs); const k = rotationFor(f);
  const ratio = Math.max(q.w,q.h)/Math.max(o.w,o.h); const fl = Math.floor(ratio);
  if(fl>=2){
    const ds = C.downscale(src, Math.max(src.width,src.height)/fl);
    cs = cs.map(p=>[p[0]*ds.scale,p[1]*ds.scale]); src = {data:ds.data,width:ds.width,height:ds.height};
  }
  const img = C.warpQuad(src, C.rotateCorners(cs,k), o.w, o.h, trim);
  const c = workCanvas('out', img.width, img.height, false);
  c._ctx.putImageData(new ImageData(img.data,img.width,img.height),0,0);
  return toBlob(c, fmt);
}
// How much of the photo's resolution the export needs: about 1.6x the output, never more than the photo.
function decodeFrac(ph,o){
  let need = 0;
  for(const f of frames){ if(f.photo!==ph || f.excluded) continue; const q = C.quadSize(f.corners); need = Math.max(need, 1.6*Math.max(o.w,o.h)/Math.max(1,Math.max(q.w,q.h))); }
  return Math.min(1, need||1);
}
let exportAbort = false;
const abortErr = ()=>{ const e = new Error('cancelled'); e.code = 'cancelled'; return e; };
// Renders the frames one at a time, in order, and hands each to onFrame. Nothing is kept in memory.
async function renderEach(onFrame, label){
  const act = rangeFrames(), s = settings(), o = outputSize();
  let lastPh = null, full = null;
  try{
    for(let i=0;i<act.length;i++){
      if(exportAbort) throw abortErr();
      const f = act[i];
      $('status2').textContent = (label||'Rendering frame')+' '+(i+1)+' of '+act.length+' ('+o.w+'x'+o.h+')';
      setBar('bar2', i/act.length);
      if(f.photo!==lastPh){
        full = null;
        try{ full = await decodeFile(f.photo.file, MAXDEC, decodeFrac(f.photo,o), true); }
        catch(err){
          // Original moved, deleted or locked: use the copy saved with the project and keep it for next time.
          const copy = PRJ && PRJ.photoCopy ? await PRJ.photoCopy(f.photo) : null;
          if(!copy) throw new Error('Could not read '+(f.photo.name||'a photo')+'. Was it moved or deleted? Put it back, or add the photos again.');
          f.photo.file = copy; full = await decodeFile(copy, MAXDEC, decodeFrac(f.photo,o), true);
        }
        lastPh = f.photo;
      }
      const blob = await renderFrameBlob(full,f,o,s.fmt,s.trim);
      await onFrame(blob,i,act.length);
      await sleep(i%8===7 ? 20 : 0);
    }
  } finally { full = null; releaseWork(); }
  setBar('bar2',1);
  return act.length;
}
function frameName(i,n){ return settings().prefix+pad(i+1,n)+'.'+settings().fmt; }
// Zip written as it goes: each frame is added and dropped; only the small index is kept until the end.
function zipStream(write){
  const enc = new TextEncoder(), central = []; let offset = 0, count = 0;
  const u16 = (v)=>new Uint8Array([v&255,(v>>8)&255]);
  const u32 = (v)=>new Uint8Array([v&255,(v>>8)&255,(v>>16)&255,(v>>>24)&255]);
  const cat = (...a)=>{ let n=0; a.forEach(x=>n+=x.length); const o=new Uint8Array(n); let p=0; a.forEach(x=>{o.set(x,p);p+=x.length;}); return o; };
  return {
    async add(name,data){
      const nm = enc.encode(name), crc = C.crc32(data), size = data.length;
      const local = cat(u32(0x04034b50),u16(20),u16(0x0800),u16(0),u16(0),u16(0x21),u32(crc),u32(size),u32(size),u16(nm.length),u16(0),nm);
      await write(local); await write(data);
      central.push(cat(u32(0x02014b50),u16(20),u16(20),u16(0x0800),u16(0),u16(0),u16(0x21),u32(crc),u32(size),u32(size),u16(nm.length),u16(0),u16(0),u16(0),u16(0),u32(0),u32(offset),nm));
      offset += local.length + size; count++;
    },
    async end(){
      let cd = 0; central.forEach(c=>cd+=c.length);
      await write(cat(...central, u32(0x06054b50),u16(0),u16(0),u16(count),u16(count),u32(cd),u32(offset),u16(0)));
    }
  };
}
function exportBusy(on){
  ['btnZip','btnVideo','btnSaveDir'].forEach(id=>{ const b=$(id); if(b) b.disabled = on || !active().length; });
  const c = $('btnCancelExp'); if(c){ c.hidden = !on; c.disabled = false; }
  if(on){ exportAbort = false; if(playing) pause(); }
}
function exportFail(e, what){
  setBar('bar2',null);
  if(e && e.code==='cancelled'){ $('status2').textContent = 'Export cancelled.'+(e.saved?' '+e.saved:''); return; }
  if(e && e.code==='declined'){ $('status2').textContent = 'Save cancelled.'; return; }
  if(e && e.code==='nospace'){ $('status2').textContent = 'Export cancelled: not enough free space on the disk. Nothing was saved.'; return; }
  const m = (e&&e.message)||String(e);
  $('status2').textContent = what+' failed: '+(/memory/i.test(m) ? 'the computer ran out of memory. Close other apps, or pick a smaller output size, then try again. Your project is saved.' : m);
}
async function buildFrames(){
  const act = rangeFrames(); const s = settings(); const o = outputSize();
  const need = act.filter(f=>{ const c = blobCache.get(f.id); return !c || c.sig!==frameSig(f,o,s); });
  const byPhoto = new Map();
  need.forEach(f=>{ if(!byPhoto.has(f.photo)) byPhoto.set(f.photo,[]); byPhoto.get(f.photo).push(f); });
  let done = 0; setBar('bar2',0);
  for(const [ph,list] of byPhoto){
    const full = await decodeFile(ph.file, MAXDEC);
    for(const f of list){
      $('status2').textContent = 'Rendering frame '+(done+1)+' of '+need.length+' ('+o.w+'x'+o.h+')';
      blobCache.set(f.id,{sig:frameSig(f,o,s), blob:await renderFrameBlob(full,f,o,s.fmt,s.trim)});
      setBar('bar2',(++done)/need.length); await sleep(0);
    }
  }
  return act.map(f=>blobCache.get(f.id).blob);
}
$('btnZip').onclick = async ()=>{
  if(!active().length) return;
  exportBusy(true);
  const s = settings(), D = window.lmmDesktop && window.lmmDesktop.out;
  let h = null, ok = false;
  try{
    let n;
    if(D){
      const r = await D.openFile('frames_'+s.fps+'fps.zip'); if(!r || !r.ok){ const e=new Error('declined'); e.code='declined'; throw e; }
      h = r.handle;
      if(!(await spaceOk('frames', await deskFree(D,h), false))) throw spaceErr();
      const z = zipStream((u8)=>D.append(h,u8));
      n = await renderEach(async (blob,i,N)=>{ await z.add(frameName(i,N), new Uint8Array(await blob.arrayBuffer())); }, 'Rendering frame');
      $('status2').textContent = 'Packing the zip...'; await z.end();
      ok = true; await D.end(h,true);
      $('status2').textContent = 'Zip ready: '+n+' numbered frames.';
    } else {
      if(!(await spaceOk('frames', await browserFree(), true))) throw spaceErr();
      const parts = [];
      const z = zipStream(async (u8)=>{ parts.push(new Blob([u8])); });
      n = await renderEach(async (blob,i,N)=>{ await z.add(frameName(i,N), new Uint8Array(await blob.arrayBuffer())); });
      $('status2').textContent = 'Packing the zip...'; await z.end();
      setBar('bar2',null); await saveFile('frames_'+s.fps+'fps.zip', new Blob(parts,{type:'application/zip'}));
      $('status2').textContent = 'Zip ready: '+n+' numbered frames.';
    }
    setBar('bar2',null);
  }catch(e){ if(h!=null && !ok){ try{ await D.end(h,false); }catch(_){} } exportFail(e,'Export'); }
  exportBusy(false); updateSummary();
};
// Each frame saved as its own file in a new folder, written one by one. No zip.
$('btnSaveDir').onclick = async ()=>{
  if(!active().length) return;
  exportBusy(true);
  const s = settings(), D = window.lmmDesktop && window.lmmDesktop.out;
  const sub = 'frames '+s.fps+'fps '+new Date().toISOString().slice(0,16).replace('T',' ').replace(':','.');
  let written = 0, where = '', fh = null;
  try{
    let writeOne;
    if(D){
      const r = await D.pickFolder(sub); if(!r || !r.ok){ const e=new Error('declined'); e.code='declined'; throw e; }
      fh = r.handle;
      if(!(await spaceOk('frames', await deskFree(D,fh), false))) throw spaceErr();
      where = r.dir; writeOne = async (name,blob)=>{ await D.write(r.handle,name,await blob.arrayBuffer()); };
    } else if(window.showDirectoryPicker){
      let root; try{ root = await window.showDirectoryPicker({mode:'readwrite'}); }catch(_){ const e=new Error('declined'); e.code='declined'; throw e; }
      const dir = await root.getDirectoryHandle(sub,{create:true}); where = sub;
      writeOne = async (name,blob)=>{ const fh = await dir.getFileHandle(name,{create:true}); const w = await fh.createWritable(); await w.write(blob); await w.close(); };
    } else { $('status2').textContent = 'This browser cannot save to a folder. Use Download photos (.zip).'; exportBusy(false); return; }
    await renderEach(async (blob,i,N)=>{ await writeOne(frameName(i,N),blob); written++; }, 'Rendering and saving frame');
    setBar('bar2',null);
    $('status2').textContent = 'Saved '+written+' numbered frames in '+where+'.';
  }catch(e){ if(e && e.code==='nospace' && fh!=null){ try{ await D.end(fh,false); }catch(_){} } if(e && e.code==='cancelled' && written) e.saved = written+' frames were already saved in '+where+'.'; exportFail(e,'Export'); }
  exportBusy(false); updateSummary();
};
$('btnCancelExp').onclick = ()=>{ exportAbort = true; $('btnCancelExp').disabled = true; };
async function decodeAudio(file, fade, maxSeconds){
  const buf = await file.arrayBuffer();
  const ctx = new OfflineAudioContext(2,1,48000);
  const ab = await ctx.decodeAudioData(buf);
  const sr = ab.sampleRate, ch = Math.min(2, ab.numberOfChannels);
  const n = Math.min(ab.length, Math.round(maxSeconds*sr));
  const planes = []; for(let c=0;c<ch;c++) planes.push(ab.getChannelData(c).slice(0,n));
  if(fade){ const fn = Math.min(n, sr); for(let c=0;c<ch;c++) for(let i=0;i<fn;i++) planes[c][n-fn+i] *= 1 - i/fn; }
  return {sr,ch,n,planes};
}
async function pickCodec(w,h,fps,bitrate){
  for(const codec of ['avc1.640033','avc1.640032','avc1.64002A','avc1.4d0034','avc1.4d002A','avc1.42002A']){
    try{ const r = await VideoEncoder.isConfigSupported({codec,width:w,height:h,bitrate,framerate:fps}); if(r.supported) return codec; }catch(e){}
  }
  return null;
}
$('btnVideo').onclick = async ()=>{
  const act = active(); if(!act.length) return;
  if(!('VideoEncoder' in window) || !window.Mp4Muxer){ $('status2').textContent='This browser cannot make an MP4 here. Download the frames and use your video editor, or open this in Chrome or Edge.'; return; }
  exportBusy(true);
  const D = window.lmmDesktop && window.lmmDesktop.out; let vh = null, vok = false;
  try{
    const s = settings(); const o = outputSize();
    const W = o.w - (o.w%2), H = o.h - (o.h%2);
    const blobs = { length: rangeFrames().length };
    const vname = 'stopmotion_'+s.fps+'fps_'+W+'x'+H+'.mp4';
    if(D){ const r = await D.openFile(vname); if(!r || !r.ok){ const e=new Error('declined'); e.code='declined'; throw e; } vh = r.handle; if(!(await spaceOk('video', await deskFree(D,vh), false))) throw spaceErr(); }
    else if(!(await spaceOk('video', await browserFree(), true))) throw spaceErr();
    const bitrate = Math.round(Math.min(40e6, Math.max(6e6, W*H*s.fps*0.45)));
    const codec = await pickCodec(W,H,s.fps,bitrate);
    if(!codec) throw new Error('No H.264 encoder for '+W+'x'+H+'. Try a lower quality.');
    const dur = blobs.length / s.fps;
    let audio = null;
    if(audioFile){ $('status2').textContent='Reading the soundtrack...'; audio = await decodeAudio(audioFile, $('fade').checked, dur); }
    let aCodec = 'aac';
    if(audio){
      let ok = false;
      try{ ok = (await AudioEncoder.isConfigSupported({codec:'mp4a.40.2',sampleRate:audio.sr,numberOfChannels:audio.ch,bitrate:192000})).supported; }catch(e){}
      if(!ok) aCodec = 'opus';
    }
    const {Muxer, ArrayBufferTarget} = Mp4Muxer;
    const target = new ArrayBufferTarget();
    const muxer = new Muxer({target, video:{codec:'avc',width:W,height:H}, audio: audio?{codec:aCodec,sampleRate:audio.sr,numberOfChannels:audio.ch}:undefined, fastStart:'in-memory'});
    let encErr = null;
    const venc = new VideoEncoder({output:(c,m)=>muxer.addVideoChunk(c,m), error:e=>{encErr=e;}});
    venc.configure({codec,width:W,height:H,bitrate,framerate:s.fps});
    const us = 1e6/s.fps; setBar('bar2',0);
    await renderEach(async (blob,i)=>{
      if(encErr) throw encErr;
      const bmp = await createImageBitmap(blob);
      const vf = new VideoFrame(bmp,{timestamp:Math.round(i*us),duration:Math.round(us)});
      venc.encode(vf,{keyFrame:i%Math.max(1,s.fps)===0}); vf.close(); bmp.close();
      while(venc.encodeQueueSize>4) await sleep(4);
    }, 'Encoding video: frame');
    await venc.flush(); venc.close();
    if(audio){
      $('status2').textContent = 'Encoding the soundtrack...';
      const aenc = new AudioEncoder({output:(c,m)=>muxer.addAudioChunk(c,m), error:e=>{encErr=e;}});
      aenc.configure(aCodec==='aac' ? {codec:'mp4a.40.2',sampleRate:audio.sr,numberOfChannels:audio.ch,bitrate:192000} : {codec:'opus',sampleRate:audio.sr,numberOfChannels:audio.ch,bitrate:160000});
      const CH = 4096;
      for(let pos=0;pos<audio.n;pos+=CH){
        const len = Math.min(CH,audio.n-pos); const data = new Float32Array(len*audio.ch);
        for(let c=0;c<audio.ch;c++) data.set(audio.planes[c].subarray(pos,pos+len), c*len);
        const ad = new AudioData({format:'f32-planar',sampleRate:audio.sr,numberOfFrames:len,numberOfChannels:audio.ch,timestamp:Math.round(pos/audio.sr*1e6),data});
        aenc.encode(ad); ad.close();
        while(aenc.encodeQueueSize>20) await sleep(2);
      }
      await aenc.flush(); aenc.close();
    }
    if(encErr) throw encErr;
    muxer.finalize(); setBar('bar2',null);
    if(vh!=null){ const buf = new Uint8Array(target.buffer); for(let p=0;p<buf.length;p+=8<<20) await D.append(vh, buf.subarray(p,Math.min(buf.length,p+(8<<20))).slice()); vok = true; await D.end(vh,true); }
    else await saveFile(vname, new Blob([target.buffer],{type:'video/mp4'}));
    $('status2').textContent = 'Video ready: '+blobs.length+' frames, '+dur.toFixed(1)+' s'+(audio?' with music'+(aCodec==='opus'?' (Opus audio. If your editor shows no sound, add the music there instead)':''):'')+'.';
  }catch(e){ if(vh!=null && !vok){ try{ await D.end(vh,false); }catch(_){} } exportFail(e,'Video export'); }
  exportBusy(false); updateSummary();
};


refreshAll(true);
/*__PREP__*/
/*__PROJECTS__*/
})();
