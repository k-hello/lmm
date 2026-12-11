// Usage: node scripts/build.js web|desktop
// web     -> dist/web/index.html       (libraries from CDN; used for the browser/artifact/Pages build)
// desktop -> dist/desktop/*            (libraries and fonts bundled locally; works offline)
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const arg = process.argv[2];
const mode = arg === 'desktop' ? 'desktop' : arg === 'site' ? 'site' : 'web';
const rd = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const brand = JSON.parse(rd('brand.json'));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
const tokens = (s) => s
  .replace(/\{\{NAME\}\}/g, brand.name).replace(/\{\{TAGLINE\}\}/g, brand.tagline)
  .replace(/\{\{PDF_PRODUCER\}\}/g, brand.pdfProducer)
  .replace(/\{\{REPO\}\}/g, brand.githubRepo).replace(/\{\{INSTALLER\}\}/g, brand.installerFile);

if (mode === 'site') {
  // GitHub Pages: landing page only
  const o = path.join(root, 'dist', 'site');
  fs.rmSync(o, { recursive: true, force: true }); fs.mkdirSync(o, { recursive: true });
  fs.writeFileSync(path.join(o, 'index.html'), tokens(rd('site/index.html')));
  fs.cpSync(path.join(root, 'site', 'img'), path.join(o, 'img'), { recursive: true });
  { // self-hosted fonts: no request to any third party
    const fd = path.join(o, 'fonts'); fs.mkdirSync(fd, { recursive: true });
    const nm = (p) => path.join(root, 'node_modules', p); let css = '';
    for (const [pkg, fam, ws] of [['bricolage-grotesque', 'Bricolage Grotesque', [500, 700, 800]], ['dm-sans', 'DM Sans', [400, 500, 700]]]) for (const w of ws) {
      const f = `${pkg}-latin-${w}-normal.woff2`; fs.copyFileSync(nm(`@fontsource/${pkg}/files/${f}`), path.join(fd, f));
      css += `@font-face{font-family:"${fam}";font-style:normal;font-weight:${w};font-display:swap;src:url(${f}) format("woff2")}\n`;
    }
    fs.writeFileSync(path.join(fd, 'fonts.css'), css);
  }
  if (fs.existsSync(path.join(root, 'site', 'watch'))) { // the film page: /watch/
    fs.mkdirSync(path.join(o, 'watch'), { recursive: true });
    fs.writeFileSync(path.join(o, 'watch', 'index.html'), tokens(rd('site/watch/index.html')));
  }
  if (fs.existsSync(path.join(root, 'site', 'video'))) fs.cpSync(path.join(root, 'site', 'video'), path.join(o, 'video'), { recursive: true });
  fs.writeFileSync(path.join(o, '.nojekyll'), '');
  console.log('site built ->', path.relative(root, o));
  process.exit(0);
}

let app = rd('src/app.js').replace('/*__PREP__*/', () => rd('src/prep.js')).replace('/*__PROJECTS__*/', () => rd('src/projects.js'));
let html = rd('src/template.html');
{ // Two elements with the same id break buttons silently (v1.0.3 bug): stop the build instead.
  const ids = {}; for (const m of html.matchAll(/\bid="([^"{]+)"/g)) ids[m[1]] = (ids[m[1]] || 0) + 1;
  const dup = Object.keys(ids).filter(k => ids[k] > 1);
  if (dup.length) { console.error('Duplicate ids in template.html: ' + dup.join(', ')); process.exit(1); }
}
html = html.replace('/*__CORE__*/', () => rd('src/core.js'));
html = html.replace('/*__DESKTOP__*/', () => (mode === 'desktop' ? rd('src/desktop.js') : ''));
html = html.replace('/*__APP__*/', () => app);
html = tokens(html);

const out = path.join(root, 'dist', mode);
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

if (mode === 'desktop') {
  const v = path.join(out, 'vendor'); fs.mkdirSync(path.join(v, 'fonts'), { recursive: true });
  const nm = (p) => path.join(root, 'node_modules', p);
  fs.copyFileSync(nm('heic2any/dist/heic2any.min.js'), path.join(v, 'heic2any.min.js'));
  fs.copyFileSync(nm('pdfjs-dist/build/pdf.min.js'), path.join(v, 'pdf.min.js'));
  fs.copyFileSync(nm('pdfjs-dist/build/pdf.worker.min.js'), path.join(v, 'pdf.worker.min.js'));
  fs.copyFileSync(nm('mp4-muxer/build/mp4-muxer.js'), path.join(v, 'mp4-muxer.js'));
  const fonts = [['bricolage-grotesque', 'Bricolage Grotesque', [500, 700, 800]], ['dm-sans', 'DM Sans', [400, 500, 700]]];
  let css = '';
  for (const [pkg, fam, ws] of fonts) for (const w of ws) {
    const f = `${pkg}-latin-${w}-normal.woff2`;
    fs.copyFileSync(nm(`@fontsource/${pkg}/files/${f}`), path.join(v, 'fonts', f));
    css += `@font-face{font-family:"${fam}";font-style:normal;font-weight:${w};font-display:swap;src:url(fonts/${f}) format("woff2")}\n`;
  }
  fs.writeFileSync(path.join(v, 'fonts.css'), css);
  const swap = (from, to, label) => { if (!html.includes(from)) throw new Error('build: missing ' + label); html = html.split(from).join(to); };
  swap('https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js', 'vendor/heic2any.min.js', 'heic2any url');
  swap('https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/', 'vendor/', 'pdfjs url');
  swap('https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.min.js', 'vendor/mp4-muxer.js', 'mp4-muxer url');
  html = html.replace(/<link rel="preconnect" href="https:\/\/fonts\.googleapis\.com">\s*\n?\s*<link rel="stylesheet" href="https:\/\/fonts\.googleapis\.com[^>]*>/, '<link rel="stylesheet" href="vendor/fonts.css">');
  if (/googleapis|cdn\.jsdelivr/.test(html)) throw new Error('build: external URL left in desktop build');
}
{ // Home mosaic photos (src/img). Desktop: copied next to index.html, served by the lmm:// protocol.
  // Web: inlined as data URIs, so the single index.html works on its own.
  const imgDir = path.join(root, 'src', 'img');
  const used = [...new Set([...html.matchAll(/src="img\/([\w.-]+\.jpg)"/g)].map(m => m[1]))];
  for (const f of used) if (!fs.existsSync(path.join(imgDir, f))) throw new Error('build: missing src/img/' + f);
  if (mode === 'desktop') fs.cpSync(imgDir, path.join(out, 'img'), { recursive: true });
  else html = html.replace(/src="img\/([\w.-]+\.jpg)"/g, (m, f) => 'src="data:image/jpeg;base64,' + fs.readFileSync(path.join(imgDir, f)).toString('base64') + '"');
}
fs.writeFileSync(path.join(out, 'index.html'), html);
console.log(mode, 'built', html.length, 'bytes ->', path.relative(root, out));
