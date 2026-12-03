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
    };
    // The window is about to close: save now.
    d.onFlush(() => (window.__lmmFlush ? window.__lmmFlush() : null));
  }

  d.getSettings().then(s => { auto.checked = !!s.autoUpdate; });
  auto.addEventListener('change', () => d.setAutoUpdate(auto.checked));

  btn.addEventListener('click', async () => {
    if(state === 'ready'){ d.restart(!!(window.__lmmHasWork && window.__lmmHasWork())); return; }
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
})();
