// League Hub: standings, leaderboards and scoreboard reading. Pure functions, no page code,
// so the public stats pages and the staff pages work out the numbers the same way.

export const MODES = ['Hardpoint', 'Search & Destroy', 'Overload', 'Control'];
export const MODE_SHORT = { 'Hardpoint': 'HP', 'Search & Destroy': 'SnD', 'Overload': 'OVL', 'Control': 'CTL' };
export const short = m => MODE_SHORT[m] || m;
export const kd = (k, d) => d ? k / d : k;
export const fix2 = n => n == null || !Number.isFinite(n) ? '—' : n.toFixed(2);
export const pct = (w, n) => n ? Math.round(100 * w / n) + '%' : '—';
export const sign = n => (n > 0 ? '+' : '') + n;

// Hub names: the in-game name, without #digits or a [clan] tag. Same rule as the database.
export const hubName = t => String(t ?? '').split('#')[0].replace(/^\s*[[(][^\])]{0,8}[\])]\s*/, '').trim();
export const hubNorm = t => hubName(t).toLowerCase().replace(/[^a-z0-9]/g, '');

// ---------- standings ----------
// Series wins first, then map differential, then maps won, then head-to-head, then name.
// Forfeits count as a series win/loss with no maps.
export function standings(teams, matches, { division, kind = 'regular' } = {}) {
  const rows = new Map(teams.filter(t => !division || t.division === division).map(t => [t.id, {
    team: t, p: 0, w: 0, l: 0, mw: 0, ml: 0, ff: 0, streak: '', form: [], h2h: new Map() }]));
  const done = matches.filter(m => m.final && (!kind || m.kind === kind) && rows.has(m.home_id) && rows.has(m.away_id))
    .sort((a, b) => String(a.scheduled_at || a.confirmed_at || '').localeCompare(String(b.scheduled_at || b.confirmed_at || '')));
  for (const m of done) {
    for (const [me, opp, mine, theirs] of [[m.home_id, m.away_id, m.home_maps, m.away_maps], [m.away_id, m.home_id, m.away_maps, m.home_maps]]) {
      const r = rows.get(me), won = m.winner_id === me;
      r.p++; won ? r.w++ : r.l++;
      if (m.status === 'forfeit') r.ff++;
      r.mw += mine || 0; r.ml += theirs || 0;
      r.form.push(won ? 'W' : 'L');
      r.h2h.set(opp, (r.h2h.get(opp) || 0) + (won ? 1 : -1));
    }
  }
  const list = [...rows.values()];
  for (const r of list) {
    r.md = r.mw - r.ml;
    r.form = r.form.slice(-5);
    let n = 0; const last = r.form.at(-1);
    for (let i = r.form.length - 1; i >= 0 && r.form[i] === last; i--) n++;
    r.streak = last ? last + n : '';
  }
  list.sort((a, b) => b.w - a.w || a.l - b.l || b.md - a.md || b.mw - a.mw || (b.h2h.get(a.team.id) || 0) - (a.h2h.get(b.team.id) || 0) || a.team.name.localeCompare(b.team.name));
  list.forEach((r, i) => { r.rank = i + 1; });
  return list;
}

// ---------- stat lines ----------
// Every confirmed map line in a season, with the match and team attached.
export function statLines(season, { mode, division } = {}) {
  const teams = new Map(season.teams.map(t => [t.id, t]));
  const out = [];
  for (const m of season.matches) {
    if (m.status !== 'confirmed' || (division && m.division !== division)) continue;
    for (const mp of m.maps || []) {
      if (mode && mp.mode !== mode) continue;
      const homeWon = mp.home_score > mp.away_score;
      for (const s of mp.stats || []) out.push({ ...s, match: m, map: mp, team: teams.get(s.team_id), won: (s.team_id === m.home_id) === homeWon });
    }
  }
  return out;
}

// Totals per player (linked players by id; unlinked lines by team + name).
export function aggregate(lines) {
  const by = new Map();
  for (const x of lines) {
    const key = x.player_id || `${x.team_id}:${hubNorm(x.gamertag)}`;
    let r = by.get(key);
    if (!r) by.set(key, r = { key, player_id: x.player_id || null, name: hubName(x.gamertag), team: x.team, maps: 0, wins: 0,
      kills: 0, deaths: 0, assists: 0, damage: 0, dmgMaps: 0, score: 0, scoreMaps: 0, best: 0, series: new Set(), modes: {} });
    r.maps++; if (x.won) r.wins++;
    r.kills += x.kills; r.deaths += x.deaths; r.assists += x.assists || 0;
    if (x.damage != null) { r.damage += x.damage; r.dmgMaps++; }
    if (x.score != null) { r.score += x.score; r.scoreMaps++; }
    r.best = Math.max(r.best, x.kills);
    if (x.match) r.series.add(x.match.id);
    const md = r.modes[x.map?.mode || x.mode] ||= { maps: 0, kills: 0, deaths: 0 };
    md.maps++; md.kills += x.kills; md.deaths += x.deaths;
    if (x.team && !r.team) r.team = x.team;
  }
  return [...by.values()].map(r => ({ ...r, series: r.series.size, kd: kd(r.kills, r.deaths), kpm: r.maps ? r.kills / r.maps : 0,
    dpm: r.dmgMaps ? r.damage / r.dmgMaps : null, spm: r.scoreMaps ? r.score / r.scoreMaps : null, plusMinus: r.kills - r.deaths }));
}

export const LEADER_STATS = [
  { key: 'kd', label: 'K/D', fmt: fix2 },
  { key: 'kpm', label: 'Kills / map', fmt: n => n.toFixed(1) },
  { key: 'plusMinus', label: '+/-', fmt: sign },
  { key: 'kills', label: 'Kills', fmt: String },
  { key: 'dpm', label: 'Damage / map', fmt: n => n == null ? '—' : Math.round(n).toLocaleString() },
  { key: 'maps', label: 'Maps', fmt: String },
  { key: 'best', label: 'Best map', fmt: n => n + ' kills' },
];
export function leaders(lines, { stat = 'kd', minMaps = 0 } = {}) {
  return aggregate(lines).filter(r => r.maps >= minMaps && r[stat] != null)
    .sort((a, b) => b[stat] - a[stat] || b.maps - a.maps || a.name.localeCompare(b.name));
}

// Team totals for a season (K/D, maps by mode).
export function teamSummary(season, teamId) {
  const lines = statLines(season).filter(x => x.team_id === teamId);
  const k = lines.reduce((s, x) => s + x.kills, 0), d = lines.reduce((s, x) => s + x.deaths, 0);
  const modes = {};
  for (const m of season.matches) if (m.status === 'confirmed' && (m.home_id === teamId || m.away_id === teamId))
    for (const mp of m.maps || []) {
      const r = modes[mp.mode] ||= { w: 0, l: 0 };
      const homeWon = mp.home_score > mp.away_score;
      ((m.home_id === teamId) === homeWon) ? r.w++ : r.l++;
    }
  return { kills: k, deaths: d, kd: kd(k, d), modes };
}

// ---------- scoreboard reading ----------
// words: OCR words [{ text, x0, y0, x1, y1, conf }]. roster: [{ side, player_id, name }].
// Finds each rostered player's row, then reads the numbers in that row under the column
// headings it can find (Score, Kills/E, Deaths/D, Assists/A, Damage). Returns lines for
// every player found and a list of notes. Everything it fills in must still be checked.
const HEADS = {
  score: ['SCORE', 'PTS', 'POINTS'],
  kills: ['KILLS', 'K', 'E', 'ELIMS', 'ELIMINATIONS', 'ELIM'],
  deaths: ['DEATHS', 'D'],
  assists: ['ASSISTS', 'A', 'AST'],
  damage: ['DAMAGE', 'DMG'],
};
const up = t => String(t).toUpperCase().replace(/[^A-Z0-9]/g, '');
const num = t => { const s = String(t).replace(/[,.]/g, '').replace(/[Oo]/g, '0').replace(/[Il|]/g, '1'); return /^\d{1,6}$/.test(s) ? Number(s) : null; };
const cy = w => (w.y0 + w.y1) / 2, cx = w => (w.x0 + w.x1) / 2, ht = w => w.y1 - w.y0;
function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
// Group words into text lines by vertical position.
function lines(words) {
  const ws = words.filter(w => String(w.text).trim()).sort((a, b) => cy(a) - cy(b));
  const out = [];
  for (const w of ws) {
    const l = out.find(l => Math.abs(cy(w) - l.y) < Math.max(ht(w), l.h) * 0.6);
    if (l) { l.words.push(w); l.y = (l.y * (l.words.length - 1) + cy(w)) / l.words.length; l.h = Math.max(l.h, ht(w)); }
    else out.push({ y: cy(w), h: ht(w), words: [w] });
  }
  for (const l of out) l.words.sort((a, b) => a.x0 - b.x0);
  return out;
}
export function parseScoreboard(words, roster) {
  const ls = lines(words), notes = [];
  // Column headings: the line with the most heading words.
  let cols = [];
  for (const l of ls) {
    const found = [];
    for (const w of l.words) {
      const t = up(w.text);
      for (const [key, names] of Object.entries(HEADS)) if (names.includes(t) && !found.some(f => f.key === key)) found.push({ key, x: cx(w), y: l.y });
    }
    if (found.length > cols.length && found.some(f => f.key === 'kills') && found.some(f => f.key === 'deaths')) cols = found;
  }
  if (!cols.length) notes.push('Couldn’t find the column headings, so numbers were read in order (score, kills, deaths). Check every number.');
  const out = [], used = new Set();
  for (const p of roster) {
    const want = hubNorm(p.name);
    if (want.length < 2) continue;
    let best = null;
    for (const l of ls) {
      if (cols.length && l.y <= cols[0].y) continue;
      // Join neighbouring words, since names with spaces or clan tags OCR as several words.
      for (let i = 0; i < l.words.length; i++) for (let j = i; j < Math.min(l.words.length, i + 4); j++) {
        const got = hubNorm(l.words.slice(i, j + 1).map(w => w.text).join(' '));
        if (!got) continue;
        const dist = got.includes(want) ? 0 : lev(got, want);
        const tol = want.length <= 4 ? 0 : want.length <= 8 ? 1 : 2;
        if (dist <= tol && (!best || dist < best.dist)) best = { dist, line: l, end: l.words[j] };
      }
    }
    if (!best || used.has(best.line)) continue;
    used.add(best.line);
    const nums = best.line.words.filter(w => w.x0 > best.end.x1 && num(w.text) != null).map(w => ({ v: num(w.text), x: cx(w) }));
    const line = { side: p.side, player_id: p.player_id, gamertag: p.name, kills: null, deaths: null, assists: null, damage: null, score: null, read: true };
    if (cols.length) {
      // Each number goes to its nearest heading, if it's closer to that heading than halfway to the next one.
      const xs = cols.map(c => c.x).sort((a, b) => a - b);
      const gap = xs.length > 1 ? Math.min(...xs.slice(1).map((x, i) => x - xs[i])) / 2 : 120;
      for (const n of nums) {
        const c = cols.reduce((b, c) => !b || Math.abs(n.x - c.x) < Math.abs(n.x - b.x) ? c : b, null);
        if (Math.abs(n.x - c.x) <= gap && line[c.key] == null) line[c.key] = n.v;
      }
    } else if (nums.length >= 3) { [line.score, line.kills, line.deaths] = nums.map(n => n.v); }
    else if (nums.length === 2) { [line.kills, line.deaths] = nums.map(n => n.v); }
    if (line.kills == null || line.deaths == null) notes.push(`Found ${p.name} but couldn’t read their kills and deaths.`);
    out.push(line);
  }
  const missing = roster.filter(p => !out.some(o => o.player_id === p.player_id));
  if (missing.length) notes.push(`Not found on the screenshot: ${missing.map(p => p.name).join(', ')}. Add their line by hand if they played.`);
  return { lines: out, notes };
}
