/* Frame detection + perspective warp core. Pure JS, no dependencies.
   Works in the browser and in Node (for testing).
   Image format everywhere: {data: Uint8ClampedArray RGBA, width, height} */
(function (root) {
  'use strict';

  /* ---------- downscale (box average) to max side ---------- */
  function downscale(img, maxSide) {
    const { width: w, height: h, data } = img;
    const s = Math.min(1, maxSide / Math.max(w, h));
    if (s === 1) return { data, width: w, height: h, scale: 1 };
    const nw = Math.max(1, Math.round(w * s)), nh = Math.max(1, Math.round(h * s));
    const out = new Uint8ClampedArray(nw * nh * 4);
    for (let y = 0; y < nh; y++) {
      const y0 = Math.floor(y / s), y1 = Math.min(h, Math.max(y0 + 1, Math.floor((y + 1) / s)));
      for (let x = 0; x < nw; x++) {
        const x0 = Math.floor(x / s), x1 = Math.min(w, Math.max(x0 + 1, Math.floor((x + 1) / s)));
        let r = 0, g = 0, b = 0, n = 0;
        for (let yy = y0; yy < y1; yy++) {
          let i = (yy * w + x0) * 4;
          for (let xx = x0; xx < x1; xx++, i += 4) { r += data[i]; g += data[i + 1]; b += data[i + 2]; n++; }
        }
        const o = (y * nw + x) * 4;
        out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
      }
    }
    return { data: out, width: nw, height: nh, scale: nw / w };
  }

  /* ---------- paper colour estimate ---------- */
  // Paper = bright, low-chroma. Take the median colour of the brightest low-chroma pixels.
  function estimatePaper(small) {
    const { data, width: w, height: h } = small;
    const n = w * h;
    const score = new Float32Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const r = data[p], g = data[p + 1], b = data[p + 2];
      const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
      score[i] = (r + g + b) / 3 - 2.5 * (mx - mn);
    }
    const sorted = Float32Array.from(score).sort();
    const thr = sorted[Math.floor(n * 0.93)];
    const rs = [], gs = [], bs = [];
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      if (score[i] >= thr) { rs.push(data[p]); gs.push(data[p + 1]); bs.push(data[p + 2]); }
    }
    const med = (a) => { a.sort((x, y) => x - y); return a[a.length >> 1]; };
    return [med(rs), med(gs), med(bs)];
  }

  /* ---------- flat-field: estimate local paper colour on a coarse grid ---------- */
  function illuminationMap(small, paperGlobal) {
    const { data, width: w, height: h } = small;
    const G = 10;                       // 10 x 10 cells
    const cw = w / G, ch = h / G;
    const cellCol = new Array(G * G).fill(null);
    const pg = paperGlobal;
    const pgScore = (pg[0] + pg[1] + pg[2]) / 3 - 2.5 * (Math.max(pg[0], pg[1], pg[2]) - Math.min(pg[0], pg[1], pg[2]));
    for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) {
      const xs = Math.floor(gx * cw), xe = Math.floor((gx + 1) * cw), ys = Math.floor(gy * ch), ye = Math.floor((gy + 1) * ch);
      const sc = [];
      for (let y = ys; y < ye; y += 2) for (let x = xs; x < xe; x += 2) {
        const p = (y * w + x) * 4; const r = data[p], g = data[p + 1], b = data[p + 2];
        sc.push([(r + g + b) / 3 - 2.5 * (Math.max(r, g, b) - Math.min(r, g, b)), r, g, b]);
      }
      if (!sc.length) continue;
      sc.sort((a, b) => b[0] - a[0]);
      const top = sc.slice(0, Math.max(1, Math.floor(sc.length * 0.1)));
      const m = top.reduce((a, t) => [a[0] + t[0], a[1] + t[1], a[2] + t[2], a[3] + t[3]], [0, 0, 0, 0]).map(v => v / top.length);
      // valid only if it looks like paper: score close to global paper score and low chroma
      if (m[0] > pgScore * 0.6 && m[0] > pgScore - 70) cellCol[gy * G + gx] = [m[1], m[2], m[3]];
    }
    // fill invalid cells from neighbours
    for (let it = 0; it < 30; it++) {
      let changed = false;
      const next = cellCol.slice();
      for (let gy = 0; gy < G; gy++) for (let gx = 0; gx < G; gx++) {
        if (cellCol[gy * G + gx]) continue;
        let n = 0, acc = [0, 0, 0];
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const x = gx + dx, y = gy + dy; if (x < 0 || y < 0 || x >= G || y >= G) continue;
          const c = cellCol[y * G + x]; if (c) { n++; acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; }
        }
        if (n) { next[gy * G + gx] = [acc[0] / n, acc[1] / n, acc[2] / n]; changed = true; }
      }
      for (let i = 0; i < cellCol.length; i++) cellCol[i] = next[i];
      if (!changed) break;
    }
    for (let i = 0; i < cellCol.length; i++) if (!cellCol[i]) cellCol[i] = pg.slice();
    // bilinear lookup
    return function (x, y) {
      const fx = Math.min(G - 1, Math.max(0, x / cw - 0.5)), fy = Math.min(G - 1, Math.max(0, y / ch - 0.5));
      const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(G - 1, x0 + 1), y1 = Math.min(G - 1, y0 + 1);
      const tx = fx - x0, ty = fy - y0;
      const c00 = cellCol[y0 * G + x0], c10 = cellCol[y0 * G + x1], c01 = cellCol[y1 * G + x0], c11 = cellCol[y1 * G + x1];
      return [0, 1, 2].map(k => (c00[k] * (1 - tx) + c10[k] * tx) * (1 - ty) + (c01[k] * (1 - tx) + c11[k] * tx) * ty);
    };
  }

  /* ---------- binary morphology (separable, square kernel) ---------- */
  function dilate(mask, w, h, r) {
    if (r <= 0) return mask;
    const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      let last = -1e9;
      // forward pass: distance to previous 1
      const row = y * w;
      const dist = new Int32Array(w);
      let d = 1e9;
      for (let x = 0; x < w; x++) { d = mask[row + x] ? 0 : d + 1; dist[x] = d; }
      d = 1e9;
      for (let x = w - 1; x >= 0; x--) { d = mask[row + x] ? 0 : d + 1; if (d < dist[x]) dist[x] = d; tmp[row + x] = dist[x] <= r ? 1 : 0; }
    }
    for (let x = 0; x < w; x++) {
      const dist = new Int32Array(h);
      let d = 1e9;
      for (let y = 0; y < h; y++) { d = tmp[y * w + x] ? 0 : d + 1; dist[y] = d; }
      d = 1e9;
      for (let y = h - 1; y >= 0; y--) { d = tmp[y * w + x] ? 0 : d + 1; if (d < dist[y]) dist[y] = d; out[y * w + x] = dist[y] <= r ? 1 : 0; }
    }
    return out;
  }
  function invert(m) { const o = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) o[i] = m[i] ? 0 : 1; return o; }
  function erode(mask, w, h, r) { return invert(dilate(invert(mask), w, h, r)); }

  /* ---------- fill SMALL holes only (paint specks, white text). Large enclosed paper stays background ---------- */
  function fillSmallHoles(mask, w, h, maxArea) {
    const seen = new Uint8Array(w * h);
    const out = Uint8Array.from(mask);
    const stack = [];
    for (let s = 0; s < mask.length; s++) {
      if (mask[s] || seen[s]) continue;
      const cells = [];
      let touches = false;
      seen[s] = 1; stack.push(s);
      while (stack.length) {
        const i = stack.pop(); cells.push(i);
        const x = i % w, y = (i / w) | 0;
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touches = true;
        if (x > 0 && !mask[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; stack.push(i - 1); }
        if (x < w - 1 && !mask[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; stack.push(i + 1); }
        if (y > 0 && !mask[i - w] && !seen[i - w]) { seen[i - w] = 1; stack.push(i - w); }
        if (y < h - 1 && !mask[i + w] && !seen[i + w]) { seen[i + w] = 1; stack.push(i + w); }
      }
      if (!touches && cells.length <= maxArea) for (const i of cells) out[i] = 1;
    }
    return out;
  }

  /* ---------- connected components (4-conn) ---------- */
  function components(mask, w, h) {
    const label = new Int32Array(w * h);
    const comps = [];
    const stack = [];
    let id = 0;
    for (let s = 0; s < mask.length; s++) {
      if (!mask[s] || label[s]) continue;
      id++;
      let area = 0, sx = 0, sy = 0;
      label[s] = id; stack.push(s);
      while (stack.length) {
        const i = stack.pop(); const x = i % w, y = (i / w) | 0;
        area++; sx += x; sy += y;
        if (x > 0 && mask[i - 1] && !label[i - 1]) { label[i - 1] = id; stack.push(i - 1); }
        if (x < w - 1 && mask[i + 1] && !label[i + 1]) { label[i + 1] = id; stack.push(i + 1); }
        if (y > 0 && mask[i - w] && !label[i - w]) { label[i - w] = id; stack.push(i - w); }
        if (y < h - 1 && mask[i + w] && !label[i + w]) { label[i + w] = id; stack.push(i + w); }
      }
      comps.push({ id, area, cx: sx / area, cy: sy / area });
    }
    return { label, comps };
  }

  /* ---------- convex hull (monotone chain) ---------- */
  function convexHull(pts) {
    pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lo = [];
    for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
    const up = [];
    for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
    up.pop(); lo.pop();
    return lo.concat(up);
  }

  /* ---------- order 4 points as TL, TR, BR, BL (clockwise from top-left) ---------- */
  function orderCorners(q) {
    const cx = q.reduce((a, p) => a + p[0], 0) / 4, cy = q.reduce((a, p) => a + p[1], 0) / 4;
    const byAngle = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
    // angles ascending from -PI: starts at left/top-left going clockwise in image coords (y down)
    // find the TL: min x+y
    let k = 0, best = 1e18;
    byAngle.forEach((p, i) => { const s = p[0] + p[1]; if (s < best) { best = s; k = i; } });
    return [0, 1, 2, 3].map(i => byAngle[(k + i) % 4]);
  }

  function polyArea(p) {
    let a = 0;
    for (let i = 0; i < p.length; i++) { const j = (i + 1) % p.length; a += p[i][0] * p[j][1] - p[j][0] * p[i][1]; }
    return Math.abs(a) / 2;
  }

  /* ---------- main: detect the frame quad ---------- */
  // opts: {sensitivity: 0.5 (0..1, higher = more pixels count as frame)}
  // returns {corners:[[x,y]x4] in ORIGINAL pixel coords (TL,TR,BR,BL), confidence 0..1, notes:[]}
  function prepareMask(img, opts) {
    opts = opts || {};
    const sens = opts.sensitivity == null ? 0.5 : opts.sensitivity;
    const small = downscale(img, opts.maxSide || 900);
    const { width: w, height: h, data } = small;
    const paper = estimatePaper(small);
    const n = w * h;
    const dist = new Float32Array(n);
    let maxd = 1;
    const illum = illuminationMap(small, paper);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x, p = i * 4;
      const L = illum(x, y);
      const dr = data[p] * paper[0] / Math.max(1, L[0]) - paper[0];
      const dg = data[p + 1] * paper[1] / Math.max(1, L[1]) - paper[1];
      const db = data[p + 2] * paper[2] / Math.max(1, L[2]) - paper[2];
      const d = Math.sqrt(dr * dr + dg * dg + db * db);
      dist[i] = d; if (d > maxd) maxd = d;
    }
    // threshold: Otsu on the distance histogram, then biased by sensitivity
    const bins = 64, hist = new Float64Array(bins);
    for (let i = 0; i < n; i++) hist[Math.min(bins - 1, (dist[i] / maxd * bins) | 0)]++;
    let sumAll = 0; for (let b = 0; b < bins; b++) sumAll += b * hist[b];
    let wB = 0, sumB = 0, bestVar = -1, otsu = 8;
    for (let b = 0; b < bins; b++) {
      wB += hist[b]; if (!wB) continue; const wF = n - wB; if (!wF) break;
      sumB += b * hist[b];
      const mB = sumB / wB, mF = (sumAll - sumB) / wF;
      const v = wB * wF * (mB - mF) * (mB - mF);
      if (v > bestVar) { bestVar = v; otsu = b; }
    }
    let thr = (otsu / bins) * maxd;
    // paper vs frame: the paper cluster is low distance. Cap threshold into a sane range.
    thr = Math.min(Math.max(thr, 18), 70);
    thr *= (1.5 - sens); // sens 0.5 -> x1, 1 -> x0.5, 0 -> x1.5
    let mask = new Uint8Array(n);
    for (let i = 0; i < n; i++) mask[i] = dist[i] > thr ? 1 : 0;

    const side = Math.max(w, h);
    const rClose = Math.max(1, Math.round(side * 0.0025));
    const rOpen = Math.max(1, Math.round(side * 0.004));
    mask = erode(dilate(mask, w, h, rClose), w, h, rClose);     // close: fill specks on the edge
    mask = fillSmallHoles(mask, w, h, Math.round(w * h * 0.01));
    mask = dilate(erode(mask, w, h, rOpen), w, h, rOpen);       // open: cut thin bridges to neighbours

    const { label, comps } = components(mask, w, h);
    return { mask, label, comps, w, h, small, paper, thr };
  }

  /* ---------- robust line fit (trimmed least squares): y = a*x + b ---------- */
  function fitLine(pts) {
    let P = pts;
    let a = 0, b = 0;
    for (let it = 0; it < 5; it++) {
      const n = P.length; if (n < 3) break;
      let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (const p of P) { sx += p[0]; sy += p[1]; sxx += p[0] * p[0]; sxy += p[0] * p[1]; }
      const den = n * sxx - sx * sx;
      a = Math.abs(den) < 1e-9 ? 0 : (n * sxy - sx * sy) / den; b = (sy - a * sx) / n;
      const res = pts.map(p => [Math.abs(p[1] - (a * p[0] + b)), p]);
      res.sort((m, k) => m[0] - k[0]);
      P = res.slice(0, Math.max(3, Math.floor(res.length * (it < 3 ? 0.6 : 0.8)))).map(r => r[1]);
    }
    return { a, b };
  }
  function lineIntersect(l1, l2, swap1, swap2) {
    // each line is expressed either as v = a*u+b (swap=false) or u = a*v+b (swap=true)
    // convert both to u,v: solve
    let A1, B1, C1, A2, B2, C2;
    if (!swap1) { A1 = l1.a; B1 = -1; C1 = -l1.b; } else { A1 = -1; B1 = l1.a; C1 = -l1.b; }
    if (!swap2) { A2 = l2.a; B2 = -1; C2 = -l2.b; } else { A2 = -1; B2 = l2.a; C2 = -l2.b; }
    const det = A1 * B2 - A2 * B1;
    if (Math.abs(det) < 1e-9) return null;
    return [(C1 * B2 - C2 * B1) / det, (A1 * C2 - A2 * C1) / det];
  }

  // Fit a quadrilateral to one component using straight-edge fits (ignores paint that spills over the edge).
  function quadFromComponent(label, id, w, h, hull, angle) {
    // rotate pixel coords by -angle so the frame is axis aligned
    const c = Math.cos(angle), s = Math.sin(angle);
    const ur = (x, y) => x * c + y * s, vr = (x, y) => -x * s + y * c;
    let u0 = 1e9, u1 = -1e9, v0 = 1e9, v1 = -1e9;
    for (const p of hull) { const u = ur(p[0], p[1]), v = vr(p[0], p[1]); if (u < u0) u0 = u; if (u > u1) u1 = u; if (v < v0) v0 = v; if (v > v1) v1 = v; }
    const nu = Math.ceil(u1 - u0) + 2, nv = Math.ceil(v1 - v0) + 2;
    const left = new Float32Array(nv).fill(1e9), right = new Float32Array(nv).fill(-1e9);
    const top = new Float32Array(nu).fill(1e9), bottom = new Float32Array(nu).fill(-1e9);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (label[y * w + x] !== id) continue;
      const u = ur(x, y) - u0, v = vr(x, y) - v0;
      const iv = Math.min(nv - 1, Math.max(0, Math.round(v))), iu = Math.min(nu - 1, Math.max(0, Math.round(u)));
      if (u < left[iv]) left[iv] = u; if (u > right[iv]) right[iv] = u;
      if (v < top[iu]) top[iu] = v; if (v > bottom[iu]) bottom[iu] = v;
    }
    const mid = (arr, n, lo, hi, test) => { const o = []; for (let i = Math.floor(n * lo); i < Math.floor(n * hi); i++) if (test(arr[i])) o.push([i, arr[i]]); return o; };
    const L = mid(left, nv, 0.12, 0.88, v => v < 1e8), R = mid(right, nv, 0.12, 0.88, v => v > -1e8);
    const T = mid(top, nu, 0.12, 0.88, v => v < 1e8), B = mid(bottom, nu, 0.12, 0.88, v => v > -1e8);
    if (L.length < 8 || R.length < 8 || T.length < 8 || B.length < 8) return null;
    const lL = fitLine(L), lR = fitLine(R), lT = fitLine(T), lB = fitLine(B);
    // left/right: u = a*v + b  (swap=true); top/bottom: v = a*u + b (swap=false)
    const tl = lineIntersect(lL, lT, true, false), tr = lineIntersect(lR, lT, true, false);
    const br = lineIntersect(lR, lB, true, false), bl = lineIntersect(lL, lB, true, false);
    if (!tl || !tr || !br || !bl) return null;
    const back = (p) => { const u = p[0] + u0, v = p[1] + v0; return [u * c - v * s, u * s + v * c]; };
    return [tl, tr, br, bl].map(back);
  }

  function hullAngle(hull) {
    let bestAng = 0, bestArea = 1e18;
    for (let a = 0; a < 90; a += 0.5) {
      const t = a * Math.PI / 180, c = Math.cos(t), s = Math.sin(t);
      let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9;
      for (const p of hull) {
        const u = p[0] * c + p[1] * s, v = -p[0] * s + p[1] * c;
        if (u < x0) x0 = u; if (u > x1) x1 = u; if (v < y0) y0 = v; if (v > y1) y1 = v;
      }
      const ar = (x1 - x0) * (y1 - y0);
      if (ar < bestArea) { bestArea = ar; bestAng = t; }
    }
    // normalise to (-45, 45]
    let deg = bestAng * 180 / Math.PI; if (deg > 45) deg -= 90;
    return deg * Math.PI / 180;
  }

  function hullQuad(hull, ang) {
    const dirs = [-3, -1, 1, 3].map(k => ang + k * Math.PI / 4);
    const q = dirs.map(t => {
      const dx = Math.cos(t), dy = Math.sin(t);
      let bp = hull[0], bv = -1e18;
      for (const p of hull) { const v = p[0] * dx + p[1] * dy; if (v > bv) { bv = v; bp = p; } }
      return [bp[0], bp[1]];
    });
    return orderCorners(q);
  }

  function boundaryPoints(label, id, w, h) {
    const pts = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (label[i] !== id) continue;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
          label[i - 1] !== id || label[i + 1] !== id || label[i - w] !== id || label[i + w] !== id) pts.push([x, y]);
    }
    return pts;
  }

  /* ---------- main: find every frame on the sheet (reading order) ---------- */
  // returns [{corners, confidence, notes}] in ORIGINAL pixel coordinates (TL,TR,BR,BL each)
  function detectFrames(img, opts) {
    opts = opts || {};
    const prep = prepareMask(img, opts);
    const { label, comps, w, h, small } = prep;
    const k = 1 / small.scale;
    if (!comps.length) return [];
    const minArea = w * h * 0.012;
    const diag = Math.hypot(w, h);
    const cands = comps.filter(c => c.area >= minArea).sort((a, b) => b.area - a.area).slice(0, 24);
    const info = [];
    for (const c of cands) {
      const pts = boundaryPoints(label, c.id, w, h);
      const hull = convexHull(pts.slice());
      if (hull.length < 3) continue;
      const hullA = polyArea(hull);
      info.push({ c, hull, solidity: Math.min(1, c.area / Math.max(1, hullA)), hullA });
    }
    if (!info.length) return [];
    const good = info.filter(i => i.solidity >= 0.8);
    let chosen = [];
    if (good.length) {
      const refArea = Math.max.apply(null, good.map(i => i.c.area));
      chosen = good.filter(i => i.c.area >= refArea * 0.3);
      // single-photo mode: when only a few comps, keep the central one if several unrelated blobs appear
    } else {
      // nothing is solid: fall back to the best central one
      let best = null, bs = -1;
      for (const i of info) { const d = Math.hypot(i.c.cx - w / 2, i.c.cy - h / 2) / diag; const sc = i.c.area * Math.pow(i.solidity, 4) * Math.exp(-Math.pow(d / 0.3, 2)); if (sc > bs) { bs = sc; best = i; } }
      chosen = best ? [best] : [];
    }
    const out = [];
    for (const i of chosen) {
      const ang = hullAngle(i.hull);
      let quad = null, method = 'edges';
      if (Math.abs(ang) < 20 * Math.PI / 180) quad = quadFromComponent(label, i.c.id, w, h, i.hull, ang);
      const hq = hullQuad(i.hull, ang);
      if (quad) {
        // sanity: the fitted quad must be close in area to the hull quad (within 30%)
        const ratio = polyArea(quad) / Math.max(1, polyArea(hq));
        if (!(ratio > 0.7 && ratio < 1.15)) quad = null;
      }
      if (!quad) { quad = hq; method = 'hull'; }
      const qa = polyArea(quad);
      const areaFrac = qa / (w * h);
      const fill = i.c.area / Math.max(1, qa);
      const notes = []; let conf = 1;
      if (method === 'hull') { conf -= 0.2; notes.push('Rough edges'); }
      if (fill < 0.88) { conf -= 0.3; notes.push('Edges look irregular'); }
      if (areaFrac < 0.02) { conf -= 0.4; notes.push('Very small'); }
      if (chosen.length === 1 && areaFrac > 0.97) { conf -= 0.3; notes.push('Fills the whole photo'); }
      out.push({ corners: quad.map(p => [p[0] * k, p[1] * k]), confidence: Math.max(0, conf), notes, cx: i.c.cx, cy: i.c.cy, h: Math.sqrt(qa) });
    }
    // reading order: rows (top to bottom), then left to right
    out.sort((a, b) => a.cy - b.cy);
    const rows = [];
    for (const f of out) {
      const row = rows.find(r => Math.abs(r.cy - f.cy) < f.h * 0.5);
      if (row) { row.items.push(f); row.cy = row.items.reduce((s, x) => s + x.cy, 0) / row.items.length; } else rows.push({ cy: f.cy, items: [f] });
    }
    rows.sort((a, b) => a.cy - b.cy);
    const ordered = [];
    rows.forEach(r => { r.items.sort((a, b) => a.cx - b.cx); r.items.forEach(f => ordered.push({ corners: f.corners, confidence: f.confidence, notes: f.notes })); });
    return ordered;
  }

  // single best frame (used by "re-detect" on a cropped region)
  function detectFrame(img, opts) {
    const all = detectFrames(img, opts);
    if (!all.length) return { corners: null, confidence: 0, notes: ['No frame found'] };
    const w = img.width, h = img.height;
    let best = all[0], bd = 1e18;
    for (const f of all) {
      const cx = f.corners.reduce((s, p) => s + p[0], 0) / 4, cy = f.corners.reduce((s, p) => s + p[1], 0) / 4;
      const d = Math.hypot(cx - w / 2, cy - h / 2); if (d < bd) { bd = d; best = f; }
    }
    return best;
  }

  /* ---------- geometry helpers ---------- */
  const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  function quadSize(c) {
    return { w: (dist2(c[0], c[1]) + dist2(c[3], c[2])) / 2, h: (dist2(c[0], c[3]) + dist2(c[1], c[2])) / 2 };
  }
  // rotate quad corner order by 90deg steps clockwise (k = 0..3)
  function rotateCorners(c, k) {
    k = ((k % 4) + 4) % 4;
    let r = c.slice();
    for (let i = 0; i < k; i++) r = [r[3], r[0], r[1], r[2]];
    return r;
  }

  /* ---------- homography: unit square -> quad (Heckbert) ---------- */
  function squareToQuad(c) {
    const [x0, y0] = c[0], [x1, y1] = c[1], [x2, y2] = c[2], [x3, y3] = c[3];
    const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3;
    const dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
    let a, b, cc, d, e, f, g, hh;
    if (Math.abs(dx3) < 1e-9 && Math.abs(dy3) < 1e-9) {
      a = x1 - x0; b = x2 - x1; cc = x0; d = y1 - y0; e = y2 - y1; f = y0; g = 0; hh = 0;
    } else {
      const den = dx1 * dy2 - dx2 * dy1;
      g = (dx3 * dy2 - dx2 * dy3) / den;
      hh = (dx1 * dy3 - dx3 * dy1) / den;
      a = x1 - x0 + g * x1; b = x3 - x0 + hh * x3; cc = x0;
      d = y1 - y0 + g * y1; e = y3 - y0 + hh * y3; f = y0;
    }
    return [a, b, cc, d, e, f, g, hh];
  }

  /* ---------- warp: sample quad from src into outW x outH (bilinear) ---------- */
  // inset: fraction trimmed from every edge (0..0.1)
  function warpQuad(src, corners, outW, outH, inset, fill) {
    // inset > 0 trims toward the centre; inset < 0 reaches outside the frame (paper edges, pen notes).
    // Anything beyond the photo is filled with paper colour.
    inset = inset || 0; fill = fill || [239, 233, 218];
    let c = corners;
    if (inset) {
      const mid = [(c[0][0] + c[1][0] + c[2][0] + c[3][0]) / 4, (c[0][1] + c[1][1] + c[2][1] + c[3][1]) / 4];
      // shrink each edge inward along its own axes: interpolate corners toward the opposite ones
      const lerp = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
      const tl = lerp(lerp(c[0], c[1], inset), lerp(c[3], c[2], inset), inset);
      const tr = lerp(lerp(c[1], c[0], inset), lerp(c[2], c[3], inset), inset);
      const br = lerp(lerp(c[2], c[3], inset), lerp(c[1], c[0], inset), inset);
      const bl = lerp(lerp(c[3], c[2], inset), lerp(c[0], c[1], inset), inset);
      c = [tl, tr, br, bl];
    }
    const H = squareToQuad(c);
    const [a, b, cc, d, e, f, g, hh] = H;
    const out = new Uint8ClampedArray(outW * outH * 4);
    const sw = src.width, sh = src.height, sd = src.data;
    for (let y = 0; y < outH; y++) {
      const v = (y + 0.5) / outH;
      for (let x = 0; x < outW; x++) {
        const u = (x + 0.5) / outW;
        const wgt = g * u + hh * v + 1;
        const sx = (a * u + b * v + cc) / wgt - 0.5, sy = (d * u + e * v + f) / wgt - 0.5;
        const o0 = (y * outW + x) * 4;
        if (sx < -0.5 || sy < -0.5 || sx > sw - 0.5 || sy > sh - 0.5) { out[o0] = fill[0]; out[o0 + 1] = fill[1]; out[o0 + 2] = fill[2]; out[o0 + 3] = 255; continue; }
        let x0 = Math.floor(sx), y0 = Math.floor(sy);
        const fx = sx - x0, fy = sy - y0;
        let x1 = x0 + 1, y1 = y0 + 1;
        if (x0 < 0) x0 = 0; if (y0 < 0) y0 = 0; if (x1 < 0) x1 = 0; if (y1 < 0) y1 = 0;
        if (x0 > sw - 1) x0 = sw - 1; if (x1 > sw - 1) x1 = sw - 1;
        if (y0 > sh - 1) y0 = sh - 1; if (y1 > sh - 1) y1 = sh - 1;
        const i00 = (y0 * sw + x0) * 4, i10 = (y0 * sw + x1) * 4, i01 = (y1 * sw + x0) * 4, i11 = (y1 * sw + x1) * 4;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        const o = (y * outW + x) * 4;
        out[o] = sd[i00] * w00 + sd[i10] * w10 + sd[i01] * w01 + sd[i11] * w11;
        out[o + 1] = sd[i00 + 1] * w00 + sd[i10 + 1] * w10 + sd[i01 + 1] * w01 + sd[i11 + 1] * w11;
        out[o + 2] = sd[i00 + 2] * w00 + sd[i10 + 2] * w10 + sd[i01 + 2] * w01 + sd[i11 + 2] * w11;
        out[o + 3] = 255;
      }
    }
    return { data: out, width: outW, height: outH };
  }

  /* ---------- minimal ZIP writer (store, no compression) ---------- */
  const crcTable = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  // files: [{name, data: Uint8Array}] -> Uint8Array (zip). Use zipParts for big sets (returns array of Uint8Array pieces)
  function zipParts(files) {
    const enc = new TextEncoder();
    const parts = [], central = [];
    let offset = 0;
    const u16 = (v) => new Uint8Array([v & 255, (v >> 8) & 255]);
    const u32 = (v) => new Uint8Array([v & 255, (v >> 8) & 255, (v >> 16) & 255, (v >>> 24) & 255]);
    const cat = (...a) => { let n = 0; a.forEach(x => n += x.length); const o = new Uint8Array(n); let p = 0; a.forEach(x => { o.set(x, p); p += x.length; }); return o; };
    for (const f of files) {
      const name = enc.encode(f.name), crc = crc32(f.data), size = f.data.length;
      const local = cat(u32(0x04034b50), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(size), u32(size), u16(name.length), u16(0), name);
      parts.push(local, f.data);
      central.push(cat(u32(0x02014b50), u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(size), u32(size), u16(name.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), name));
      offset += local.length + size;
    }
    let cdSize = 0; central.forEach(c => cdSize += c.length);
    const end = cat(u32(0x06054b50), u16(0), u16(0), u16(files.length), u16(files.length), u32(cdSize), u32(offset), u16(0));
    return parts.concat(central, [end]);
  }

  /* ---------- strict ZIP reader (for project files that come from outside) ----------
     Reads stored and deflate entries only. opts: { maxEntries, maxEntryBytes, maxTotalBytes, allow(name) -> bool }.
     Throws Error with e.code 'bad' (not a valid file), 'unsafe' (a name that is not allowed), 'big' (over a size limit). Returns Map name -> Uint8Array. */
  async function unzip(bytes, opts) {
    const o = Object.assign({ maxEntries: 6000, maxEntryBytes: 200 * 1024 * 1024, maxTotalBytes: 1.5 * 1024 * 1024 * 1024, allow: () => true }, opts || {});
    const fail = (code, msg) => { const e = new Error(msg); e.code = code; return e; };
    if (!(bytes instanceof Uint8Array)) bytes = new Uint8Array(bytes);
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), n = bytes.length;
    let eocd = -1;
    for (let i = n - 22; i >= Math.max(0, n - 22 - 65535); i--) { if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; } }
    if (eocd < 0) throw fail('bad', 'no end record');
    const disk = dv.getUint16(eocd + 4, true), cdDisk = dv.getUint16(eocd + 6, true), count = dv.getUint16(eocd + 10, true), cdSize = dv.getUint32(eocd + 12, true), cdOff = dv.getUint32(eocd + 16, true);
    if (disk !== 0 || cdDisk !== 0 || dv.getUint16(eocd + 8, true) !== count) throw fail('bad', 'split archive');
    if (count === 0xFFFF || cdSize === 0xFFFFFFFF || cdOff === 0xFFFFFFFF) throw fail('big', 'zip64');
    if (count > o.maxEntries) throw fail('big', 'too many entries');
    if (cdOff + cdSize > eocd) throw fail('bad', 'bad directory');
    const dec = new TextDecoder('utf-8', { fatal: true }), out = new Map();
    let p = cdOff, total = 0;
    for (let k = 0; k < count; k++) {
      if (p + 46 > cdOff + cdSize || dv.getUint32(p, true) !== 0x02014b50) throw fail('bad', 'bad directory entry');
      const flags = dv.getUint16(p + 8, true), method = dv.getUint16(p + 10, true), crc = dv.getUint32(p + 16, true), csize = dv.getUint32(p + 20, true), usize = dv.getUint32(p + 24, true);
      const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
      if (p + 46 + nl + el + cl > cdOff + cdSize) throw fail('bad', 'bad directory entry');
      let name; try { name = dec.decode(bytes.subarray(p + 46, p + 46 + nl)); } catch (e) { throw fail('unsafe', 'bad name'); }
      p += 46 + nl + el + cl;
      if (!o.allow(name)) throw fail('unsafe', 'unexpected entry ' + name);
      if (out.has(name)) throw fail('unsafe', 'duplicate entry');
      if (flags & 1) throw fail('bad', 'encrypted');
      if (method !== 0 && method !== 8) throw fail('bad', 'unsupported method');
      if (usize > o.maxEntryBytes) throw fail('big', 'entry too big');
      total += usize; if (total > o.maxTotalBytes) throw fail('big', 'total too big');
      if (lo + 30 > n || dv.getUint32(lo, true) !== 0x04034b50) throw fail('bad', 'bad local header');
      const lnl = dv.getUint16(lo + 26, true), lel = dv.getUint16(lo + 28, true), ds = lo + 30 + lnl + lel;
      if (lnl !== nl || dec.decode(bytes.subarray(lo + 30, lo + 30 + lnl)) !== name) throw fail('bad', 'name mismatch');
      if (ds + csize > cdOff || ds + csize > n) throw fail('bad', 'entry outside file');
      const raw = bytes.subarray(ds, ds + csize);
      let data;
      if (method === 0) { if (csize !== usize) throw fail('bad', 'size mismatch'); data = raw; }
      else {
        const parts = []; let got = 0;
        const rd = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
        for (;;) { const r = await rd.read(); if (r.done) break; got += r.value.length; if (got > usize) { try { await rd.cancel(); } catch (e) {} throw fail('big', 'inflates beyond its size'); } parts.push(r.value); }
        if (got !== usize) throw fail('bad', 'size mismatch');
        data = new Uint8Array(got); let q = 0; for (const c of parts) { data.set(c, q); q += c.length; }
      }
      if (crc32(data) !== crc) throw fail('bad', 'checksum mismatch');
      out.set(name, data);
    }
    return out;
  }

  /* ---------- natural sort ---------- */
  function naturalCompare(a, b) {
    return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
  }

  const api = { downscale, estimatePaper, detectFrame, detectFrames, quadSize, rotateCorners, squareToQuad, warpQuad, zipParts, unzip, crc32, naturalCompare, orderCorners, polyArea };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.FrameCore = api;
})(typeof self !== 'undefined' ? self : this);
