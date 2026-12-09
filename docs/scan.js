// Reads a Call of Duty "Combat Record" screenshot in the browser: which tab is selected
// (Lifetime / Season NN), whether it's Ranked Play, and the wins, losses, eliminations,
// deaths and both ratios. Then it checks the ratios against the counts.
// Nothing leaves the player's device: OCR runs locally with Tesseract.js.

// Pinned so a changed copy on the CDN can't slip in. Update deliberately (and the CSP in index.html).
const TJS = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/';
const CORE = 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1';
const LANG = 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int';

// ---------- pixels ----------
// img: { width, height, data } RGBA, like ImageData.
const px = (img, x, y) => { const i = (y * img.width + x) * 4; return [img.data[i], img.data[i + 1], img.data[i + 2]]; };
const isWhite = ([r, g, b]) => Math.min(r, g, b) >= 150 && Math.max(r, g, b) - Math.min(r, g, b) <= 60;
const isInk = ([r, g, b]) => Math.max(r, g, b) >= 120;
const clampBox = (img, b) => ({ x0: Math.max(0, Math.floor(b.x0)), y0: Math.max(0, Math.floor(b.y0)), x1: Math.min(img.width, Math.ceil(b.x1)), y1: Math.min(img.height, Math.ceil(b.y1)) });

// Bilinear sample, so enlarged small screenshots stay smooth for OCR.
function smooth(img, fx, fy) {
  const x = Math.min(Math.max(fx, 0), img.width - 1), y = Math.min(Math.max(fy, 0), img.height - 1);
  const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(x0 + 1, img.width - 1), y1 = Math.min(y0 + 1, img.height - 1), dx = x - x0, dy = y - y0;
  const a = px(img, x0, y0), b = px(img, x1, y0), c = px(img, x0, y1), d = px(img, x1, y1);
  return a.map((v, i) => v * (1 - dx) * (1 - dy) + b[i] * dx * (1 - dy) + c[i] * (1 - dx) * dy + d[i] * dx * dy);
}
// Grey copy of a region, dark text on white, scaled up `k` times for OCR.
// mode 'max': any bright colour counts as text (cyan wins, red losses, white).  'white': only white text.
function prep(img, box, mode, k = 1) {
  const b = clampBox(img, box), w = b.x1 - b.x0, h = b.y1 - b.y0;
  const W = Math.max(1, w * k), H = Math.max(1, h * k), out = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = k === 1 ? px(img, b.x0 + x, b.y0 + y) : smooth(img, b.x0 + (x + 0.5) / k - 0.5, b.y0 + (y + 0.5) / k - 0.5);
    const v = mode === 'white' ? (isWhite(p) ? 0 : 255) : 255 - Math.max(...p);
    const i = (y * W + x) * 4; out[i] = out[i + 1] = out[i + 2] = v; out[i + 3] = 255;
  }
  return { width: W, height: H, data: out, box: b, k };
}
// Share of text pixels in a box that are white (selected tab) rather than coloured (other tabs).
function whiteShare(img, box) {
  const b = clampBox(img, box); let ink = 0, white = 0;
  for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) { const p = px(img, x, y); if (isInk(p)) { ink++; if (isWhite(p)) white++; } }
  return ink ? white / ink : 0;
}

// ---------- words ----------
const norm = t => String(t).toUpperCase().replace(/[‘’'"`]/g, '').trim();
function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
const like = (w, target, tol = target.length > 5 ? 2 : 1) => lev(norm(w.text).replace(/[^A-Z/]/g, ''), target) <= tol;
const H = w => w.y1 - w.y0, CX = w => (w.x0 + w.x1) / 2, CY = w => (w.y0 + w.y1) / 2;
const overlap = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0));
const digits = t => { const s = norm(t).replace(/[O]/g, '0').replace(/[IL|]/g, '1').replace(/,/g, ''); return /^\d+$/.test(s) ? Number(s) : null; };

// The number printed under a label (nearest, overlapping horizontally, within a few label heights).
function valueBelow(words, label) {
  const h = H(label);
  const c = words.filter(w => w !== label && digits(w.text) != null && w.y0 >= label.y1 - h * 0.2 && w.y0 <= label.y1 + h * 5 && overlap(w, { x0: label.x0 - h, x1: label.x1 + h }) > 0);
  c.sort((a, b) => (a.y0 - b.y0) || (Math.abs(CX(a) - CX(label)) - Math.abs(CX(b) - CX(label))));
  return c[0] ? digits(c[0].text) : null;
}

// ---------- the season tab ----------
function readTabs(img, words, photo) {
  const tabs = words.filter(w => like(w, 'SEASON') || like(w, 'LIFETIME'));
  if (!tabs.length) return { error: 'tabs' };
  // The tab row is the line with the most tab words.
  let row = [];
  for (const t of tabs) { const same = tabs.filter(u => Math.abs(CY(u) - CY(t)) < H(t) * 0.8); if (same.length > row.length) row = same; }
  // Typical tab height and line: the selected tab can read taller (its glow), so use the middle value, not the largest.
  const mid = a => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
  const h = mid(row.map(H)), cy = mid(row.map(CY)), y0 = cy - h * 0.9, y1 = cy + h * 0.9;
  // Each slot: the tab word plus its number just to the right.
  const slots = row.sort((a, b) => a.x0 - b.x0).map(t => {
    const life = like(t, 'LIFETIME');
    const numW = life ? null : words.find(w => w !== t && Math.abs(CY(w) - CY(t)) < h * 0.6 && w.x0 >= t.x1 - 2 && w.x0 - t.x1 < h * 1.5);
    const num = numW ? digits(numW.text.replace(/S/gi, '5')) : null;
    const box = { x0: t.x0, x1: numW ? numW.x1 : t.x1 + (t.x1 - t.x0) * 0.45, y0, y1 };
    return { life, num, box, white: whiteShare(img, box) > 0.5 };
  });
  // Selected tab = white text. OCR can miss it (a cursor over it, say), so also look for white text
  // in the row that no coloured tab covers.
  // The selected tab has a cyan underline. Find underline runs under the row; in photos the text colours wash out,
  // so this is the main signal there. (A tab under the cursor can be underlined too; then the whitest one wins.)
  const isCyan = ([r, g, b]) => g >= 140 && b >= 140 && r <= Math.min(g, b) - 50;
  const lines = [];
  {
    const ly0 = Math.max(0, Math.floor(cy + h * 0.6)), ly1 = Math.min(img.height, Math.ceil(cy + h * 2.4));
    const xs0 = Math.max(0, Math.floor(Math.min(...slots.map(s => s.box.x0)) - h * 12)), xs1 = Math.min(img.width, Math.ceil(Math.max(...slots.map(s => s.box.x1)) + h * 12));
    for (let y = ly0; y < ly1; y++) {
      let start = -1;
      for (let x = xs0; x <= xs1; x++) {
        const on = x < xs1 && isCyan(px(img, x, y));
        if (on && start < 0) start = x;
        if (!on && start >= 0) { if (x - start >= h * 2.5) lines.push({ x0: start, x1: x }); start = -1; }
      }
    }
  }
  // Candidates: underlined tabs the OCR read, plus underlines under text it didn't read (the selected tab glows,
  // so its text is often misread). More than one (the cursor underlines the tab it's over): the whitest wins.
  // Underlines more than ~2 tabs beyond the row aren't tabs.
  const xs = slots.map(s => s.box.x0).sort((a, b) => a - b), step = xs.length > 1 ? xs.slice(1).map((x, i) => x - xs[i]).sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)] : h * 10;
  const lmin = xs[0] - step * 2.5, lmax = Math.max(...slots.map(s => s.box.x1)) + step * 2.5;
  const cands = slots.filter(s => lines.some(l => overlap(l, s.box) >= (s.box.x1 - s.box.x0) * 0.5));
  const firstSeason = Math.min(...slots.filter(s => !s.life).map(s => s.box.x0));
  for (const l of lines) {
    const w = l.x1 - l.x0;
    if (l.x0 < lmin || l.x1 > lmax || slots.some(s => overlap(l, s.box) >= w * 0.3) || cands.some(c => overlap(l, c.box) > 0)) continue;
    // Lifetime is always the first tab: an underline left of every season tab is Lifetime's.
    const life = l.x1 <= firstSeason && !slots.some(s => s.life);
    cands.push({ life, num: null, box: { x0: l.x0, x1: l.x1, y0, y1 }, white: true, found: 'underline' });
  }
  let sel = cands.length ? cands.map(s => [s, whiteShare(img, s.box)]).sort((a, b) => b[1] - a[1])[0][0] : null;
  if (sel && !slots.includes(sel)) { slots.push(sel); slots.sort((a, b) => a.box.x0 - b.box.x0); }
  if (sel && photo) sel.white = true;
  if (!sel) sel = slots.find(s => s.white);
  // Glow or an underline under the selected tab can pull its white share under half; it still stands out from the rest.
  if (!sel) {
    const ranked = slots.map(s => [s, whiteShare(img, s.box)]).sort((a, b) => b[1] - a[1]);
    if (ranked[0] && ranked[0][1] >= 0.25 && ranked[0][1] >= 2 * (ranked[1]?.[1] || 0)) { sel = ranked[0][0]; sel.white = true; }
  }
  if (!sel) {
    const cols = [];
    for (let x = 0; x < img.width; x++) { let n = 0; for (let y = Math.max(0, Math.floor(y0)); y < Math.min(img.height, y1); y++) if (isWhite(px(img, x, y))) n++; cols.push(n >= 2); }
    const segs = []; let start = -1, gap = 0;
    for (let x = 0; x <= cols.length; x++) {
      if (x < cols.length && cols[x]) { if (start < 0) start = x; gap = 0; }
      else if (start >= 0 && (++gap > h || x === cols.length)) { segs.push({ x0: start, x1: x - gap + 1 }); start = -1; gap = 0; }
    }
    const left = Math.min(...slots.map(s => s.box.x0)) - h * 12, right = Math.max(...slots.map(s => s.box.x1)) + h * 12;
    const free = segs.filter(s => s.x1 - s.x0 >= h * 2 && s.x0 > left && s.x1 < right && !slots.some(t => overlap(t.box, s) > (s.x1 - s.x0) * 0.3));
    free.sort((a, b) => (b.x1 - b.x0) - (a.x1 - a.x0));
    if (free[0]) { sel = { life: false, num: null, box: { ...free[0], y0, y1 }, white: true, found: 'color' }; slots.push(sel); slots.sort((a, b) => a.box.x0 - b.box.x0); }
  }
  if (!sel) return { error: 'selected' };
  if (sel.life) return { lifetime: true };
  // Tabs run Lifetime, newest season … oldest, one apart, so every other tab predicts the selected number.
  const k = slots.indexOf(sel), votes = new Map();
  slots.forEach((s, i) => { if (s !== sel && !s.life && s.num != null) { const v = s.num + (i - k); votes.set(v, (votes.get(v) || 0) + 1); } });
  const best = [...votes].sort((a, b) => b[1] - a[1])[0];
  return { sel, inferred: best && best[1] >= 2 ? best[0] : null, read: sel.num, h };
}

// ---------- phone photos of a screen ----------
// Words that only appear on the Combat Record screen; where they are tells us where the screen is in a photo.
const ANCHORS = ['COMBAT', 'RECORD', 'SEASON', 'LIFETIME', 'RANKED', 'MULTIPLAYER', 'ZOMBIES', 'WINS', 'LOSSES', 'ELIMINATIONS', 'DEATHS', 'GAMES', 'PLAYED', 'LOADOUT', 'WEAPONS', 'RECENT', 'MATCHES', 'VICTORIES', 'STREAK', 'RATIO'];
function crop(img, box) {
  const b = clampBox(img, box), w = b.x1 - b.x0, h = b.y1 - b.y0, out = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) out.set(img.data.subarray(((b.y0 + y) * img.width + b.x0) * 4, ((b.y0 + y) * img.width + b.x1) * 4), y * w * 4);
  return { width: w, height: h, data: out };
}
// Stretch brightness so the darkest 1% is black and the brightest 0.5% is white (photos come out grey and dim),
// and remove a colour cast using the brightest pixels, which are white text on screen.
function levels(img) {
  const n = img.width * img.height, hist = new Uint32Array(256), step = Math.max(1, Math.floor(n / 200000));
  let cnt = 0;
  for (let i = 0; i < n; i += step) { const j = i * 4; hist[Math.max(img.data[j], img.data[j + 1], img.data[j + 2])]++; cnt++; }
  const at = q => { let a = 0; for (let v = 0; v < 256; v++) { a += hist[v]; if (a >= cnt * q) return v; } return 255; };
  const lo = at(0.01), hi = at(0.995);
  if (hi - lo < 40) return img;
  const sum = [0, 0, 0]; let m = 0;
  for (let i = 0; i < n; i += step) { const j = i * 4; if (Math.max(img.data[j], img.data[j + 1], img.data[j + 2]) >= hi) { sum[0] += img.data[j]; sum[1] += img.data[j + 1]; sum[2] += img.data[j + 2]; m++; } }
  const avg = m ? sum.map(v => v / m) : [hi, hi, hi], top = Math.max(...avg);
  const gain = avg.map(v => (v > 0 ? top / v : 1));
  const out = new Uint8ClampedArray(img.data.length);
  for (let j = 0; j < img.data.length; j += 4) {
    for (let c = 0; c < 3; c++) out[j + c] = (img.data[j + c] * gain[c] - lo) * 255 / (hi - lo);
    out[j + 3] = 255;
  }
  return { width: img.width, height: img.height, data: out };
}

// ---------- main ----------
// ocr(image, { psm, whitelist }) → [{ text, conf, x0, y0, x1, y1 }] in that image's pixels.
// A phone photo of the screen is read twice: once to find where the screen is, then again cropped to it.
export async function analyze(img, ocr, photo = false) {
  const res = { ok: false, problems: [], notes: [] };
  if (photo) img = levels(img);
  const scale = Math.min(photo ? 4 : 3, Math.max(1, Math.ceil((photo ? 3200 : 2400) / img.width)));
  const full = prep(img, { x0: 0, y0: 0, x1: img.width, y1: img.height }, 'max', scale);
  const words = (await ocr(full, { psm: 11 })).map(w => ({ ...w, x0: w.x0 / scale, x1: w.x1 / scale, y0: w.y0 / scale, y1: w.y1 / scale })).filter(w => norm(w.text));
  const find = t => words.filter(w => like(w, t));
  if (!photo) {
    // If the Combat Record words sit in only part of the picture (a photo of a monitor or TV), read that part again.
    const hits = words.filter(w => ANCHORS.some(a => like(w, a)));
    // Size of the screen from the spacing of its top menu (Multiplayer → Zombies) or of the season tabs.
    const mpW = find('MULTIPLAYER')[0], zmW = find('ZOMBIES')[0];
    const seasons = find('SEASON').sort((a, b) => a.x0 - b.x0), gaps = seasons.slice(1).map((w, i) => w.x0 - seasons[i].x0).filter(g => g > 0).sort((a, b) => a - b);
    const u = mpW && zmW && zmW.x0 > mpW.x0 ? zmW.x0 - mpW.x0 : gaps.length ? gaps[Math.floor(gaps.length / 2)] * 1.17 : 0;
    if (hits.length >= 3 && u > 0) {
      const left = Math.min(...hits.map(w => w.x0)), topY = Math.min(...hits.map(w => w.y0));
      const box = clampBox(img, { x0: left - u * 1.5, x1: left + u * 14, y0: topY - u, y1: topY + u * 7.5 });
      const part = ((box.x1 - box.x0) * (box.y1 - box.y0)) / (img.width * img.height);
      const fair = find('WINS').length && find('SEASON').length;
      if (part < 0.7 || !fair) {
        const again = await analyze(part < 0.7 ? crop(img, box) : img, ocr, true);
        if (again.ok || part < 0.7) { again.notes.unshift('Read as a photo of the screen.'); again.photo = part < 0.7; return again; }
      }
    }
  }

  if (!find('COMBAT').length && !find('RECORD').length) res.problems.push('This doesn’t look like the Combat Record screen.');
  // Ranked Play: the top menu tab is white when it's selected.
  // The top menu sits above the season tabs (in a photo it isn't necessarily near the top of the picture).
  const tabY = Math.min(...find('SEASON').map(w => w.y0), img.height * 0.15 + 1);
  const top = find('RANKED').filter(w => w.y1 <= tabY + 2 || w.y0 < img.height * 0.15);
  const mp = find('MULTIPLAYER').filter(w => w.y1 <= tabY + 2 || w.y0 < img.height * 0.15);
  if (top.length) res.ranked = whiteShare(img, top[0]) > 0.5;
  else res.ranked = !mp.some(w => whiteShare(img, w) > 0.5) && find('RANKED').length > 0;
  if (!res.ranked) res.problems.push('Ranked Play isn’t selected. Switch the top menu to Ranked Play.');

  const tab = readTabs(img, words, photo);
  if (tab.lifetime) res.lifetime = true;
  if (tab.lifetime) res.problems.push('Lifetime is selected. Pick the season tab instead.');
  else if (tab.error) res.problems.push('Couldn’t find the season tabs. Include the whole top of the screen.');
  else {
    if (tab.sel.white && tab.read == null && tab.inferred == null) {
      // Last try: read only the white text of the selected tab.
      const crop = prep(img, { x0: tab.sel.box.x0 - tab.h, x1: tab.sel.box.x1 + tab.h, y0: tab.sel.box.y0, y1: tab.sel.box.y1 }, 'white', 3);
      const t = (await ocr(crop, { psm: 7 })).map(w => norm(w.text)).join(' ');
      const m = t.match(/(\d{1,2})\s*$/); if (m) tab.read = Number(m[1]);
    }
    res.season = tab.inferred ?? tab.read;
    if (tab.inferred != null && tab.read != null && tab.read !== tab.inferred) res.notes.push(`Tab text read as ${tab.read}; tab order says ${tab.inferred}.`);
    if (res.season == null) res.problems.push('Couldn’t tell which season is selected. Take the screenshot again without the cursor over the tabs.');
  }

  const wins = find('WINS'), losses = find('LOSSES'), deaths = find('DEATHS');
  let dl = deaths.sort((a, b) => b.y0 - a.y0)[0];
  let wl = wins[0], ll = losses.sort((a, b) => b.y0 - a.y0)[0];
  const isElim = w => like(w, 'ELIMINATIONS') || like(w, 'KILLS');
  let elimL = dl ? words.filter(w => isElim(w) && Math.abs(CY(w) - CY(dl)) < H(dl) && w.x1 <= dl.x0).sort((a, b) => b.x1 - a.x1)[0]
    : (wl || ll) ? words.filter(w => isElim(w) && Math.abs(CY(w) - CY(wl || ll)) < H(wl || ll) && w.x0 > (wl || ll).x1).sort((a, b) => a.x0 - b.x0)[0] : null;
  // The four labels sit on one row at fixed spacing: Losses is as far right of Wins as Deaths is of Eliminations
  // (0.65 of the Wins → Eliminations gap). A label the OCR missed is placed from the others.
  {
    const d = wl && elimL ? elimL.x0 - wl.x0 : ll && dl ? dl.x0 - ll.x0 : wl && dl ? (dl.x0 - wl.x0) / 1.65 : null;
    const at = (from, dx, chars) => { const h = H(from), w = h * chars * 0.75; return { text: '', x0: from.x0 + dx, x1: from.x0 + dx + w, y0: from.y0, y1: from.y1, placed: true }; };
    if (d > 0) {
      if (!ll && wl) ll = at(wl, d * 0.65, 6);
      if (!wl && ll) wl = at(ll, -d * 0.65, 4);
      if (!dl && elimL) dl = at(elimL, d * 0.65, 6);
      if (!elimL && dl) elimL = at(dl, -d * 0.65, 12);
      if (!elimL && wl) elimL = at(wl, d, 12);
      if (!dl && wl) dl = at(wl, d * 1.65, 6);
      const made = [wl, ll, elimL, dl].filter(w => w?.placed).length;
      if (made) res.notes.push(`${made} stat label${made > 1 ? 's' : ''} placed from the screen layout.`);
    }
  }
  // Each count: the full-screen reading first, then closer readings of just the area under its label.
  // The ratio check below picks the reading that agrees with what the game shows.
  const reads = async (label, deep) => {
    if (!label) return [];
    const out = [], add = n => { if (n != null && !out.includes(n)) out.push(n); };
    add(valueBelow(words, label));
    if (!deep && out.length) return out;
    const h = H(label), box = { x0: label.x0 - h * 1.5, x1: label.x1 + h * 4, y0: label.y1 + h * 0.2, y1: label.y1 + h * 4.5 };
    for (const k of [2, 3, 1]) for (const mode of ['max', 'white']) {
      if (out.length >= 3) break;
      add(digits((await ocr(prep(img, box, mode, k), { psm: 7, whitelist: '0123456789' })).map(w => w.text).join('')));
    }
    return out;
  };
  let winsR = await reads(wl), lossR = await reads(ll), elimR = await reads(elimL), deathR = await reads(dl);
  [res.wins, res.losses, res.elims, res.deaths] = [winsR[0] ?? null, lossR[0] ?? null, elimR[0] ?? null, deathR[0] ?? null];
  for (const [k, n] of [['wins', 'wins'], ['losses', 'losses'], ['elims', 'eliminations'], ['deaths', 'deaths']]) if (res[k] == null) res.problems.push(`Couldn’t read your ${n}. Use a clear, full-screen screenshot.`);

  // Ratios sit inside the two circles above the counts; read only their white text. If the ratio label
  // wasn't read, the circle is found from the two count labels under it (it sits centred above them).
  // Returns every distinct reading (several crops, scales and modes), best first; the counts decide which one is right.
  const ratio = async (label, left, right, deep) => {
    if (!wl) return [];
    const boxes = [], seen = [];
    if (label) { const h = H(label), c = CX(label); boxes.push({ x0: c - h * 7, x1: c + h * 7, y0: label.y1 + h * 0.5, y1: wl.y0 - h * 0.5 }); }
    if (left && right && right.x1 > left.x0) { const w = right.x1 - left.x0, pad = w * 0.15; boxes.push({ x0: left.x0 + pad, x1: right.x1 - pad, y0: wl.y0 - w * 0.75, y1: wl.y0 - w * 0.25 }); }
    for (const box of boxes) for (const k of [2, 1, 3]) for (const psm of [6, 7]) {
      const t = (await ocr(prep(img, box, 'white', k), { psm, whitelist: '0123456789.' })).map(w => w.text).join(' ');
      const m = t.match(/\d{1,2}\.\d{2}/); if (m && !seen.includes(Number(m[0]))) seen.push(Number(m[0]));
      if (!deep && seen.length) return seen;
    }
    return seen;
  };
  const above = w => wl && w.y1 < wl.y0 && wl.y0 - w.y1 < H(wl) * 25;
  const wlLabel = words.filter(w => like(w, 'W/L', 0) && above(w) && CX(w) > wl.x0 - H(wl) * 4 && CX(w) < (ll ? ll.x1 : wl.x1 + H(wl) * 20)).sort((a, b) => b.y0 - a.y0)[0];
  const kdLabel = elimL && words.filter(w => (like(w, 'ELIM/D', 1) || like(w, 'K/D', 0)) && above(w) && CX(w) > elimL.x0 - H(wl) * 4 && CX(w) < (dl ? dl.x1 : elimL.x1) + H(wl) * 4).sort((a, b) => b.y0 - a.y0)[0];
  let wlReads = await ratio(wlLabel, wl, ll), kdReads = await ratio(kdLabel, elimL, dl);

  // The game shows ratios to 2 places (rounded or cut); both counts must agree with what's shown.
  const agrees = (a, b, shown) => { const r = a / b; return [Math.round(r * 100) / 100, Math.floor(r * 100) / 100].some(v => Math.abs(v - shown) < 0.005); };
  // The game font's thin "1" is often dropped by OCR (112 read as 12). When the counts don't match the ratio,
  // try putting back one missing 1 in either count; use the fix only if exactly one version matches.
  const ones = n => { const t = String(n), out = new Set([n]); for (let i = 0; i <= t.length; i++) out.add(Number(t.slice(0, i) + '1' + t.slice(i))); return [...out]; };
  const repair = (a, b, shown) => {
    if (a == null || b == null || shown == null) return null;
    if (b > 0 && agrees(a, b, shown)) return [a, b];
    const hits = [];
    for (const x of ones(a)) for (const y of ones(b)) if (y > 0 && agrees(x, y, shown) && !hits.some(h => h[0] === x && h[1] === y)) hits.push([x, y]);
    return hits.length === 1 ? hits[0] : null;
  };
  // Use the first ratio reading that the counts (as read, or with one dropped 1 put back) agree with.
  const settle = (as, bs, ratios, what) => {
    for (const shown of ratios) for (const a of as) for (const b of bs) { const fix = repair(a, b, shown); if (fix) {
      if (fix[0] !== as[0] || fix[1] !== bs[0]) res.notes.push(`Read ${as[0]} and ${bs[0]}; corrected to ${fix[0]} and ${fix[1]} to match the ${what} shown.`);
      return { shown, fix };
    } }
    return { shown: ratios[0] ?? null, fix: null };
  };
  // Quick pass first; only if the counts and ratio don't agree, read everything again more carefully.
  let w1 = settle(winsR, lossR, wlReads, 'W/L');
  if (!w1.fix && wl) { winsR = await reads(wl, true); lossR = await reads(ll, true); wlReads = await ratio(wlLabel, wl, ll, true); w1 = settle(winsR, lossR, wlReads, 'W/L'); }
  res.wl = w1.shown; [res.wins, res.losses] = w1.fix || [winsR[0] ?? null, lossR[0] ?? null];
  let k1 = settle(elimR, deathR, kdReads, 'K/D');
  if (!k1.fix && elimL) { elimR = await reads(elimL, true); deathR = await reads(dl, true); kdReads = await ratio(kdLabel, elimL, dl, true); k1 = settle(elimR, deathR, kdReads, 'K/D'); }
  res.kd = k1.shown; [res.elims, res.deaths] = k1.fix || [elimR[0] ?? null, deathR[0] ?? null];
  // Every count must be double-checked against the ratio printed on screen; a number that can't be checked isn't trusted.
  if (res.wins != null && res.losses != null) {
    if (res.wl == null) res.problems.push('Couldn’t read the W/L ratio to double-check your wins and losses. Use a clear, full-screen screenshot.');
    else if (!(res.wlOk = res.losses > 0 && agrees(res.wins, res.losses, res.wl))) res.problems.push(`Wins ${res.wins} ÷ losses ${res.losses} doesn’t match the W/L ${res.wl.toFixed(2)} shown.`);
  }
  if (res.elims != null && res.deaths != null) {
    if (res.kd == null) res.problems.push('Couldn’t read the K/D ratio to double-check your eliminations and deaths. Use a clear, full-screen screenshot.');
    else if (!(res.kdOk = res.deaths > 0 && agrees(res.elims, res.deaths, res.kd))) res.problems.push(`Eliminations ${res.elims} ÷ deaths ${res.deaths} doesn’t match the K/D ${res.kd.toFixed(2)} shown.`);
  }
  const games = find('GAMES').map(g => valueBelow(words, g)).find(v => v != null);
  if (games != null && res.wins != null && res.losses != null && res.wins + res.losses > games) res.problems.push(`Wins + losses (${res.wins + res.losses}) is more than games played (${games}).`);
  res.games = games ?? null;
  res.ok = !res.problems.length;
  if (photo) res.photo = true;
  if (!res.ok && !photo && img.width < 1500) res.problems.push('The screenshot is small. Upload the original full-size screenshot, not a resized copy.');
  return res;
}

// ---------- browser ----------
let workerP = null;
async function worker() {
  if (!workerP) workerP = (async () => {
    const T = await import(TJS + 'tesseract.esm.min.js');
    return (T.default || T).createWorker('eng', 1, { workerPath: TJS + 'worker.min.js', corePath: CORE, langPath: LANG });
  })().catch(e => { workerP = null; throw e; });
  return workerP;
}
async function browserOcr(img, { psm, whitelist }) {
  const w = await worker();
  await w.setParameters({ tessedit_pageseg_mode: String(psm), tessedit_char_whitelist: whitelist || '' });
  const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
  c.getContext('2d').putImageData(new ImageData(img.data, img.width, img.height), 0, 0);
  const { data } = await w.recognize(c);
  return (data.words || []).map(x => ({ text: x.text, conf: x.confidence, ...x.bbox }));
}
// file: an image File. Returns the analyze() result.
export async function scanFile(file) {
  const bmp = await createImageBitmap(file);
  const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height;
  const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(bmp, 0, 0);
  return analyze(ctx.getImageData(0, 0, c.width, c.height), browserOcr);
}

// file: a video File. Steps through it and returns the first frame that reads cleanly with
// season `want` selected (that frame's analyze() result), or the best failed attempt.
// onProgress(i, n) is called before each frame.
export async function scanVideo(file, want, onProgress) {
  const url = URL.createObjectURL(file), v = document.createElement('video');
  v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = url;
  try {
    await new Promise((ok, bad) => { v.onloadedmetadata = ok; v.onerror = () => bad(new Error('This video format can’t be read here.')); });
    // iPhones only load video data once playback starts; a muted inline play is allowed.
    await v.play().then(() => v.pause()).catch(() => {});
    const dur = Number.isFinite(v.duration) ? v.duration : 0;
    const n = Math.max(1, Math.min(40, Math.floor(dur / 1.5)));
    const c = document.createElement('canvas'); c.width = v.videoWidth; c.height = v.videoHeight;
    const ctx = c.getContext('2d', { willReadFrequently: true });
    let last = null, lastFrame = null, filmed = false;
    for (let i = 0; i < n; i++) {
      onProgress?.(i + 1, n);
      const t = n === 1 ? 0 : (dur - 0.1) * i / (n - 1);
      await new Promise(ok => { v.onseeked = ok; v.currentTime = t; });
      ctx.drawImage(v, 0, 0);
      const img = ctx.getImageData(0, 0, c.width, c.height);
      // Skip frames that haven't changed (a held screen), so long clips stay quick.
      if (lastFrame && sameFrame(lastFrame, img)) continue;
      lastFrame = img;
      const r = await analyze(img, browserOcr);
      if (r.ok && r.season === want) return r;
      if (r.photo) filmed = true;
      if (r.season != null) last = r.season === want ? r : (last || r);
    }
    const r = last || { ok: false, problems: [] };
    if (r.season != null && r.season !== want) r.problems = [`The video shows Season ${String(r.season).padStart(2, '0')}, not Season ${String(want).padStart(2, '0')}.`, ...(r.problems || [])];
    return { ...r, ok: false, photo: filmed || !!r.photo };
  } finally { URL.revokeObjectURL(url); }
}
function sameFrame(a, b) {
  let diff = 0, n = 0;
  for (let i = 0; i < a.data.length; i += 4 * 97) { n++; if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 30) diff++; }
  return diff / n < 0.01;
}

// file: an image File. All words on it, for reading other screens (match scoreboards).
// Small screenshots are enlarged first so thin scoreboard text reads.
export async function readWords(file) {
  const bmp = await createImageBitmap(file);
  const k = bmp.width < 1600 ? 2 : 1;
  const c = document.createElement('canvas'); c.width = bmp.width * k; c.height = bmp.height * k;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingQuality = 'high'; ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height);
  // Light text on a dark scoreboard: invert to dark-on-light for OCR.
  for (let i = 0; i < img.data.length; i += 4) { const v = 255 - Math.max(img.data[i], img.data[i + 1], img.data[i + 2]); img.data[i] = img.data[i + 1] = img.data[i + 2] = v; }
  const words = await browserOcr(img, { psm: 11 });
  return words.map(w => ({ ...w, x0: w.x0 / k, x1: w.x1 / k, y0: w.y0 / k, y1: w.y1 / k }));
}
