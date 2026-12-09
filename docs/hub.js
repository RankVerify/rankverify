// RankVerify Stats: the public league hub. Standings, schedule, results, leaderboards,
// team and player pages for every league with a season. Read-only; no sign-in needed.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/+esm';
import { divName } from './rankverify.js';
import { standings, statLines, aggregate, leaders, teamSummary, LEADER_STATS, MODES, short, kd, fix2, pct, sign, hubName } from './hub-lib.js';

const cfg = window.RV_CONFIG || {};
const sb = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, { auth: { persistSession: false, autoRefreshToken: false } });
const main = document.getElementById('hub'), nav = document.getElementById('nav'), pickers = document.getElementById('pickers');
const S = { index: [], seasons: new Map(), players: new Map() };
const put = (...kids) => main.replaceChildren(...kids.flat(Infinity).filter(k => k != null && k !== false));

// ---------- helpers ----------
function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else if (k === 'style') e.style.cssText = v; // CSSOM, allowed by the page's style policy
    else if (k === 'selected' || k === 'checked') e[k] = !!v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}
const when = ts => ts ? new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ts)) : 'Time TBA';
const day = ts => ts ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' }).format(new Date(ts)) : '';
const hue = s => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const crest = (t, big) => el('span', { class: 'crest' + (big ? ' big' : ''), style: `--h:${hue(t?.name || '')}` }, (t?.tag || t?.name || '?').slice(0, big ? 4 : 3).toUpperCase());
const box = (title, ...kids) => el('section', { class: 'panel' }, title ? el('div', { class: 'panel-head' }, title) : null, ...kids);
const empty = t => el('p', { class: 'muted empty' }, t);

// ---------- routing: #/<league>/<page>/<id>?s=<season> ----------
function parse() {
  const [path, q] = location.hash.replace(/^#\/?/, '').split('?');
  const [lg, page = 'overview', id] = path.split('/').filter(Boolean);
  return { lg, page, id, season: new URLSearchParams(q || '').get('s') };
}
const R = { lg: null, season: null };
const settings = () => R.lgInfo?.settings || {};
const dn = g => divName(settings(), g);

async function seasonData(id) {
  if (!S.seasons.has(id)) {
    const { data, error } = await sb.rpc('hub_season', { p_season: id });
    if (error) throw error;
    S.seasons.set(id, data);
  }
  return S.seasons.get(id);
}

async function route() {
  const p = parse();
  if (!S.index.length) {
    const { data, error } = await sb.rpc('hub_index');
    if (error) { put(empty('Stats couldn’t load. Try again in a moment.')); return; }
    S.index = data || [];
  }
  if (!S.index.length) {
    nav.replaceChildren(); pickers.replaceChildren();
    put(box(null, el('h1', {}, 'No seasons yet'), el('p', { class: 'muted' }, 'When a league sets up its first season, its standings, results and leaderboards will show here.')));
    return;
  }
  const remembered = (() => { try { return localStorage.getItem('rv-hub-league'); } catch { return null; } })();
  R.lgInfo = S.index.find(l => l.id === p.lg) || S.index.find(l => l.id === remembered) || S.index[0];
  if (R.lgInfo.id !== p.lg) { location.replace(`#/${R.lgInfo.id}/overview`); return; }
  try { localStorage.setItem('rv-hub-league', R.lgInfo.id); } catch { /* private mode */ }
  R.lg = R.lgInfo.id;
  const cur = R.lgInfo.seasons.find(s => s.current) || R.lgInfo.seasons[0];
  R.season = R.lgInfo.seasons.some(s => s.id === p.season) ? p.season : cur.id;
  drawChrome(p.page);
  put(el('p', { class: 'muted' }, 'Loading…'));
  window.scrollTo(0, 0);
  try {
    const sd = await seasonData(R.season);
    const view = { overview, standings: viewStandings, schedule, results, leaders: viewLeaders, teams, team, player, match }[p.page] || overview;
    await view(sd, p.id);
    document.title = `${R.lgInfo.name} · ${main.querySelector('h1')?.textContent || 'Stats'} · RankVerify Stats`;
  } catch (e) { put(empty(e.message || 'Something went wrong.')); }
}

function drawChrome(on) {
  const lgSel = el('select', { 'aria-label': 'League', onchange: e => { location.hash = `#/${e.target.value}/overview`; } },
    S.index.map(l => el('option', { value: l.id, selected: l.id === R.lg }, l.name)));
  const sSel = el('select', { 'aria-label': 'Season', onchange: e => { location.hash = `#/${R.lg}/${parse().page}?s=${e.target.value}`; } },
    R.lgInfo.seasons.map(s => el('option', { value: s.id, selected: s.id === R.season }, `${s.name} · ${s.title}`)));
  pickers.replaceChildren(S.index.length > 1 ? lgSel : el('strong', { class: 'lg-name' }, R.lgInfo.name), sSel);
  const tabs = [['overview', 'Overview'], ['standings', 'Standings'], ['schedule', 'Schedule'], ['results', 'Results'], ['leaders', 'Leaders'], ['teams', 'Teams']];
  const active = { team: 'teams', player: 'leaders', match: 'results' }[on] || on;
  nav.replaceChildren(...tabs.map(([k, t]) => el('a', { href: `#/${R.lg}/${k}${seasonQ()}`, class: k === active ? 'on' : '' }, t)));
}
const seasonQ = () => R.season !== (R.lgInfo.seasons.find(s => s.current) || R.lgInfo.seasons[0]).id ? `?s=${R.season}` : '';
const link = (page, id) => `#/${R.lg}/${page}${id ? '/' + id : ''}${seasonQ()}`;
const teamOf = (sd, id) => sd.teams.find(t => t.id === id);
const divisions = sd => ['A', 'B', 'C'].filter(g => sd.teams.some(t => t.division === g));
const teamLink = (sd, id, cls) => { const t = teamOf(sd, id); return el('a', { class: 'tl ' + (cls || ''), href: link('team', id) }, crest(t), el('span', {}, t?.name || 'TBD')); };

function divTabs(sd, cur, onPick, all = false) {
  const ds = divisions(sd);
  if (ds.length < 2 && !all) return null;
  return el('div', { class: 'chips' }, (all ? [['', 'All']] : []).concat(ds.map(g => [g, dn(g)])).map(([g, t]) =>
    el('button', { class: 'chip' + (g === cur ? ' on' : ''), onclick: () => onPick(g) }, t)));
}

// Match card: two teams, series score, status.
function matchRow(sd, m) {
  const h = teamOf(sd, m.home_id), a = teamOf(sd, m.away_id), fin = m.final;
  const side = (t, maps, id) => el('div', { class: 'mr-team' + (fin && m.winner_id === id ? ' won' : fin ? ' lost' : '') }, crest(t), el('span', { class: 'mr-name' }, t?.name || 'TBD'),
    el('span', { class: 'mr-score' }, fin ? (m.status === 'forfeit' ? (m.winner_id === id ? 'W' : 'FF') : maps) : ''));
  const meta = [m.kind === 'playoff' ? 'Playoffs' : m.week != null ? 'Week ' + m.week : '', dn(m.division), `Bo${m.best_of}`].filter(Boolean).join(' · ');
  const status = fin ? (m.status === 'forfeit' ? 'Forfeit' : 'Final') : m.status === 'reported' ? 'Awaiting confirmation' : when(m.scheduled_at);
  return el(fin && m.status === 'confirmed' ? 'a' : 'div', { class: 'match-row', href: fin && m.status === 'confirmed' ? link('match', m.id) : null },
    el('div', { class: 'mr-meta' }, el('span', {}, meta), el('span', { class: fin ? '' : 'acc' }, status)),
    side(h, m.home_maps, m.home_id), side(a, m.away_maps, m.away_id));
}

function standingsTable(sd, g, compact) {
  const rows = standings(sd.teams, sd.matches, { division: g });
  if (!rows.length) return empty('No teams yet.');
  const head = compact ? ['#', 'Team', 'W–L', 'Maps'] : ['#', 'Team', 'P', 'W', 'L', 'Maps', '+/-', 'Streak', 'Form'];
  return el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl' + (compact ? ' compact' : '') },
    el('thead', {}, el('tr', {}, head.map((h, i) => el('th', { class: i === 1 ? 'l sticky' : '' }, h)))),
    el('tbody', {}, rows.map(r => el('tr', {},
      el('td', { class: 'rank' }, r.rank),
      el('td', { class: 'l sticky' }, teamLink(sd, r.team.id)),
      compact ? [el('td', {}, `${r.w}–${r.l}`), el('td', {}, `${r.mw}–${r.ml}`)]
        : [el('td', {}, r.p), el('td', { class: 'b' }, r.w), el('td', {}, r.l), el('td', {}, `${r.mw}–${r.ml}`),
          el('td', { class: r.md > 0 ? 'good' : r.md < 0 ? 'bad' : '' }, sign(r.md)), el('td', {}, r.streak || '—'),
          el('td', {}, el('span', { class: 'form' }, r.form.map(f => el('i', { class: f === 'W' ? 'w' : 'l' }, f)))) ])))));
}

// ---------- pages ----------
async function overview(sd) {
  const up = sd.matches.filter(m => !m.final).slice(0, 6);
  const done = sd.matches.filter(m => m.final).slice(-6).reverse();
  const lines = statLines(sd);
  const minMaps = Math.min(3, Math.max(1, ...aggregate(lines).map(r => r.maps)));
  const top = leaders(lines, { stat: 'kd', minMaps }).slice(0, 5);
  const ds = divisions(sd);
  put(
    el('div', { class: 'hero-strip' },
      el('div', {}, el('div', { class: 'kicker' }, R.lgInfo.seasons.find(s => s.id === R.season)?.title || ''), el('h1', {}, `${R.lgInfo.name} · ${sd.season.name}`),
        el('p', { class: 'muted' }, `${sd.teams.length} teams · ${sd.matches.filter(m => m.final).length} of ${sd.matches.length} matches played`)),
      el('a', { class: 'btn ghost', href: '../app/' }, 'Players: get rank-verified')),
    el('div', { class: 'cols' },
      el('div', { class: 'stack' },
        box(el('span', {}, 'Upcoming', el('a', { href: link('schedule') }, 'Full schedule')), up.length ? el('div', { class: 'match-list' }, up.map(m => matchRow(sd, m))) : empty('No upcoming matches.')),
        box(el('span', {}, 'Latest results', el('a', { href: link('results') }, 'All results')), done.length ? el('div', { class: 'match-list' }, done.map(m => matchRow(sd, m))) : empty('No results yet.'))),
      el('div', { class: 'stack' },
        ds.map(g => box(el('span', {}, `${dn(g)} standings`, el('a', { href: link('standings') + (g ? '' : '') }, 'Table')), standingsTable(sd, g, true))),
        box(el('span', {}, 'Top K/D', el('a', { href: link('leaders') }, 'Leaders')), top.length ? el('ol', { class: 'mini-lead' }, top.map(r =>
          el('li', {}, el('a', { href: r.player_id ? link('player', r.player_id) : null }, r.name), el('span', { class: 'muted small' }, r.team?.tag || r.team?.name || ''), el('b', {}, fix2(r.kd))))) : empty('Stats appear once results are confirmed.')))));
}

let curDiv = null;
async function viewStandings(sd) {
  const ds = divisions(sd);
  if (!ds.includes(curDiv)) curDiv = ds[0];
  const draw = () => put(el('h1', {}, 'Standings'),
    divTabs(sd, curDiv, g => { curDiv = g; draw(); }),
    ds.length ? box(null, standingsTable(sd, curDiv)) : empty('No teams yet.'),
    el('p', { class: 'muted small' }, 'Ranked by series wins, then map differential, maps won and head-to-head. Forfeits count as a series win or loss with no maps.'));
  draw();
}

function byWeek(sd, list, label) {
  if (!list.length) return [empty(label)];
  const groups = new Map();
  for (const m of list) { const k = m.kind === 'playoff' ? 'Playoffs' : m.week != null ? 'Week ' + m.week : day(m.scheduled_at) || 'Unscheduled'; (groups.get(k) || groups.set(k, []).get(k)).push(m); }
  return [...groups].map(([k, ms]) => box(k, el('div', { class: 'match-list' }, ms.map(m => matchRow(sd, m)))));
}
let schedDiv = '';
async function schedule(sd) {
  const draw = () => put(el('h1', {}, 'Schedule'), divTabs(sd, schedDiv, g => { schedDiv = g; draw(); }, true),
    ...byWeek(sd, sd.matches.filter(m => !m.final && (!schedDiv || m.division === schedDiv)), 'Nothing scheduled.'));
  draw();
}
async function results(sd) {
  const draw = () => put(el('h1', {}, 'Results'), divTabs(sd, schedDiv, g => { schedDiv = g; draw(); }, true),
    ...byWeek(sd, sd.matches.filter(m => m.final && (!schedDiv || m.division === schedDiv)).reverse(), 'No results yet.'));
  draw();
}

const LB = { stat: 'kd', mode: '', div: '', min: null };
async function viewLeaders(sd) {
  const draw = () => {
    const lines = statLines(sd, { mode: LB.mode || undefined, division: LB.div || undefined });
    const most = Math.max(0, ...aggregate(lines).map(r => r.maps));
    const min = LB.min ?? Math.min(3, most);
    const rows = leaders(lines, { stat: LB.stat, minMaps: min });
    const modes = MODES.filter(m => sd.matches.some(x => (x.maps || []).some(mp => mp.mode === m)));
    const cols = [['maps', 'Maps'], ['kd', 'K/D'], ['kpm', 'K/map'], ['plusMinus', '+/-'], ['kills', 'Kills'], ['deaths', 'Deaths'], ['dpm', 'Dmg/map'], ['best', 'Best']];
    const f = { kd: fix2, kpm: n => n.toFixed(1), plusMinus: sign, dpm: n => n == null ? '—' : Math.round(n).toLocaleString(), best: String, maps: String, kills: String, deaths: String };
    put(el('h1', {}, 'Leaders'),
      el('div', { class: 'filters' },
        el('div', { class: 'chips' }, LEADER_STATS.filter(s => s.key !== 'maps').map(s => el('button', { class: 'chip' + (LB.stat === s.key ? ' on' : ''), onclick: () => { LB.stat = s.key; draw(); } }, s.label))),
        el('div', { class: 'selects' },
          el('label', {}, 'Mode', el('select', { onchange: e => { LB.mode = e.target.value; draw(); } }, el('option', { value: '' }, 'All modes'), modes.map(m => el('option', { value: m, selected: m === LB.mode }, m)))),
          divisions(sd).length > 1 ? el('label', {}, 'Division', el('select', { onchange: e => { LB.div = e.target.value; draw(); } }, el('option', { value: '' }, 'All'), divisions(sd).map(g => el('option', { value: g, selected: g === LB.div }, dn(g))))) : null,
          el('label', {}, 'Min. maps', el('input', { type: 'number', min: 0, max: 99, value: min, inputmode: 'numeric', onchange: e => { LB.min = Math.max(0, Number(e.target.value) || 0); draw(); } })))),
      rows.length ? box(null, el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl' },
        el('thead', {}, el('tr', {}, el('th', {}, '#'), el('th', { class: 'l sticky' }, 'Player'), el('th', { class: 'l' }, 'Team'),
          cols.map(([k, t]) => el('th', { class: k === LB.stat ? 'on' : '', onclick: () => { if (LEADER_STATS.some(s => s.key === k)) { LB.stat = k; draw(); } } }, t)))),
        el('tbody', {}, rows.map((r, i) => el('tr', {},
          el('td', { class: 'rank' }, i + 1),
          el('td', { class: 'l sticky' }, r.player_id ? el('a', { href: link('player', r.player_id) }, r.name) : el('span', { title: 'Not linked to a roster player' }, r.name)),
          el('td', { class: 'l' }, r.team ? el('a', { class: 'tl', href: link('team', r.team.id) }, crest(r.team), el('span', { class: 'hide-sm' }, r.team.name)) : '—'),
          cols.map(([k]) => el('td', { class: (k === LB.stat ? 'on ' : '') + (k === 'plusMinus' ? (r[k] > 0 ? 'good' : r[k] < 0 ? 'bad' : '') : '') }, f[k](r[k])))))))))
        : empty(lines.length ? 'No one has played enough maps yet. Lower the minimum.' : 'Stats appear once results are confirmed.'),
      el('p', { class: 'muted small' }, 'From confirmed matches only. K/D is kills ÷ deaths across every map played.'));
  };
  draw();
}

async function teams(sd) {
  put(el('h1', {}, 'Teams'), ...divisions(sd).map(g => {
    const st = standings(sd.teams, sd.matches, { division: g });
    return box(dn(g), el('div', { class: 'team-grid' }, st.map(r => el('a', { class: 'team-card', href: link('team', r.team.id) },
      crest(r.team, true), el('div', {}, el('strong', {}, r.team.name), el('div', { class: 'muted small' }, `${r.w}–${r.l} · #${r.rank} · ${r.team.roster.length} players`))))));
  }), sd.teams.length ? null : empty('No teams yet.'));
}

const verifiedBadge = g => g ? el('span', { class: 'vbadge', title: `Passed a RankVerify rank check for ${dn(g)}` }, '✓ ', dn(g)) : null;

async function team(sd, id) {
  const t = teamOf(sd, id);
  if (!t) { put(empty('That team isn’t in this season.')); return; }
  const st = standings(sd.teams, sd.matches, { division: t.division }).find(r => r.team.id === id);
  const sum = teamSummary(sd, id);
  const ms = sd.matches.filter(m => m.home_id === id || m.away_id === id);
  const lines = aggregate(statLines(sd).filter(x => x.team_id === id)).sort((a, b) => b.kd - a.kd);
  put(
    el('div', { class: 'profile' }, crest(t, true), el('div', {}, el('div', { class: 'kicker' }, `${dn(t.division)} · ${sd.season.name}`), el('h1', {}, t.name),
      el('div', { class: 'statline' }, [['Record', `${st.w}–${st.l}`], ['Rank', '#' + st.rank], ['Maps', `${st.mw}–${st.ml}`], ['Team K/D', fix2(sum.kd)]].map(([k, v]) => el('div', {}, el('small', {}, k), el('b', {}, v)))))),
    el('div', { class: 'cols' },
      el('div', { class: 'stack' },
        box('Roster', el('ul', { class: 'roster' }, t.roster.map(p => el('li', {}, el('a', { href: link('player', p.player_id) }, p.name),
          p.role !== 'player' ? el('span', { class: 'role' }, p.role === 'captain' ? 'Captain' : 'Sub') : null, verifiedBadge(p.verified))))),
        Object.keys(sum.modes).length ? box('By mode', el('div', { class: 'modes' }, Object.entries(sum.modes).map(([m, r]) =>
          el('div', {}, el('small', {}, m), el('b', {}, `${r.w}–${r.l}`), el('span', { class: 'muted small' }, pct(r.w, r.w + r.l)))))) : null),
      el('div', { class: 'stack' },
        box('Matches', ms.length ? el('div', { class: 'match-list' }, ms.map(m => matchRow(sd, m))) : empty('No matches yet.')),
        lines.length ? box('Player stats', el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl' },
          el('thead', {}, el('tr', {}, ['Player', 'Maps', 'K/D', 'K/map', '+/-'].map((h, i) => el('th', { class: i ? '' : 'l sticky' }, h)))),
          el('tbody', {}, lines.map(r => el('tr', {}, el('td', { class: 'l sticky' }, r.player_id ? el('a', { href: link('player', r.player_id) }, r.name) : r.name),
            el('td', {}, r.maps), el('td', { class: 'b' }, fix2(r.kd)), el('td', {}, r.kpm.toFixed(1)), el('td', { class: r.plusMinus >= 0 ? 'good' : 'bad' }, sign(r.plusMinus)))))))) : null)));
}

async function player(sd, id) {
  if (!S.players.has(id)) {
    const { data, error } = await sb.rpc('hub_player', { p_league: R.lg, p_player: id });
    if (error) throw error;
    S.players.set(id, data);
  }
  const p = S.players.get(id);
  if (!p) { put(empty('That player isn’t in this league.')); return; }
  const lines = p.maps.map(x => ({ ...x, team_id: x.team_id, gamertag: p.name, player_id: p.player_id }));
  const all = aggregate(lines)[0];
  const thisSeason = aggregate(lines.filter(x => x.season_id === R.season))[0];
  const now = p.teams.find(t => t.season_id === R.season) || p.teams[0];
  const bySeason = new Map(); for (const x of lines) (bySeason.get(x.season) || bySeason.set(x.season, []).get(x.season)).push(x);
  const stat = r => r ? [['Maps', r.maps], ['K/D', fix2(r.kd)], ['K/map', r.kpm.toFixed(1)], ['Win %', pct(r.wins, r.maps)]] : [['Maps', 0]];
  put(
    el('div', { class: 'profile' }, el('span', { class: 'crest big', style: `--h:${hue(p.name)}` }, p.name.slice(0, 2).toUpperCase()),
      el('div', {}, el('div', { class: 'kicker' }, now ? `${now.team} · ${now.season}` : R.lgInfo.name), el('h1', {}, p.name, ' ', verifiedBadge(p.verified)),
        el('div', { class: 'statline' }, stat(all).map(([k, v]) => el('div', {}, el('small', {}, k), el('b', {}, v)))))),
    el('div', { class: 'cols' },
      el('div', { class: 'stack' },
        box('This season', thisSeason ? el('div', { class: 'statline' }, stat(thisSeason).concat([['+/-', sign(thisSeason.plusMinus)], ['Best map', thisSeason.best + ' kills']]).map(([k, v]) => el('div', {}, el('small', {}, k), el('b', {}, v))))
          : empty('No confirmed maps this season.')),
        all ? box('By mode', el('div', { class: 'modes' }, Object.entries(all.modes).map(([m, r]) => el('div', {}, el('small', {}, m), el('b', {}, fix2(kd(r.kills, r.deaths))), el('span', { class: 'muted small' }, `${r.maps} maps`))))) : null,
        bySeason.size > 1 ? box('By season', el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl' }, el('thead', {}, el('tr', {}, ['Season', 'Maps', 'K/D', 'K/map'].map((h, i) => el('th', { class: i ? '' : 'l' }, h)))),
          el('tbody', {}, [...bySeason].map(([s, xs]) => { const r = aggregate(xs)[0]; return el('tr', {}, el('td', { class: 'l' }, s), el('td', {}, r.maps), el('td', { class: 'b' }, fix2(r.kd)), el('td', {}, r.kpm.toFixed(1))); }))))) : null,
        box('Teams', el('ul', { class: 'roster' }, p.teams.map(t => el('li', {}, el('a', { href: `#/${R.lg}/team/${t.team_id}?s=${t.season_id}` }, t.team), el('span', { class: 'muted small' }, `${t.season} · ${dn(t.division)}`)))))),
      el('div', { class: 'stack' },
        box('Match log', p.maps.length ? el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl' },
          el('thead', {}, el('tr', {}, ['Date', 'Vs', 'Mode', 'Map', 'K', 'D', 'K/D', ''].map((h, i) => el('th', { class: i < 2 ? 'l' : '' }, h)))),
          el('tbody', {}, p.maps.slice(0, 60).map(x => el('tr', {}, el('td', { class: 'l muted' }, day(x.at)), el('td', { class: 'l' }, x.opp),
            el('td', {}, short(x.mode)), el('td', {}, x.map || '—'), el('td', {}, x.kills), el('td', {}, x.deaths), el('td', { class: 'b' }, fix2(kd(x.kills, x.deaths))),
            el('td', { class: x.won ? 'good' : 'bad' }, x.won ? 'W' : 'L'))))))
          : empty('No confirmed maps yet.')))));
}

async function match(sd, id) {
  const m = sd.matches.find(x => x.id === id);
  if (!m || m.status !== 'confirmed') { put(empty('That result isn’t confirmed yet.')); return; }
  const h = teamOf(sd, m.home_id), a = teamOf(sd, m.away_id);
  const statTable = (mp, tid) => {
    const rows = mp.stats.filter(s => s.team_id === tid);
    const hasDmg = rows.some(r => r.damage != null), hasScore = rows.some(r => r.score != null);
    return el('div', { class: 'tbl-wrap' }, el('table', { class: 'tbl compact' },
      el('thead', {}, el('tr', {}, el('th', { class: 'l' }, teamOf(sd, tid)?.name), hasScore ? el('th', {}, 'Score') : null, el('th', {}, 'K'), el('th', {}, 'D'), el('th', {}, 'K/D'), el('th', {}, '+/-'), hasDmg ? el('th', {}, 'Dmg') : null)),
      el('tbody', {}, rows.length ? rows.map(s => el('tr', {}, el('td', { class: 'l' }, s.player_id ? el('a', { href: link('player', s.player_id) }, hubName(s.gamertag)) : hubName(s.gamertag)),
        hasScore ? el('td', {}, s.score ?? '—') : null, el('td', {}, s.kills), el('td', {}, s.deaths), el('td', { class: 'b' }, fix2(kd(s.kills, s.deaths))),
        el('td', { class: s.kills - s.deaths >= 0 ? 'good' : 'bad' }, sign(s.kills - s.deaths)), hasDmg ? el('td', {}, s.damage?.toLocaleString() ?? '—') : null))
        : el('tr', {}, el('td', { class: 'l muted', colspan: 7 }, 'No stats entered.')))));
  };
  put(
    el('div', { class: 'series' },
      el('a', { class: 'side' + (m.winner_id === h.id ? ' won' : ''), href: link('team', h.id) }, crest(h, true), el('strong', {}, h.name)),
      el('div', { class: 'score' }, el('b', {}, m.home_maps), el('span', {}, '–'), el('b', {}, m.away_maps),
        el('small', {}, [m.kind === 'playoff' ? 'Playoffs' : m.week != null ? 'Week ' + m.week : '', dn(m.division), `Bo${m.best_of}`, day(m.scheduled_at)].filter(Boolean).join(' · '))),
      el('a', { class: 'side' + (m.winner_id === a.id ? ' won' : ''), href: link('team', a.id) }, crest(a, true), el('strong', {}, a.name))),
    ...m.maps.map(mp => box(el('span', {}, `Map ${mp.n} · ${mp.mode}${mp.map ? ' · ' + mp.map : ''}`, el('b', { class: 'mapscore' }, `${mp.home_score} – ${mp.away_score}`)),
      el('div', { class: 'two' }, statTable(mp, h.id), statTable(mp, a.id)))));
}

window.addEventListener('hashchange', route);
route();
