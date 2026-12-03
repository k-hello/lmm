/* ================= views ================= */
const viewHist = [];
function setView(v,noHist){
  const cur = document.body.dataset.view;
  if(!noHist && cur && cur!==v){ viewHist.push(cur); if(viewHist.length>50) viewHist.shift(); }
  document.body.dataset.view = v;
  document.querySelectorAll('.step').forEach(b=>{
    if(!b.classList.contains('step')) return;
    const on = b.dataset.view===v; b.classList.toggle('on',on);
    if(on) b.setAttribute('aria-current',v==='home'?'page':'step'); else b.removeAttribute('aria-current');
  });
  if(v==='paint') paintShow();
  if(v==='prep') prepShow();
  window.scrollTo(0,0);
}
document.querySelectorAll('.step,.tool[data-view]').forEach(b=>{ b.onclick = ()=>setView(b.dataset.view); });
$('bBack').onclick = ()=>{ let p = viewHist.pop(); while(p && p===document.body.dataset.view) p = viewHist.pop(); setView(p||'home',true); };
document.querySelectorAll('[data-goto]').forEach(b=>{ b.onclick = ()=>setView(b.dataset.goto); });

/* ================= output choice + menus ================= */
let outMode = 'photos';
function updOpt(){
  const fps = Math.max(1,Math.min(24,+$('sFps').value||8));
  $('optVideoSub').textContent = ('VideoEncoder' in window) ? 'One MP4 at '+fps+' fps'+(audioFile?', with music':'') : 'Needs Chrome or Edge';
}
function setOut(m){
  outMode = m; document.body.dataset.out = m;
  document.querySelectorAll('.opt').forEach(b=>{ const on=b.dataset.out===m; b.classList.toggle('on',on); b.setAttribute('aria-pressed',on?'true':'false'); });
  $('btnZip').hidden = m!=='photos'; $('btnVideo').hidden = m!=='video';
}
document.querySelectorAll('.opt').forEach(b=>{ b.onclick = ()=>setOut(b.dataset.out); });
if(!('VideoEncoder' in window)) $('optVideo').disabled = true;
$('sFps').addEventListener('input',updOpt); $('inAudio').addEventListener('change',()=>setTimeout(updOpt,50)); updOpt();
document.addEventListener('click',e=>{
  document.querySelectorAll('details.menu[open]').forEach(d=>{ if(!d.contains(e.target) || e.target.closest('.menu-pop button')) d.open=false; });
});
document.addEventListener('keydown',e=>{
  if(e.key==='Escape') document.querySelectorAll('details.menu[open]').forEach(d=>{ d.open=false; const s=d.querySelector('summary'); if(s) s.focus(); });
});

/* ================= Prepare: video -> printable sheets ================= */
const P = { file:null, url:null, vid:null, dur:0, vw:0, vh:0, busy:false, rtok:0, out:null, thumbs:[], sheetIdx:0, tmr:null,
  paper:'a4', gap:'normal', clips:[{a:0,b:4,per:4}], ci:0 };
const LAY = { 1:{land:true,cols:1,rows:1}, 2:{land:false,cols:1,rows:2}, 4:{land:true,cols:2,rows:2}, 6:{land:false,cols:2,rows:3} };
const PAPER = { a4:[210,297,'A4'], a3:[297,420,'A3'], letter:[215.9,279.4,'US Letter'] };
const GAPS = { tight:6, normal:10, roomy:16 };
const MAXF = 1500;

function geom(per){
  const L = LAY[per], pp = PAPER[P.paper], W = L.land?pp[1]:pp[0], H = L.land?pp[0]:pp[1];
  const m = 12, g = GAPS[P.gap], foot = 9, lab = 5;
  return { W,H,m,g,foot,lab, cols:L.cols, rows:L.rows,
    cw:(W-2*m-(L.cols-1)*g)/L.cols, ch:(H-2*m-foot-(L.rows-1)*g)/L.rows };
}
function pPlan(){
  const fps = Math.max(1,Math.min(24,+$('pFps').value||8));
  let total = 0, truncated = false; const sheets = [];
  P.clips.forEach((c,ci)=>{
    let n = Math.max(1, Math.floor((c.b-c.a)*fps+1e-6));
    if(total+n>MAXF){ n = Math.max(0,MAXF-total); truncated = true; }
    if(n<=0) return;
    const ns = Math.ceil(n/c.per);
    for(let k=0;k<ns;k++) sheets.push({ ci, k, per:c.per, count:Math.min(c.per,n-k*c.per), first:total+k*c.per });
    total += n;
  });
  return { fps, n:total, sheets, truncated };
}
function pStatus(t){ $('pStatus').textContent = t; }
const fmtT = (s)=>{ const m=Math.floor(s/60); return m+':'+(s-m*60).toFixed(1).padStart(4,'0'); };

function seekTo(v,t){
  return new Promise((res,rej)=>{
    const done = ()=>{ clearTimeout(to); v.removeEventListener('seeked',done); res(); };
    const to = setTimeout(()=>{ v.removeEventListener('seeked',done); rej(new Error('The video stopped responding while reading a frame.')); }, 10000);
    v.addEventListener('seeked',done);
    const tt = Math.min(Math.max(0,t), Math.max(0,P.dur-0.001));
    if(Math.abs(v.currentTime-tt)<1e-6) v.currentTime = tt+0.0005; else v.currentTime = tt;
  });
}

async function drawSheet(si, pxmm, collect){
  const plan = pPlan(), sh = plan.sheets[si], clip = P.clips[sh.ci], G = geom(sh.per);
  const cv = document.createElement('canvas');
  cv.width = Math.round(G.W*pxmm); cv.height = Math.round(G.H*pxmm);
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0,0,cv.width,cv.height);
  const ar = P.vw/P.vh, digits = Math.max(3,String(plan.n).length);
  const tick = (cx,cy,sx,sy)=>{
    ctx.beginPath();
    ctx.moveTo((cx+sx*1.2)*pxmm,cy*pxmm); ctx.lineTo((cx+sx*4.8)*pxmm,cy*pxmm);
    ctx.moveTo(cx*pxmm,(cy+sy*1.2)*pxmm); ctx.lineTo(cx*pxmm,(cy+sy*4.8)*pxmm);
    ctx.stroke();
  };
  ctx.strokeStyle = '#2b2b2b'; ctx.lineWidth = Math.max(1,0.28*pxmm); ctx.lineCap = 'butt';
  for(let k=0;k<sh.count;k++){
    const idx = sh.first+k, col = k%G.cols, row = Math.floor(k/G.cols);
    const cx0 = G.m+col*(G.cw+G.g), cy0 = G.m+row*(G.ch+G.g);
    const aw = G.cw-8, ah = G.ch-G.lab-8;
    const fw = Math.min(aw, ah*ar), fh = fw/ar;
    const fx = cx0+(G.cw-fw)/2, fy = cy0+G.lab+4+(ah-fh)/2;
    await seekTo(P.vid, clip.a+(sh.k*sh.per+k)/plan.fps);
    ctx.drawImage(P.vid, fx*pxmm, fy*pxmm, fw*pxmm, fh*pxmm);
    tick(fx,fy,-1,-1); tick(fx+fw,fy,1,-1); tick(fx,fy+fh,-1,1); tick(fx+fw,fy+fh,1,1);
    ctx.fillStyle = '#111'; ctx.font = '700 '+(3.8*pxmm)+'px sans-serif'; ctx.textBaseline = 'alphabetic';
    ctx.fillText(String(idx+1).padStart(digits,'0'), (fx+5.5)*pxmm, (fy-2.2)*pxmm);
    if(collect && collect.length<8){
      const t = document.createElement('canvas'); t.width = 640; t.height = Math.round(640/ar);
      t.getContext('2d').drawImage(P.vid,0,0,t.width,t.height); collect.push(t);
    }
  }
  const lastN = sh.first+sh.count;
  ctx.fillStyle = '#666'; ctx.font = (3.2*pxmm)+'px sans-serif';
  ctx.fillText('Sheet '+(si+1)+' of '+plan.sheets.length+(P.clips.length>1?'  ·  clip '+(sh.ci+1):'')+'  ·  frames '+String(sh.first+1).padStart(digits,'0')+'-'+String(lastN).padStart(digits,'0')+'  ·  '+plan.fps+' fps  ·  '+PAPER[P.paper][2], G.m*pxmm, (G.H-G.m/2+1)*pxmm);
  ctx.textAlign = 'right'; ctx.fillText("Print at 100%  ·  {{NAME}}", (G.W-G.m)*pxmm, (G.H-G.m/2+1)*pxmm); ctx.textAlign = 'left';
  return cv;
}

/* ---- clips ---- */
function renderClips(){
  const box = $('pClips'); box.innerHTML = '';
  box.hidden = P.clips.length<2;
  P.clips.forEach((c,i)=>{
    const b = document.createElement('button'); b.className = 'chipbtn'+(i===P.ci?' on':''); b.setAttribute('aria-pressed',i===P.ci?'true':'false');
    b.textContent = 'Clip '+(i+1)+': '+fmtT(c.a)+' to '+fmtT(c.b)+', '+c.per+' per sheet';
    b.onclick = ()=>{ P.ci = i; P.sheetIdx = 0; loadClipControls(); renderClips(); prepInvalidate(); };
    box.appendChild(b);
  });
  $('pClipDel').hidden = P.clips.length<2;
}
function loadClipControls(){
  const c = P.clips[P.ci];
  $('pStart').value = c.a; $('pEnd').value = c.b;
  [...$('pPer').children].forEach(x=>x.classList.toggle('on', +x.dataset.v===c.per));
  $('pClipName').textContent = P.clips.length>1 ? 'Clip '+(P.ci+1) : 'Clip to print';
}
$('pClipAdd').onclick = ()=>{
  const prev = P.clips[P.clips.length-1]; let a = prev.b, b = Math.min(P.dur,a+4);
  if(b-a<0.2){ b = P.dur; a = Math.max(0,b-4); }
  P.clips.push({a,b,per:prev.per}); P.ci = P.clips.length-1; P.sheetIdx = 0;
  loadClipControls(); renderClips(); prepInvalidate();
};
$('pClipDel').onclick = ()=>{
  if(P.clips.length<2) return; P.clips.splice(P.ci,1); P.ci = Math.max(0,P.ci-1); P.sheetIdx = 0;
  loadClipControls(); renderClips(); prepInvalidate();
};

function prepRefreshText(){
  if(!P.vid) return;
  const plan = pPlan(), c = P.clips[P.ci], ns = plan.sheets.length;
  $('vStart').textContent = fmtT(c.a); $('vEnd').textContent = fmtT(c.b);
  $('vFpsP').textContent = plan.fps+' fps';
  $('pCount').innerHTML = '<b>'+plan.n+' frames</b> on <b>'+ns+' sheet'+(ns===1?'':'s')+'</b> ('+PAPER[P.paper][2]+(P.clips.length>1?', '+P.clips.length+' clips':', '+c.per+' per sheet')+')';
  $('pWarn').textContent = plan.truncated ? 'That is over '+MAXF+' frames, so the rest is left out. Shorten the clips or lower the fps.' : (plan.n>240?'That is a lot of paper. Try shorter clips or fewer frames per second.':'');
  $('pSheetNo').textContent = (P.sheetIdx+1)+' / '+ns;
  $('pPaperName').textContent = PAPER[P.paper][2];
  $('pPager').hidden = ns<2;
  $('pPrev').disabled = P.sheetIdx<=0; $('pNext').disabled = P.sheetIdx>=ns-1;
}
function prepInvalidate(){
  P.out = null; $('pDone').hidden = true; $('pMake').hidden = false;
  prepRefreshText();
  clearTimeout(P.tmr); P.tmr = setTimeout(prepPreview, 250);
}
async function prepPreview(){
  if(!P.vid || P.busy) return;
  const tok = ++P.rtok, plan = pPlan();
  P.sheetIdx = Math.min(P.sheetIdx, plan.sheets.length-1); prepRefreshText();
  pStatus('Drawing the preview...');
  try{
    const collect = (P.sheetIdx===0)?[]:null;
    const cv = await drawSheet(P.sheetIdx, 3.2, collect);
    if(tok!==P.rtok) return;
    const dst = $('pSheet'); dst.width = cv.width; dst.height = cv.height;
    dst.getContext('2d').drawImage(cv,0,0);
    if(collect && collect.length) P.thumbs = collect;
    pStatus('');
  }catch(e){ if(tok===P.rtok) pStatus(e.message||String(e)); }
}

async function prepLoad(file){
  if(!file) return;
  pStatus('Opening the video...');
  const url = URL.createObjectURL(file);
  const v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  try{
    await new Promise((res,rej)=>{ v.onloadedmetadata = res; v.onerror = ()=>rej(new Error('This video could not be opened. Try an MP4 (H.264) or WebM file.')); });
    if(!isFinite(v.duration) || !v.videoWidth) throw new Error('This video has no readable length. Try an MP4 (H.264) or WebM file.');
  }catch(e){ URL.revokeObjectURL(url); pStatus(e.message); return; }
  if(P.url) URL.revokeObjectURL(P.url);
  Object.assign(P,{ file, url, vid:v, dur:v.duration, vw:v.videoWidth, vh:v.videoHeight, out:null, sheetIdx:0, thumbs:[], ci:0 });
  P.clips = [{ a:0, b:Math.min(Math.floor(P.dur*10)/10 || P.dur, 4), per:4 }];
  $('pStart').max = P.dur.toFixed(2); $('pEnd').max = P.dur.toFixed(2);
  $('pVid').src = url;
  $('pDrop').hidden = true; $('pLoaded').hidden = false;
  $('pInfo').textContent = file.name+' · '+P.vw+'×'+P.vh+' · '+fmtT(P.dur);
  $('pPortrait').hidden = !(P.vh>P.vw);
  $('pSheetCard').hidden = false;
  loadClipControls(); renderClips();
  prepInvalidate();
}
function prepShow(){ if(P.vid) prepInvalidate(); }

$('pChoose').onclick = ()=>$('pFile').click();
$('pChange').onclick = ()=>$('pFile').click();
$('pFile').onchange = (e)=>{ prepLoad(e.target.files[0]); e.target.value=''; };
const pDrop = $('pDropzone');
['dragenter','dragover'].forEach(ev=>pDrop.addEventListener(ev,e=>{ e.preventDefault(); pDrop.classList.add('over'); }));
['dragleave','drop'].forEach(ev=>pDrop.addEventListener(ev,e=>{ e.preventDefault(); pDrop.classList.remove('over'); }));
pDrop.addEventListener('drop',e=>{ const f=[...e.dataTransfer.files].find(x=>/^video\//.test(x.type)||/\.(mp4|mov|webm|m4v|mkv)$/i.test(x.name)); if(f) prepLoad(f); else pStatus('Drop a video file (MP4, MOV or WebM).'); });

['pStart','pEnd'].forEach(id=>$(id).addEventListener('input',()=>{
  const c = P.clips[P.ci]; let a = +$('pStart').value, b = +$('pEnd').value;
  if(id==='pStart' && a > b-0.1){ a = Math.max(0,b-0.1); $('pStart').value = a; }
  if(id==='pEnd' && b < a+0.1){ b = Math.min(P.dur,a+0.1); $('pEnd').value = b; }
  c.a = a; c.b = b; P.sheetIdx = 0;
  if(P.vid){ renderClips(); prepInvalidate(); }
}));
$('pFps').addEventListener('input',()=>{ P.sheetIdx = 0; if(P.vid) prepInvalidate(); });
seg('pPer', v=>{ P.clips[P.ci].per = +v; P.sheetIdx = 0; if(P.vid){ renderClips(); prepInvalidate(); } });
seg('pPaper', v=>{ P.paper = v; P.sheetIdx = 0; if(P.vid) prepInvalidate(); });
seg('pGap', v=>{ P.gap = v; P.sheetIdx = 0; if(P.vid) prepInvalidate(); });
$('pPrev').onclick = ()=>{ P.sheetIdx = Math.max(0,P.sheetIdx-1); prepRefreshText(); prepPreview(); };
$('pNext').onclick = ()=>{ P.sheetIdx = Math.min(pPlan().sheets.length-1,P.sheetIdx+1); prepRefreshText(); prepPreview(); };

/* ---- minimal PDF writer: one full-page JPEG per page ---- */
function makePdf(pages){
  const enc = new TextEncoder(), parts = [], offs = []; let len = 0;
  const push = (x)=>{ const u = typeof x==='string'?enc.encode(x):x; parts.push(u); len += u.length; };
  const obj = (id,fn)=>{ offs[id] = len; push(id+' 0 obj\n'); fn(); push('\nendobj\n'); };
  const n = pages.length;
  push('%PDF-1.4\n');
  obj(1,()=>push('<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /PrintScaling /None /PickTrayByPDFSize true >> >>'));
  obj(2,()=>push('<< /Type /Pages /Kids ['+pages.map((_,i)=>(3+3*i)+' 0 R').join(' ')+'] /Count '+n+' >>'));
  pages.forEach((p,i)=>{
    const pw = (p.wmm*72/25.4).toFixed(2), ph = (p.hmm*72/25.4).toFixed(2);
    const cs = 'q '+pw+' 0 0 '+ph+' 0 0 cm /Im0 Do Q';
    obj(3+3*i,()=>push('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+pw+' '+ph+'] /CropBox [0 0 '+pw+' '+ph+'] /TrimBox [0 0 '+pw+' '+ph+'] /Resources << /XObject << /Im0 '+(5+3*i)+' 0 R >> >> /Contents '+(4+3*i)+' 0 R >>'));
    obj(4+3*i,()=>push('<< /Length '+cs.length+' >>\nstream\n'+cs+'\nendstream'));
    obj(5+3*i,()=>{ push('<< /Type /XObject /Subtype /Image /Width '+p.w+' /Height '+p.h+' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+p.jpg.length+' >>\nstream\n'); push(p.jpg); push('\nendstream'); });
  });
  const d = new Date(), z = (v)=>String(v).padStart(2,'0');
  const stamp = 'D:'+d.getFullYear()+z(d.getMonth()+1)+z(d.getDate())+z(d.getHours())+z(d.getMinutes())+z(d.getSeconds());
  const infoId = 3+3*n;
  obj(infoId,()=>push("<< /Title (Print sheets - {{NAME}}) /Author ({{NAME}}) /Producer ({{PDF_PRODUCER}}) /CreationDate ("+stamp+") >>"));
  const total = 4+3*n, xref = len;
  let x = 'xref\n0 '+total+'\n0000000000 65535 f \n';
  for(let id=1;id<total;id++) x += String(offs[id]).padStart(10,'0')+' 00000 n \n';
  push(x+'trailer\n<< /Size '+total+' /Root 1 0 R /Info '+infoId+' 0 R >>\nstartxref\n'+xref+'\n%%EOF');
  return new Blob(parts,{type:'application/pdf'});
}

$('pMake').onclick = async ()=>{
  if(!P.vid || P.busy) return;
  P.busy = true; ++P.rtok; $('pMake').disabled = true;
  const plan = pPlan(), ns = plan.sheets.length, out = [];
  try{
    for(let si=0; si<ns; si++){
      const G = geom(plan.sheets[si].per);
      pStatus('Making sheet '+(si+1)+' of '+ns+'...'); setBar('pBar',si/ns);
      const cv = await drawSheet(si, 300/25.4, null);
      const blob = await toBlob(cv,'jpg');
      out.push({ jpg:new Uint8Array(await blob.arrayBuffer()), w:cv.width, h:cv.height, wmm:G.W, hmm:G.H });
      await sleep(0);
    }
    P.out = out; setBar('pBar',null);
    pStatus('Ready: '+ns+' sheet'+(ns===1?'':'s')+' to print.');
    $('pDone').hidden = false; $('pMake').hidden = true;
  }catch(e){ setBar('pBar',null); pStatus('Could not make the sheets: '+((e&&e.message)||e)); }
  P.busy = false; $('pMake').disabled = false;
};
function pBase(){ return 'print_sheets_'+pPlan().fps+'fps_'+P.paper; }
async function pSave(name,blob){
  try{ await saveFile(name,blob); pStatus('Saved '+name+'.'); }
  catch(e){ pStatus((e&&e.code==='declined')?'Save cancelled.':'Could not save: '+((e&&e.message)||e)); }
}
$('pPdf').onclick = ()=>{ if(P.out) pSave(pBase()+'.pdf', makePdf(P.out)); };
$('pZip').onclick = ()=>{
  if(!P.out) return;
  const files = P.out.map((o,i)=>({ name:'sheet_'+pad(i+1,P.out.length)+'.jpg', data:o.jpg }));
  pSave(pBase()+'.zip', new Blob(C.zipParts(files),{type:'application/zip'}));
};

/* ================= Paint: clickable preview ================= */
const PT = { tool:'brush', color:'#19c3b0', size:14, idx:0, bgs:[], strokes:[], onion:false, cur:null, ready:false };
const PCOLS = [['#19c3b0','Teal'],['#ff7a45','Orange'],['#ffc83d','Yellow'],['#9bb44a','Olive'],['#f6f0e2','Cream'],['#1a1411','Ink']];
function sampleFrames(){
  const out = [];
  for(let i=0;i<4;i++){
    const c = document.createElement('canvas'); c.width = 640; c.height = 360; const x = c.getContext('2d');
    const g = x.createLinearGradient(0,0,0,360); g.addColorStop(0,'#f4d9a8'); g.addColorStop(1,'#f6f0e2'); x.fillStyle = g; x.fillRect(0,0,640,360);
    x.fillStyle = '#ffc83d'; x.beginPath(); x.arc(120+i*120,90+Math.sin(i)*20,38,0,7); x.fill();
    x.fillStyle = '#7a6a58'; x.beginPath(); x.moveTo(0,360); x.quadraticCurveTo(220,200,420,300); x.quadraticCurveTo(540,350,640,260); x.lineTo(640,360); x.fill();
    x.fillStyle = '#2b221c'; x.font = '700 16px sans-serif'; x.fillText('Sample frame '+(i+1),16,28);
    out.push(c);
  }
  return out;
}
function paintShow(){
  if(!PT.ready){
    PT.ready = true; $('pcSw').innerHTML = '';
    PCOLS.forEach(([c,n],i)=>{
      const b = document.createElement('button'); b.className = 'sw'; b.style.background = c; b.setAttribute('aria-label',n); b.setAttribute('aria-pressed',i===0?'true':'false');
      b.onclick = ()=>{ PT.color = c; if(PT.tool==='eraser'){ PT.tool='brush'; syncTool(); } [...$('pcSw').children].forEach(x=>x.setAttribute('aria-pressed',x===b?'true':'false')); };
      $('pcSw').appendChild(b);
    });
  }
  const src = (P.thumbs.length?P.thumbs:sampleFrames());
  if(PT.bgs.length!==src.length || PT.bgs[0]!==src[0]){ PT.bgs = src; PT.strokes = src.map(()=>[]); PT.idx = 0; }
  $('pcNote').textContent = P.thumbs.length ? 'Using the first frames of your video.' : 'Sample frames. Prepare a video first to paint on your own.';
  paintDraw();
}
function syncTool(){ [...$('pcTool').children].forEach(b=>b.classList.toggle('on',b.dataset.v===PT.tool)); }
function composite(i,alpha){
  const cv = document.createElement('canvas'); cv.width = 640; cv.height = Math.round(640*PT.bgs[i].height/PT.bgs[i].width);
  const x = cv.getContext('2d'); x.drawImage(PT.bgs[i],0,0,cv.width,cv.height);
  const layer = document.createElement('canvas'); layer.width = cv.width; layer.height = cv.height; const l = layer.getContext('2d');
  PT.strokes[i].forEach(s=>strokeTo(l,s));
  x.drawImage(layer,0,0); return cv;
}
function strokeTo(x,s){
  x.save(); x.lineCap = s.tool==='marker'?'square':'round'; x.lineJoin = 'round';
  x.globalCompositeOperation = s.tool==='eraser'?'destination-out':'source-over';
  x.globalAlpha = s.tool==='marker'?0.55:(s.tool==='pencil'?0.9:1);
  x.strokeStyle = s.color; x.lineWidth = s.tool==='pencil'?Math.max(1.5,s.size*0.3):s.size;
  x.beginPath(); s.pts.forEach((p,k)=>k?x.lineTo(p[0],p[1]):x.moveTo(p[0],p[1]));
  if(s.pts.length===1) x.lineTo(s.pts[0][0]+0.01,s.pts[0][1]); x.stroke(); x.restore();
}
function paintDraw(){
  const cv = $('pcv'), i = PT.idx, c = composite(i);
  cv.width = c.width; cv.height = c.height; const x = cv.getContext('2d'); x.drawImage(c,0,0);
  if(PT.onion && i>0){ x.globalAlpha = 0.3; x.drawImage(composite(i-1),0,0); x.globalAlpha = 1; }
  $('pcNo').textContent = String(i+1).padStart(3,'0')+' / '+String(PT.bgs.length).padStart(3,'0');
  $('pcPrev').disabled = i===0; $('pcNext').disabled = i===PT.bgs.length-1;
}
seg('pcTool', v=>{ PT.tool = v; });
$('pcSize').addEventListener('input',e=>{ PT.size = +e.target.value; $('pcSizeV').textContent = PT.size; });
$('pcOnion').onchange = e=>{ PT.onion = e.target.checked; paintDraw(); };
$('pcPrev').onclick = ()=>{ PT.idx = Math.max(0,PT.idx-1); paintDraw(); };
$('pcNext').onclick = ()=>{ PT.idx = Math.min(PT.bgs.length-1,PT.idx+1); paintDraw(); };
$('pcUndo').onclick = ()=>{ PT.strokes[PT.idx].pop(); paintDraw(); };
$('pcClear').onclick = ()=>{ PT.strokes[PT.idx] = []; paintDraw(); };
(function(){
  const cv = $('pcv'); let drawing = false;
  const pt = (e)=>{ const r = cv.getBoundingClientRect(); return [(e.clientX-r.left)*cv.width/r.width,(e.clientY-r.top)*cv.height/r.height]; };
  cv.addEventListener('pointerdown',e=>{ drawing = true; cv.setPointerCapture(e.pointerId); PT.cur = {tool:PT.tool,color:PT.color,size:PT.size*(cv.width/640),pts:[pt(e)]}; PT.strokes[PT.idx].push(PT.cur); paintDraw(); });
  cv.addEventListener('pointermove',e=>{ if(!drawing) return; PT.cur.pts.push(pt(e)); paintDraw(); });
  const cur = $('pcCur');
  const place = (e)=>{
    const d = Math.max(6, PT.size*cv.clientWidth/640);
    cur.style.display='block'; cur.style.width=d+'px'; cur.style.height=d+'px'; cur.style.left=e.clientX+'px'; cur.style.top=e.clientY+'px';
    if(PT.tool==='eraser'){ cur.style.background='rgba(255,255,255,.25)'; cur.style.borderStyle='dashed'; }
    else { cur.style.background=PT.color; cur.style.borderStyle='solid'; }
  };
  cv.addEventListener('pointermove',place); cv.addEventListener('pointerdown',place);
  cv.addEventListener('pointerleave',()=>{ cur.style.display='none'; });
  const end = ()=>{ drawing = false; PT.cur = null; };
  cv.addEventListener('pointerup',end); cv.addEventListener('pointercancel',end);
})();


/* ================= home star: stop-motion "boil" at 8 fps ================= */
(function(){
  const star = document.querySelector('#home .star path'), svg = document.querySelector('#home .star');
  if(!star || (window.matchMedia && matchMedia('(prefers-reduced-motion:reduce)').matches)) return;
  // four hand-wobbled versions of the same seven-point star, like redrawn frames
  const seeds = [[0,3,-2,4,-3,2,-1],[2,-1,3,-3,2,-2,3],[-2,2,0,3,-1,3,-3],[1,-3,2,-1,4,-1,0]];
  const inner = [[0,-2,2,-1,3,-2,1],[-1,2,-2,2,-1,3,-2],[2,0,-3,1,-2,1,3],[-2,3,1,-3,0,-1,2]];
  const frames = seeds.map((w,j)=>{
    let pts=[];
    for(let k=0;k<7;k++){
      const a=(-90+k*360/7)*Math.PI/180, R=96+w[k];
      pts.push((110+R*Math.cos(a)).toFixed(1)+' '+(110+R*Math.sin(a)).toFixed(1));
      const a2=(-90+(k+.5)*360/7)*Math.PI/180, r=44+inner[j][k];
      pts.push((110+r*Math.cos(a2)).toFixed(1)+' '+(110+r*Math.sin(a2)).toFixed(1));
    }
    return 'M'+pts.join(' L')+'Z';
  });
  const tilt = [-4,-2.5,-5,-3];
  let i = 0;
  setInterval(()=>{
    if(document.body.dataset.view!=='home' || document.hidden) return;
    i = (i+1)%4; star.setAttribute('d',frames[i]); svg.style.transform='translate(-50%,-50%) rotate('+tilt[i]+'deg)';
  }, 125);
})();
