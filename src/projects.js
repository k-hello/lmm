/* ================= projects with autosave =================
   Included inside the app closure (see scripts/build.js), so it can read the live state (photos, frames, S, sel).
   Storage: desktop keeps <userData>/projects/<id>/{project.json, thumb.jpg, p<N>.jpg} through the preload (window.lmmProjectsBackend,
   set in desktop.js); the web build keeps the same files as keys "<id>/<file>" in IndexedDB. */
PRJ = (function(){
const DEBOUNCE = 800, MAXNAME = 40, LAST_KEY = 'lmm.lastProject';

/* ---------- name generator: two pronounceable pseudo-words ---------- */
const ONSET = ['b','d','f','g','k','l','m','n','p','r','s','t','v','z','br','dr','pl','tr','gl','fl','st','qu','sh','ch','cl','gr','pr','kr'];
const SIMPLE = ['b','d','f','g','k','l','m','n','p','r','s','t','v','z'];
const VOWEL = ['a','e','i','o','u'];
const CODA = ['','','n','l','r','m','t','s','k','d'];
// Substring blocklist: profanity (English, Spanish), slurs, and real words that read badly. Matched on the lower-case letters of the name.
const BLOCK = ['fuck','fuk','shit','shyt','cunt','piss','cock','dick','dik','twat','wank','tit','arse','ass','cum','sex','porn','nazi','hitler','rape','anus','anal','slut','whor','bitch','bastard',
  'nig','fag','coon','paki','spic','kike','dyke','homo','retard','spaz','damn','crap','turd','fart','poo','pee','poop','butt','bum','balls','vag','penis','pene','puto','puta','mierda','verga','concha','culo','cago','boludo',
  'pelotud','forro','pija','chota','mong','tard','gay','kill','dead','died','death','hate','rape','sick','cancer','toilet','gas','isis','drug','meth','coke','crack','jew','slave','lynch','suck','lick','sperm','nipple','vomit','pus','zit','scum','bollock','bugger','prat','nonce','minge','gash','fanny','knob','shag','tosser','ugly','stupid','idiot','moron','dumb','loser','hell','satan','devil','bomb','nuke'];
const recent = new Set();
const pick = (a)=>a[Math.floor(Math.random()*a.length)];
const cap = (w)=>w.charAt(0).toUpperCase()+w.slice(1);
function bad(name){ const s = name.toLowerCase().replace(/[^a-z]/g,''); return BLOCK.some(b=>s.includes(b)); }
function word(){
  const n = Math.random()<0.6 ? 2 : 3; let w = '', prev = '';
  for(let i=0;i<n;i++){
    let syl; do{ syl = pick(i===0?ONSET:SIMPLE)+pick(VOWEL); }while(syl===prev);
    prev = syl; w += syl;
  }
  return w + pick(CODA);
}
function genName(taken){
  for(let i=0;i<1000;i++){
    const n = cap(word())+' '+cap(word());
    if(n.length>MAXNAME || bad(n) || recent.has(n) || (taken && taken.has(n))) continue;
    recent.add(n); if(recent.size>5000) recent.delete(recent.values().next().value);
    return n;
  }
  return 'Untitled project';
}
const takenNames = ()=>new Set(list.map(p=>p.name));

/* ---------- storage backends ---------- */
let dbp = null;
function idb(){
  return dbp || (dbp = new Promise((res,rej)=>{
    const r = indexedDB.open('lmm-projects',1);
    r.onupgradeneeded = ()=>r.result.createObjectStore('files');
    r.onsuccess = ()=>res(r.result); r.onerror = ()=>rej(r.error);
  }));
}
const done = (tx)=>new Promise((res,rej)=>{ tx.oncomplete = ()=>res(); tx.onerror = ()=>rej(tx.error); tx.onabort = ()=>rej(tx.error); });
const reqp = (r)=>new Promise((res,rej)=>{ r.onsuccess = ()=>res(r.result); r.onerror = ()=>rej(r.error); });
const range = (id)=>IDBKeyRange.bound(id+'/', id+'/￿');
const webStore = {
  async list(){
    const db = await idb(), tx = db.transaction('files'), st = tx.objectStore('files'), out = new Map();
    await new Promise((res,rej)=>{
      const c = st.openCursor();
      c.onsuccess = ()=>{ const cur = c.result; if(!cur){ res(); return; }
        const [id,name] = String(cur.key).split('/'); const o = out.get(id) || {id,bytes:0,blob:null};
        o.bytes += cur.value.size || 0; if(name==='project.json') o.blob = cur.value; out.set(id,o); cur.continue(); };
      c.onerror = ()=>rej(c.error);
    });
    const r = [];
    for(const o of out.values()) if(o.blob) r.push({id:o.id, bytes:o.bytes, json:await o.blob.text()});
    return r;
  },
  async read(id,name){ const db = await idb(); const v = await reqp(db.transaction('files').objectStore('files').get(id+'/'+name)); return v || null; },
  async write(id,json,files,keep){
    // Store real bytes, not a File handle: a handle breaks when the original photo is moved or deleted.
    const data = {};
    for(const n of Object.keys(files)) data[n] = new Blob([await files[n].arrayBuffer()], {type:files[n].type||'image/jpeg'});
    const db = await idb(), tx = db.transaction('files','readwrite'), st = tx.objectStore('files');
    for(const n of Object.keys(data)) st.put(data[n], id+'/'+n);
    if(keep){
      const c = st.openKeyCursor(range(id)), ok = new Set(keep.concat(['project.json']));
      c.onsuccess = ()=>{ const cur = c.result; if(!cur) return; if(!ok.has(String(cur.key).slice(id.length+1))) st.delete(cur.key); cur.continue(); };
    }
    st.put(new Blob([json],{type:'application/json'}), id+'/project.json');
    await done(tx);
  },
  async remove(id){ const db = await idb(), tx = db.transaction('files','readwrite'); tx.objectStore('files').delete(range(id)); await done(tx); },
};
const store = ()=>window.lmmProjectsBackend || webStore;

/* ---------- state ---------- */
let list = [];                 // [{id,name,createdAt,updatedAt,bytes}] newest first
const thumbs = new Map();      // id -> {at, url}
let cur = null;                // current project record {id,name,createdAt,sig,files:Set}
let timer = 0, chain = Promise.resolve(), loading = false, bootDone = false;
const DEFAULTS = captureSettings();
const uid = ()=>Date.now().toString(36)+Math.random().toString(36).slice(2,8);
const SEGS = [['segOrient','orient'],['segRes','res'],['segLoop','loop']];
function captureSettings(){
  return { orient:S.orient, res:S.res, loop:S.loop, aspect:$('sAspect').value, turn:$('sTurn').value, trim:+$('sTrim').value, sens:+$('sSens').value,
    sort:$('sSort').value, fps:+$('sFps').value, fmt:$('sFmt').value, prefix:$('sPrefix').value, rin:R.a, rout:R.b };
}
function applySettings(o){
  o = Object.assign({}, DEFAULTS, o||{});
  S.orient = o.orient; S.res = o.res; S.loop = o.loop;
  SEGS.forEach(([id,k])=>[...$(id).children].forEach(b=>b.classList.toggle('on', b.dataset.v===String(S[k]))));
  const set = (id,v,ev)=>{ const el = $(id); el.value = v; if(ev) el.dispatchEvent(new Event(ev,{bubbles:true})); };
  set('sAspect',o.aspect,'input'); set('sTurn',o.turn,'input'); set('sFmt',o.fmt,'input'); set('sPrefix',o.prefix,'input');
  set('sTrim',o.trim,'input'); set('sSens',o.sens,'input'); set('sFps',o.fps,'input');
  R.a = o.rin==null ? null : o.rin; R.b = o.rout==null ? null : o.rout; updateTrimPanel();
  set('sSort',o.sort); // no event: re-sorting would undo the saved frame order
}
const r2 = (v)=>Math.round(v*100)/100;
function snapshot(){
  const used = new Set(frames.map(f=>f.photo));
  const ph = photos.filter(p=>used.has(p));
  return {
    sel, settings:captureSettings(),
    photos: ph.map(p=>({id:p.id, file:'p'+p.id+'.jpg', name:p.name, time:p.time||0, nw:p.nw, nh:p.nh})),
    frames: frames.map(f=>({p:f.photo.id, i:f.sheetIdx, c:f.corners.map(q=>[r2(q[0]),r2(q[1])]), a:(f.auto||f.corners).map(q=>[r2(q[0]),r2(q[1])]), k:r2(f.conf||0), n:f.notes||[], r:f.rot, x:!!f.excluded, e:!!f.edited})),
  };
}
const sigOf = (s)=>{ const o = Object.assign({}, s); delete o.sel; return JSON.stringify(o); };

/* ---------- saving ---------- */
async function encodePhoto(ph){
  const f = ph.file;
  if(f.type==='image/jpeg' || /\.jpe?g$/i.test(f.name||'')) return f; // keep the original bytes
  const bmp = await toBitmap(f);
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  c.getContext('2d').drawImage(bmp,0,0); if(bmp.close) bmp.close();
  const b = await toBlob(c,'jpg'); c.width = 1; return b;
}
async function thumbBlob(){
  const f = frames.find(x=>!x.excluded) || frames[0]; if(!f) return null;
  if(!f.thumb) f.thumb = renderFrameCanvas(f,THUMB_W);
  const c = document.createElement('canvas'); c.width = f.thumb.width; c.height = f.thumb.height; c.getContext('2d').drawImage(f.thumb,0,0);
  return toBlob(c,'jpg');
}
async function saveOnce(force){
  const snap = snapshot();
  let rec = cur;
  if(!rec && !snap.frames.length) return;
  if(!rec){ rec = cur = { id:uid(), name:genName(takenNames()), createdAt:Date.now(), sig:'', files:new Set() }; remember(rec.id); }
  const sig = sigOf(snap);
  if(!force && sig===rec.sig) return;
  const files = {}, keep = [];
  for(const p of snap.photos){
    keep.push(p.file);
    if(!rec.files.has(p.file)) files[p.file] = await encodePhoto(photos.find(x=>x.id===p.id));
  }
  const tb = await thumbBlob(); if(tb){ files['thumb.jpg'] = tb; keep.push('thumb.jpg'); }
  const now = Date.now();
  const json = JSON.stringify(Object.assign({ v:1, id:rec.id, name:rec.name, createdAt:rec.createdAt, updatedAt:now }, snap));
  await store().write(rec.id, json, files, keep);
  rec.files = new Set(snap.photos.map(p=>p.file)); rec.sig = sig;
  await refreshList();
}
function save(force){ chain = chain.then(()=>saveOnce(force)).catch(e=>{ console.warn('autosave failed', e); }); return chain; }
function touch(){
  if(loading || !bootDone) return;
  clearTimeout(timer); timer = setTimeout(()=>save(false), DEBOUNCE);
}
function flush(){ clearTimeout(timer); return save(false); }
window.__lmmFlush = flush;
window.__lmmHasWork = ()=>false; // everything is autosaved, nothing to warn about
addEventListener('pagehide',flush);
document.addEventListener('visibilitychange',()=>{ if(document.visibilityState==='hidden') flush(); });

/* ---------- loading ---------- */
const remember = (id)=>{ try{ id ? localStorage.setItem(LAST_KEY,id) : localStorage.removeItem(LAST_KEY); }catch(e){} };
function clearState(){
  if(playing) pause();
  if(edF) closeEditor();
  photos = []; frames = []; sel = 0; blobCache.clear(); undoStack.length = 0; redoStack.length = 0; selSet.clear(); selAnchor = null;
  document.body.classList.remove('compact'); setStatus(''); applySettings(DEFAULTS); refreshAll(true);
}
async function loadProject(id){
  loading = true;
  try{
    const blob = await store().read(id,'project.json'); if(!blob) throw new Error('missing');
    const j = JSON.parse(await blob.text());
    if(!j || j.v!==1) throw new Error('unknown version');
    clearState(); applySettings(j.settings);
    notice.start('Opening '+j.name,'Your project stays on this computer.');
    const byId = new Map(), files = new Set();
    for(let i=0;i<j.photos.length;i++){
      const m = j.photos[i]; notice.update('Photo '+(i+1)+' of '+j.photos.length,i/j.photos.length);
      try{
        const b = await store().read(j.id,m.file); if(!b) continue;
        const ph = { id:m.id, file:new File([b],m.name||m.file,{type:'image/jpeg',lastModified:m.time||0}), name:m.name, time:m.time, small:null, nw:m.nw, nh:m.nh };
        const full = await decodeFile(ph.file,SRC);
        ph.small = { data:full.data, width:full.width, height:full.height, scale:full.scale };
        byId.set(m.id,ph); files.add(m.file); photos.push(ph); nextId = Math.max(nextId,m.id+1);
      }catch(e){}
      await sleep(0);
    }
    frames = j.frames.filter(f=>byId.has(f.p)).map(f=>({ id:nextId++, photo:byId.get(f.p), sheetIdx:f.i, corners:f.c, auto:f.a, conf:f.k, notes:f.n||[], rot:f.r||0, excluded:!!f.x, edited:!!f.e, thumb:null, prev:null }));
    sel = Math.max(0,Math.min(j.sel|0,frames.length-1));
    if(frames.length) document.body.classList.add('compact');
    cur = { id:j.id, name:j.name, createdAt:j.createdAt, sig:'', files };
    refreshAll(true);
    cur.sig = sigOf(snapshot());
    remember(j.id);
    notice.done(frames.length+' frame'+(frames.length===1?'':'s')+' in '+j.name+'.');
  }catch(e){
    notice.fail('Could not open this project', (e&&e.message)||'');
    cur = null;
  }finally{ loading = false; }
  renderStrip();
}

/* ---------- actions ---------- */
async function openProject(id){
  if(cur && cur.id===id){ setView('asm'); return; }
  await flush(); await loadProject(id); setView('asm');
}
async function newProject(){
  await flush(); loading = true; clearState(); loading = false;
  cur = { id:uid(), name:genName(takenNames()), createdAt:Date.now(), sig:'', files:new Set() }; remember(cur.id);
  await save(true); renderStrip(); setView('asm');
}
async function rename(id,name){
  name = String(name||'').trim().slice(0,MAXNAME) || genName(takenNames());
  const blob = await store().read(id,'project.json'); if(!blob) return;
  const j = JSON.parse(await blob.text()); j.name = name;
  await store().write(id, JSON.stringify(j), {}, null);
  if(cur && cur.id===id) cur.name = name;
  await refreshList();
}
async function removeProject(id){
  await flush();
  await store().remove(id);
  const t = thumbs.get(id); if(t){ URL.revokeObjectURL(t.url); thumbs.delete(id); }
  if(cur && cur.id===id){ cur = null; remember(null); loading = true; clearState(); loading = false; }
  await refreshList();
}

/* ---------- strip on the home screen ---------- */
const fmtMB = (b)=>b<1e5 ? '<0.1 MB' : (b/1e6).toFixed(1)+' MB';
function ago(t){
  const s = Math.max(0,(Date.now()-t)/1000);
  if(s<60) return 'just now'; if(s<3600) return Math.round(s/60)+' min ago'; if(s<86400) return Math.round(s/3600)+' h ago';
  return new Date(t).toLocaleDateString('en-GB',{day:'numeric',month:'short',year:'numeric'});
}
async function refreshList(){
  let rows = [];
  try{ rows = await store().list(); }catch(e){}
  list = rows.map(r=>{ try{ const j = JSON.parse(r.json); return { id:r.id, name:j.name, createdAt:j.createdAt, updatedAt:j.updatedAt, bytes:r.bytes }; }catch(e){ return null; } })
    .filter(Boolean).sort((a,b)=>b.updatedAt-a.updatedAt);
  for(const p of list){
    const t = thumbs.get(p.id);
    if(t && t.at===p.updatedAt) continue;
    if(t) URL.revokeObjectURL(t.url);
    let b = null; try{ b = await store().read(p.id,'thumb.jpg'); }catch(e){}
    thumbs.set(p.id, b ? {at:p.updatedAt, url:URL.createObjectURL(b)} : {at:p.updatedAt, url:''});
  }
  renderStrip();
}
const DICE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="3.5" width="17" height="17" rx="4"/><circle cx="8.5" cy="8.5" r="1" fill="currentColor"/><circle cx="15.5" cy="8.5" r="1" fill="currentColor"/><circle cx="12" cy="12" r="1" fill="currentColor"/><circle cx="8.5" cy="15.5" r="1" fill="currentColor"/><circle cx="15.5" cy="15.5" r="1" fill="currentColor"/></svg>';
function renderStrip(){
  const strip = $('projStrip'); if(!strip) return;
  strip.textContent = '';
  const add = document.createElement('button'); add.id = 'projNew'; add.className = 'pcard pnew'; add.textContent = '+ New project'; add.onclick = ()=>newProject();
  add.setAttribute('role','listitem'); strip.appendChild(add);
  let total = 0;
  for(const p of list){
    total += p.bytes;
    const c = document.createElement('div'); c.className = 'pcard'+(cur&&cur.id===p.id?' cur':''); c.dataset.id = p.id; c.setAttribute('role','listitem');
    const th = document.createElement('button'); th.className = 'pthumb'; th.setAttribute('aria-label','Open '+p.name);
    const t = thumbs.get(p.id);
    if(t && t.url){ const im = document.createElement('img'); im.src = t.url; im.alt = ''; th.appendChild(im); } else th.textContent = 'No frames yet';
    th.onclick = ()=>openProject(p.id);
    const row = document.createElement('div'); row.className = 'prow';
    const nm = document.createElement('span'); nm.className = 'pname'; nm.tabIndex = 0; nm.setAttribute('role','button'); nm.textContent = p.name; nm.title = 'Double-click to rename';
    const edit = ()=>{
      const inp = document.createElement('input'); inp.className = 'pedit'; inp.value = p.name; inp.maxLength = MAXNAME; inp.setAttribute('aria-label','Project name');
      let fin = false; const end = (ok)=>{ if(fin) return; fin = true; if(ok) rename(p.id,inp.value); else renderStrip(); };
      inp.onkeydown = (e)=>{ e.stopPropagation(); if(e.key==='Enter') end(true); else if(e.key==='Escape') end(false); };
      inp.onblur = ()=>end(true);
      row.replaceChild(inp,nm); inp.focus(); inp.select();
    };
    nm.ondblclick = edit; nm.onkeydown = (e)=>{ if(e.key==='F2'||e.key==='Enter') edit(); };
    const dice = document.createElement('button'); dice.className = 'pmini pdice'; dice.title = dice.ariaLabel = 'New random name'; dice.innerHTML = DICE;
    dice.onclick = ()=>rename(p.id, genName(takenNames()));
    const del = document.createElement('button'); del.className = 'pmini pdel'; del.title = del.ariaLabel = 'Delete project'; del.textContent = '×';
    let armed = 0;
    del.onclick = ()=>{
      if(!armed){ del.classList.add('armed'); del.textContent = 'Delete?'; del.ariaLabel = 'Click again to delete '+p.name; armed = setTimeout(()=>{ armed = 0; del.classList.remove('armed'); del.textContent = '×'; del.ariaLabel = 'Delete project'; },3000); return; }
      clearTimeout(armed); removeProject(p.id);
    };
    row.append(nm,dice,del);
    const info = document.createElement('div'); info.className = 'pinfo';
    const w = document.createElement('span'); w.textContent = 'Edited '+ago(p.updatedAt); const z = document.createElement('span'); z.className = 'psz'; z.textContent = fmtMB(p.bytes);
    info.append(w,z);
    c.append(th,row,info); strip.appendChild(c);
  }
  $('projSize').textContent = ''; $('projSize').parentNode.title = 'Projects use '+fmtMB(total).replace('<0.1 MB','0.1 MB');
}

/* ---------- start: resume the last project ---------- */
(async function boot(){
  await refreshList();
  let id = null; try{ id = localStorage.getItem(LAST_KEY); }catch(e){}
  if(!list.some(p=>p.id===id)) id = list[0] && list[0].id;
  if(id && !frames.length) await loadProject(id);
  bootDone = true;
  if(frames.length && (!cur || !cur.id)) touch();
})();

// The project's own copy of a photo, used when the original file can no longer be read (moved or deleted).
async function photoCopy(ph){
  if(!cur) return null;
  try{ await chain; const b = await store().read(cur.id,'p'+ph.id+'.jpg'); return b ? new File([b], ph.name||('p'+ph.id+'.jpg'), {type:'image/jpeg'}) : null; }catch(e){ return null; }
}
return { touch, flush, photoCopy, names:(n)=>{ const r = []; for(let i=0;i<n;i++) r.push(genName()); return r; }, bad };
})();
