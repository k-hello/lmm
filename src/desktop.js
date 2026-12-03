/* Desktop only: update footer. Does nothing in a normal browser. */
(function(){
  const d = window.lmmDesktop;
  if(!d) return;
  document.documentElement.classList.add('desktop');
  const foot = document.getElementById('appfoot'), btn = document.getElementById('updBtn'),
        txt = document.getElementById('updTxt'), ver = document.getElementById('updVer'),
        auto = document.getElementById('autoUpd');
  foot.hidden = false;
  ver.textContent = 'v' + d.version;
  let state = 'idle', timer = null, readyVer = '';
  const set = (s, label, disabled) => { state = s; btn.dataset.state = s; txt.textContent = label; btn.disabled = !!disabled; };
  const idle = () => set('idle', 'Check for updates', false);
  const later = (ms, fn) => { clearTimeout(timer); timer = setTimeout(fn, ms); };
  idle();

  // Feedback: opens a prefilled GitHub issue form in the default browser (becomes a "user request" on the repo).
  const REPO = '{{REPO}}';
  const issue = (tpl) => window.open('https://github.com/'+REPO+'/issues/new?template='+tpl+'&version='+encodeURIComponent('v'+d.version), '_blank');
  document.getElementById('fbBug').addEventListener('click', ()=>issue('bug.yml'));
  document.getElementById('fbIdea').addEventListener('click', ()=>issue('idea.yml'));

  // Projects: autosaved files in the user data folder, reached through the preload (see projects.js).
  if(d.projects){
    const P = d.projects;
    window.lmmProjectsBackend = {
      list: () => P.list(),
      read: async (id, name) => { const b = await P.read(id, name); return b ? new Blob([b]) : null; },
      write: async (id, json, files, keep) => {
        const arr = []; for(const n of Object.keys(files)) arr.push({ name: n, data: await files[n].arrayBuffer() });
        return P.write(id, json, arr, keep);
      },
      remove: (id) => P.remove(id),
      backup: (id) => P.backup(id),
      status: () => P.status(),
    };
    // The window is about to close, quit or restart: save now and say whether it worked (false = it did not).
    d.onFlush(() => (window.__lmmFlush ? window.__lmmFlush() : true));
  }
  // A .lmm file to open (double-click, command line, Open project file). The page may still be starting up, so wait for it.
  if(d.onOpenFile){
    d.onOpenFile(async (f) => {
      for(let i = 0; i < 300 && !window.__lmmOpenFile; i++) await new Promise(r => setTimeout(r, 100));
      if(window.__lmmOpenFile) window.__lmmOpenFile(f); // shows its own messages
    });
  }
  if(d.ready) d.ready();

  d.getSettings().then(s => { auto.checked = !!s.autoUpdate; });
  auto.addEventListener('change', () => d.setAutoUpdate(auto.checked));

  btn.addEventListener('click', async () => {
    if(state === 'ready'){
      // Save first, then restart; never restart while a save is running. If saving fails the person is asked, and a "no" comes back here.
      set('saving', 'Saving...', true);
      let went = false; try { went = await d.restart(); } catch(e) {}
      if(!went) set('ready', 'Update ready, restart to enjoy!', false);
      return;
    }
    if(state !== 'idle') return;
    set('checking', 'Checking...', true);
    d.checkForUpdates();
  });

  d.onUpdate((e) => {
    clearTimeout(timer);
    if(e.state === 'checking') set('checking', 'Checking...', true);
    else if(e.state === 'none'){ set('none', 'Up to date', true); later(4500, idle); }
    else if(e.state === 'available'){ readyVer = e.version || ''; set('downloading', 'Downloading update...', true); }
    else if(e.state === 'downloading') set('downloading', 'Downloading update ' + Math.round(e.percent || 0) + '%', true);
    else if(e.state === 'ready'){ set('ready', 'Update ready, restart to enjoy!', false); }
    else if(e.state === 'error'){ set('error', "Couldn't check for updates", true); later(3000, idle); }
  });

  /* ---------- Settings: where files go (desktop only; the web build keeps this block hidden) ---------- */
  if(d.folders){
    const F = d.folders, $ = (id) => document.getElementById(id);
    const mb = (b) => b < 1e5 ? 'less than 0.1 MB' : b < 1e9 ? (b / 1e6).toFixed(1) + ' MB' : (b / 1e9).toFixed(2) + ' GB';
    const plural = (n, w) => n + ' ' + w + (n === 1 ? '' : 's');
    let busy = false;
    $('setFolders').hidden = false;
    const msg = (text, kind) => { const m = $('setMsg'); m.textContent = text || ''; m.dataset.kind = kind || ''; m.hidden = !text; };
    const lock = (on) => { busy = on; ['setProjChoose', 'setProjDefault', 'setExpChoose', 'setExpDefault', 'setGo', 'setNo'].forEach(id => { $(id).disabled = on; }); };
    async function refresh(){
      const s = await d.folders.get(); if(!s) return;
      $('setProjPath').textContent = s.projects.path;
      $('setProjInfo').textContent = plural(s.projects.count, 'project') + ', ' + mb(s.projects.bytes) + (s.projects.isDefault ? '. This is the default folder.' : '.');
      $('setProjDefault').hidden = s.projects.isDefault; $('setProjDefault').dataset.path = s.projects.defaultPath;
      $('setExpPath').textContent = s.exports.path;
      $('setExpInfo').textContent = s.exports.isDefault ? 'Videos, photos and project copies start here. This is the default folder.' : 'Videos, photos and project copies start here.';
      $('setExpDefault').hidden = s.exports.isDefault; $('setExpDefault').dataset.path = s.exports.defaultPath;
      if(s.projects.fallback) msg('Your projects folder (' + s.projects.chosen + ') could not be found, so the default folder is being used. Reconnect the drive and restart the app, or choose another folder.', 'err');
    }
    new MutationObserver(() => { if(document.body.dataset.view === 'settings'){ $('setConfirm').hidden = true; msg(''); refresh(); } }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });

    async function changeProjects(dir){
      if(busy) return;
      msg(''); lock(true);
      try{
        if(dir == null) dir = await d.folders.choose('projects');
        if(!dir) return;
        const plan = await d.folders.plan(dir);
        if(!plan.ok){ msg(plan.message, 'err'); return; }
        const q = $('setConfirm');
        $('setConfirmText').textContent = (plan.count
          ? 'Copy ' + plural(plan.count, 'project') + ' (' + mb(plan.bytes) + ') to ' + plan.path + '?'
          : 'Use ' + plan.path + ' for your projects?')
          + (plan.count ? ' Your originals stay where they are and are not deleted. The app switches to the new folder once every copy has been checked.' : ' You have no projects to copy yet.')
          + (plan.existing ? ' The new folder already holds ' + plural(plan.existing, 'project') + '; they will not be touched.' : '');
        $('setGo').textContent = plan.count ? 'Copy and switch' : 'Switch folder';
        q.hidden = false; $('setGo').disabled = false; $('setNo').disabled = false; $('setGo').focus(); // the other buttons stay off until you decide
        const yes = await new Promise((res) => { $('setGo').onclick = () => res(true); $('setNo').onclick = () => res(false); });
        q.hidden = true;
        if(!yes){ msg('Nothing was changed.'); return; }
        lock(true); msg('Copying your projects. Please keep the app open...');
        const r = await d.folders.apply(dir);
        if(!r.ok){ msg(r.message, 'err'); return; }
        if(window.__lmmProjectsMoved) await window.__lmmProjectsMoved(r.map);
        msg('Done. Your projects are now kept in ' + r.path + '. ' + (r.copied + r.skipped ? 'The originals are still in ' + r.from + ' and can be deleted by you when you are happy.' : ''), 'ok');
      } catch(e){ msg('Something went wrong, and nothing was changed. Try again, or choose another folder.', 'err'); }
      finally { lock(false); refresh(); }
    }
    async function changeExports(dir){
      if(busy) return;
      msg(''); lock(true);
      try{
        if(dir == null) dir = await d.folders.choose('exports');
        if(dir == null) return;
        const r = await d.folders.setExports(dir);
        msg(r.ok ? 'Done. Exports now start in ' + r.path + '.' : r.message, r.ok ? 'ok' : 'err');
      } catch(e){ msg('Something went wrong, and nothing was changed. Try again.', 'err'); }
      finally { lock(false); refresh(); }
    }
    $('setProjChoose').addEventListener('click', () => changeProjects());
    $('setProjDefault').addEventListener('click', () => changeProjects($('setProjDefault').dataset.path));
    $('setExpChoose').addEventListener('click', () => changeExports());
    $('setExpDefault').addEventListener('click', () => changeExports(''));
    refresh();
  }
})();
