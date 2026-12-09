// Pinned to an exact version so a changed copy on the CDN can't slip in. Update deliberately.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.119.0/+esm';
import { isVodUrl, VOD_HOSTS, RANKS, DEFAULT_SETTINGS, assess, assessAll, totals, seasonPolicy, divName, withDefaults, requirements, seasonGaps, playerChecklist, DECLARATION, SEND_BACK, sendBackMessage, needsScan, scanFor, scanKd, scanTag, scanGaps, scanOfFile, seasonNumber, photoFor, photoManual } from './rankverify.js';
import { hubViews } from './hub-admin.js';

const cfg = window.RV_CONFIG || {};
const configured = !!cfg.supabaseUrl && !/YOUR-/.test(cfg.supabaseUrl + cfg.supabaseAnonKey);
const sb = configured ? createClient(cfg.supabaseUrl, cfg.supabaseAnonKey) : null;
const app = document.getElementById('app'), bar = document.getElementById('bar');
const S = { user: null, name: '', leagues: [], league: null, titles: {}, members: new Map(), me: null, queue: 0, dirty: false, hash: location.hash };
const STATUS = { player_draft: 'Player drafting', awaiting_staff: 'Awaiting staff', draft: 'Staff draft', passed: 'Passed screening', needs_signoff: 'Needs sign-off', final: 'Final' };
const PLAYER_STATUS = { player_draft: 'Not sent yet', awaiting_staff: 'With staff', draft: 'With staff', passed: 'In review', needs_signoff: 'In review', final: 'Decided' };
const MAX_FILE = 50 * 1024 * 1024;
const MAX_FILES = 20; // per submission; the database enforces the same limit
async function filesLeft(prefix) {
  const { data } = await sb.storage.from('evidence').list(prefix, { limit: 1000 });
  return MAX_FILES - (data || []).filter(f => f.id).length;
}
const uploadError = (f, error) => /row-level security|violates|unauthorized|403/i.test(error.message)
  ? `${f.name}: upload refused. Each submission holds up to ${MAX_FILES} files, and files can only be added while it's being edited.`
  : `${f.name}: ${error.message}`;

// ---------- small helpers ----------
function el(tag, props, ...kids) {
  const e = document.createElement(tag);
  let value;
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'text') e.textContent = v;
    else if (k === 'value') value = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'checked' || k === 'disabled' || k === 'selected') e[k] = !!v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat(Infinity)) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c));
  if (value !== undefined) e.value = value;
  return e;
}
const opts = (list, cur) => list.map(x => Array.isArray(x) ? el('option', { value: x[0], selected: x[0] === cur }, x[1]) : el('option', { value: x, selected: x === cur }, x));
const fmt = ts => ts ? new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ts)) : '';
const nameOf = uid => uid ? (S.members.get(uid)?.display_name || (uid === S.user?.id ? S.name : 'Former member')) : '—';
const league = () => S.leagues.find(l => l.id === S.league);
const access = () => league()?.access;
const isAdmin = () => access() === 'admin';
const isStaff = () => access() === 'admin' || access() === 'staff';
const titleName = id => S.titles[id]?.name || String(id || '').toUpperCase();
const ranksOf = id => S.titles[id]?.ranks || RANKS;
const dn = (g, settings) => divName(settings || league()?.settings, g);
const decisionTone = d => d === 'Eligible' ? 'good' : d === 'Provisional' ? 'warn' : 'bad';
const seasonName = (s, checkTitle) => (s.title_id && s.title_id !== checkTitle ? String(s.title_id).toUpperCase() + ' ' : '') + (s.label || '(unlabelled)');
const tone = d => d === 'Ineligible' ? 'bad' : d === 'Manual review' ? 'warn' : 'good';
// Screenshots tied to one season are saved as <time>--season-<season id>--<name>.
const seasonOfFile = n => (String(n).match(/--season-([0-9a-f-]{36})--/i) || [])[1] || null;
const fileLabel = n => String(n).replace(/^\d+-+(season-[0-9a-f-]{36}--)?(scan-s\d+(-(\d+|x)){6}--)?/i, '');
const two = n => String(n).padStart(2, '0');
const scanLine = x => `Season ${two(x.season)} · ${x.wins}–${x.losses} · ${x.elims} elims / ${x.deaths} deaths · W/L ${x.wl != null ? x.wl.toFixed(2) + ' ✓' : 'not read'} · K/D ${x.kd != null ? x.kd.toFixed(2) + ' ✓' : 'not read'}`;
// The player's agreement and any checklist warnings they sent despite, stamped by the server.
const sentBlock = (x, staffView) => {
  const s = x?.sent;
  if (!s) return null;
  return el('div', {},
    el('p', { class: 'small muted' }, `Declaration agreed by ${s.agreed_by || 'the player'}${s.activision_id ? ` (${s.activision_id})` : ''} · ${fmt(s.agreed_at)} · policy ${s.policy}`),
    staffView && s.warnings?.length ? el('div', { class: 'warn' }, el('strong', {}, 'Sent despite checklist warnings:'), el('ul', { class: 'flags' }, s.warnings.map(w => el('li', {}, w)))) : null);
};
const progress = (r, g, settings) => {
  if (g === 'A') return 'N/A';
  const s = withDefaults(settings), need = r.minS ?? s.minS, games = r.minGames ?? Number(s['min' + g]);
  return `${r.qual} of ${need} season${need == 1 ? '' : 's'}${games > 1 ? ` with ${games}+ games` : ''}`;
};
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };
let toastTimer;
function toast(msg, err) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.className = ''; }, err ? 7000 : 3500);
}
async function busy(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (e) { toast(e.message || String(e), true); } finally { btn.disabled = false; }
}
function must({ data, error }) { if (error) throw new Error(error.message); return data; }
const card = (title, ...kids) => el('section', { class: 'card' }, title ? el('h2', { style: 'margin-top:0' }, title) : null, ...kids);

async function api(action, body) {
  const { data, error } = await sb.functions.invoke('api', { body: { action, ...body } });
  if (error) {
    let msg = error.message;
    try { const j = await error.context.json(); if (j && j.error) msg = j.error; } catch { /* keep generic */ }
    throw new Error(msg);
  }
  return data;
}

// ---------- sign-in & access ----------
function signIn() {
  return sb.auth.signInWithOAuth({ provider: 'discord', options: { scopes: 'identify email guilds.members.read', redirectTo: location.origin + location.pathname } });
}
async function signOut() { await sb.auth.signOut(); location.hash = ''; location.reload(); }

async function boot() {
  if (!configured) return renderMessage('Almost there', 'Add your Supabase address and key to config.js, then reload. The setup guide shows where to find them.');
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return renderSignedOut();
  S.user = session.user;
  if (session.provider_token) {
    const key = 'rv-sync-' + session.user.id;
    if (Date.now() - Number(store.get(key) || 0) > 30 * 60 * 1000) {
      try { const r = await api('sync', { provider_token: session.provider_token }); S.name = r.name; store.set(key, String(Date.now())); }
      catch (e) { toast(e.message, true); }
    }
  }
  await loadLeagues();
  if (!S.leagues.length) return renderNoAccess();
  window.addEventListener('hashchange', onHash);
  route();
}

async function loadLeagues() {
  const [lgs, mine, titles, me] = await Promise.all([
    sb.from('leagues').select('id,name,settings,current_title').order('name'),
    sb.from('league_members').select('league_id,access,display_name').eq('user_id', S.user.id),
    sb.from('titles').select('id,name,ranks,sort').order('sort'),
    sb.rpc('my_player'),
  ]);
  const rows = mine.data || [];
  S.titles = Object.fromEntries((titles.data || []).map(t => [t.id, t]));
  S.leagues = (lgs.data || []).map(l => ({ ...l, access: rows.find(m => m.league_id === l.id)?.access || 'player' }));
  S.name = S.name || rows[0]?.display_name || S.user.user_metadata?.full_name || 'You';
  S.me = (me.data || [])[0] || null;
  const saved = store.get('rv-league');
  S.league = S.leagues.some(l => l.id === saved) ? saved : S.leagues[0]?.id;
  await loadMembers();
}
async function loadMembers() {
  const { data } = await sb.from('league_members').select('user_id,display_name,access').eq('league_id', S.league);
  S.members = new Map((data || []).map(m => [m.user_id, m]));
}
async function switchLeague(id) {
  if (id === S.league) return;
  S.league = id; store.set('rv-league', id);
  await loadMembers();
}

function renderMessage(title, text, ...extra) {
  bar.replaceChildren();
  app.replaceChildren(el('section', { class: 'hero card' }, el('h1', {}, title), el('p', {}, text), ...extra));
}
function renderSignedOut() {
  renderMessage('Sign in', 'Players: sign in to submit your rank history for division placement. Staff: sign in with the account that has your league role. RankVerify reads your roles in each league server; it never posts as you.',
    el('button', { class: 'big discord', onclick: signIn }, 'Sign in with Discord'));
  app.append(el('div', { class: 'col', style: 'max-width:760px;margin:0 auto' }, aboutBlock(null, true)));
  app.querySelector('.hero')?.prepend(el('img', { class: 'logo', src: 'logo-mark.svg', alt: 'RankVerify', width: 88, height: 88 }));
  sb.rpc('public_leagues').then(({ data }) => {
    for (const l of data || []) app.append(el('div', { style: 'margin-top:28px' }, rulesBlock(l.name, l.title_name, l.settings)));
  });
}

// ---------- requirements page ----------
function inline(t) {
  const out = [], re = /\*\*([^*]+)\*\*|\*([^*]+)\*/g; let i = 0, m;
  while ((m = re.exec(t))) { if (m.index > i) out.push(t.slice(i, m.index)); out.push(m[1] != null ? el('strong', {}, m[1]) : el('em', {}, m[2])); i = re.lastIndex; }
  if (i < t.length) out.push(t.slice(i));
  return out;
}
// A small, safe Markdown reader for announcements: headings, lists, bold, italic, rules.
function mdBlock(src) {
  const box = el('div', { class: 'md' }); let list = null;
  const text = String(src || '').replace(/<#\d+>/g, 'our Discord ticket channel').replace(/@(everyone|here)\b/g, '');
  for (const raw of text.split('\n')) {
    const t = raw.trim(), li = t.match(/^[-•]\s*(.+)/);
    if (li && !/^-{3,}$/.test(t)) { if (!list) { list = el('ul', { class: 'flags' }); box.append(list); } list.append(el('li', {}, inline(li[1]))); continue; }
    list = null;
    if (!t) continue;
    if (/^-{3,}$/.test(t)) { box.append(el('hr')); continue; }
    const h = t.match(/^(#{1,3})\s+(.*)/);
    if (h) { box.append(el(h[1].length === 1 ? 'h2' : 'h3', {}, inline(h[2]))); continue; }
    box.append(el('p', {}, inline(t)));
  }
  return box;
}
// "What is RankVerify?" for players. settings: a league's settings (adds that league's VOD and
// Combat Record rules), or null on the sign-in page, where the league isn't known yet.
function aboutBlock(settings, open = true) {
  const s = settings ? withDefaults(settings) : null;
  const scan = s?.scanSeasons?.length ? s.scanSeasons.join(' and ') : '';
  const li = (...t) => el('li', {}, ...t);
  return el('details', { class: 'card about', open },
    el('summary', {}, el('h2', { style: 'margin:0;display:inline' }, 'What is RankVerify?')),
    el('p', {}, 'RankVerify is your league’s rank check site. Instead of sending screenshots to staff in DMs, you send your ranked history here. Staff verify it against your proof, the league’s rules are applied the same way to every player, and an admin makes the final call on your division.'),
    el('p', {}, 'Your record is saved to your account and your Activision ID, so when a new Call of Duty comes out you keep your history and don’t start from zero.'),
    el('h3', { style: 'margin-top:14px' }, 'What you’ll need'),
    el('ul', { class: 'flags' },
      li(el('strong', {}, 'Discord: '), 'you sign in with the account that’s in the league’s server. The site reads your roles. It never posts as you.'),
      li(el('strong', {}, 'Your Activision ID '), '(Name#1234567). Keep it the same, because your history is tied to it.'),
      li(el('strong', {}, 'Every ranked season you played '), 'in the current title, plus earlier titles the league asks for: the season name, your ', el('strong', {}, 'peak'), ' rank (the highest you reached, not where you finished), wins, losses and overall K/D.'),
      li(el('strong', {}, 'A screenshot for every season. '), 'Use the original, full screen. Don’t crop or edit it.',
        scan ? ` For ${scan}, it must be the Combat Record screen; the site reads it and fills in your W/L and K/D.` : ''),
      !s ? li(el('strong', {}, 'A VOD, if your league asks for one: '), 'a Twitch, YouTube or Medal link. Your league’s requirements page will say.')
        : s.vodRequired ? li(el('strong', {}, 'A VOD for every season (required): '), 'a Twitch, YouTube or Medal link, public or unlisted. Record one continuous video with no cuts: start on your profile with your Activision ID showing, then open each season’s rank and Combat Record. One video can cover all your seasons; paste the same link on each.')
        : null,
      li(el('strong', {}, 'Player details: '), 'your CMG and FACEIT profile links, CMG earnings, Pro Points, other Activision accounts, and whether you’ve played CCL/U18 or a LAN.'),
      li(el('strong', {}, 'No ranked history? '), 'Tick “I have no ranked history to show” and staff will review you another way.')),
    el('h3', { style: 'margin-top:14px' }, 'How it works'),
    el('ol', { class: 'flags' },
      li('Sign in, add your Activision ID, then tap ', el('strong', {}, 'New submission'), ' and pick the division you’re going for.'),
      li('Add your seasons, proof and player details. Tap ', el('strong', {}, 'Save draft'), ' any time and come back later.'),
      li('The checklist shows ✓ or ✗ for each requirement as you go. You can send with ✗ items, but staff will see you were warned.'),
      li('Tick the agreement box and tap ', el('strong', {}, 'Send to staff'), '.'),
      li('Staff check every season against your proof. If something is missing or unclear, it comes back to you with exactly what to fix.'),
      li('An admin gives the final decision: ', el('strong', {}, 'Eligible'), ', ', el('strong', {}, 'Ineligible'), ' or ', el('strong', {}, 'Provisional'), ' (approved for now and reviewed again later). Track it under ', el('strong', {}, 'My submissions'), '.')),
    el('p', { class: 'small warn' }, 'Edited screenshots, cut VODs or using someone else’s account will get your check denied. Every action on the site is logged.'));
}
function rulesBlock(name, title, settings) {
  const s = withDefaults(settings);
  return el('div', { class: 'col' },
    el('h1', {}, name), el('p', { class: 'muted small' }, 'Current title: ' + title),
    s.announcement ? card(null, mdBlock(s.announcement)) : null,
    el('h2', {}, 'Division requirements'),
    el('p', { class: 'muted small' }, 'These are the exact rules RankVerify screens against.'),
    el('div', { class: 'grid', style: 'grid-template-columns:repeat(auto-fit,minmax(min(100%,280px),1fr))' },
      ['A', 'B', 'C'].map(g => { const req = requirements(s, g); return card(s.names[g], el('ul', { class: 'flags' }, (req.length ? req : ['No restrictions']).map(t => el('li', {}, t)))); })));
}
function viewRules() {
  const lg = league();
  page('rules', aboutBlock(lg.settings, !isStaff()), rulesBlock(lg.name, titleName(lg.current_title), lg.settings));
}
function renderNoAccess() {
  renderMessage('No league access', 'You need to be a member of a connected league’s Discord server (with the right role, if the league requires one). Access also needs refreshing every 24 hours.',
    el('div', { class: 'actions', style: 'justify-content:center' },
      el('button', { class: 'discord', onclick: signIn }, 'Refresh with Discord'),
      el('button', { class: 'ghost', onclick: signOut }, 'Sign out')));
}

// ---------- shell ----------
function renderBar() {
  const pick = S.leagues.length > 1
    ? el('select', { 'aria-label': 'League', value: S.league, onchange: async e => { if (!confirmLeave()) { e.target.value = S.league; return; } await switchLeague(e.target.value); S.dirty = false; location.hash = ''; route(); } },
        S.leagues.map(l => el('option', { value: l.id }, l.name)))
    : el('strong', {}, league()?.name || '');
  const role = { admin: 'Admin', staff: 'Staff', player: 'Player' }[access()] || '';
  bar.replaceChildren(pick, el('a', { class: 'small', href: `../stats/#/${S.league}/overview` }, 'Stats'), el('span', { class: 'muted small' }, `${S.name} · ${role}`),
    el('button', { class: 'ghost', onclick: signOut }, 'Sign out'));
}
function tabs(on) {
  let t;
  if (!isStaff()) t = [['mine', 'My submissions'], ['submit', 'New submission'], ['matches', 'My matches'], ['rules', 'Requirements'], ['profile', 'My profile']];
  else {
    t = [['checks', 'Checks'], ['new', 'New check'], ['players', 'Players'], ['hub', 'League hub'], ['rules', 'Requirements']];
    if (isAdmin()) t.push(['queue', 'Sign-off queue'], ['log', 'Activity log'], ['policy', 'Policy']);
  }
  return el('nav', { class: 'tabs', 'aria-label': 'Sections' }, t.map(([k, label]) =>
    el('a', { href: '#' + k, class: k === on ? 'on' : '' }, label, k === 'queue' && S.queue ? el('span', { class: 'count' }, S.queue) : null)));
}
const hub = hubViews({ sb, el, page: (...a) => page(...a), card, toast, must, busy, league, isStaff, S, fmt, opts, titleName, dn });
function page(on, ...kids) { app.replaceChildren(tabs(on), ...kids.flat().filter(k => k != null && k !== false)); }

function confirmLeave() { return !S.dirty || confirm('Discard unsaved changes?'); }
function onHash() {
  if (S.dirty && !confirmLeave()) { history.replaceState(null, '', S.hash); return; }
  S.dirty = false; route();
}
async function route() {
  S.hash = location.hash;
  const h = location.hash.slice(1);
  renderBar();
  window.scrollTo(0, 0);
  try {
    if (h === 'rules') return viewRules();
    if (h.startsWith('hubmatch-')) return await hub.viewMatch(h.slice(9));
    if (!isStaff()) {
      if (h === 'matches') return await hub.viewMyMatches();
      if (h === 'profile' || !S.me) return viewProfile();
      if (h.startsWith('check-')) return await playerCheck(h.slice(6));
      if (h === 'submit') return viewPlayerNew();
      return await viewMine();
    }
    if (isAdmin()) {
      const { count } = await sb.from('checks').select('id', { count: 'exact', head: true }).eq('league_id', S.league).eq('status', 'needs_signoff');
      S.queue = count || 0;
    }
    if (h.startsWith('check-')) return await viewCheck(h.slice(6));
    if (h.startsWith('player-')) return await viewPlayer(h.slice(7));
    if (h === 'new') return viewEditor(null, [], 'staff');
    if (h === 'players') return viewPlayers();
    if (h === 'hub') return await hub.viewHub();
    if (isAdmin() && h === 'queue') return await viewQueue();
    if (isAdmin() && h === 'log') return await viewLog();
    if (isAdmin() && h === 'policy') return viewPolicy();
    return await viewList();
  } catch (e) { toast(e.message || String(e), true); }
}

// ---------- assessment panel ----------
function assessmentPanel(r, g, title, sub, settings) {
  const m = [['Verified counted peak', r.peak], ['Counted matches', r.totals.w + r.totals.l], ['Win rate', r.totals.rate],
    ['Qualifying seasons', progress(r, g, settings)]];
  return el('div', {},
    el('p', { class: 'small muted' }, title),
    el('p', { class: 'verdict ' + tone(r.decision) }, `${r.decision} — ${dn(g, settings)}`),
    sub ? el('p', { class: 'small muted' }, sub) : null,
    el('div', { class: 'metrics' }, m.map(([k, v]) => el('div', {}, el('small', {}, k), el('div', { class: 'metric' }, v)))),
    el('h3', {}, 'Findings'),
    el('ul', { class: 'flags' }, r.flags.length ? r.flags.map(f => el('li', {}, f)) : el('li', { class: 'muted' }, 'No flags.')),
    el('h3', {}, 'All divisions'),
    el('div', { class: 'divs' }, ['C', 'B', 'A'].map(x => el('div', { class: x === g ? 'req' : '' },
      el('span', {}, dn(x, settings) + (x === g ? ' (requested)' : ''), x !== 'A' ? el('span', { class: 'small muted', style: 'display:block' }, progress(r.divisions[x], x, settings)) : null), el('strong', { class: tone(r.divisions[x].decision) }, r.divisions[x].decision)))));
}

// ---------- staff lists ----------
function resultOf(c) {
  if (c.final_decision === 'Provisional') return [`Provisional · review ${c.review_at || '?'}`, 'warn'];
  if (c.final_decision) return [c.final_decision, decisionTone(c.final_decision)];
  if (c.assessment) return [c.assessment.decision, tone(c.assessment.decision)];
  return ['Not screened', 'muted'];
}
function checkRow(c) {
  const [result, cls] = resultOf(c);
  return el('a', { class: 'row', href: '#check-' + c.id },
    el('div', {}, el('strong', {}, c.player_tag), el('div', { class: 'small muted' },
      `${String(c.title_id).toUpperCase()} · ${dn(c.requested_group)} · ${c.source === 'player' ? 'player submission' : nameOf(c.submitted_by || c.created_by)}`)),
    el('span', { class: 'badge ' + c.status }, STATUS[c.status]),
    el('span', { class: 'hide-sm ' + cls }, result),
    el('span', { class: 'small muted hide-sm' }, fmt(c.updated_at)));
}
const CHECK_COLS = 'id,player_tag,player_id,title_id,source,requested_group,status,assessment,final_decision,review_at,updated_at,created_by,submitted_by';
async function fetchChecks({ status, q, title, limit = 100, hideDrafting = false }) {
  let query = sb.from('checks').select(CHECK_COLS).eq('league_id', S.league).order('updated_at', { ascending: false }).limit(limit);
  if (status) query = query.eq('status', status);
  else if (hideDrafting) query = query.neq('status', 'player_draft');
  if (title) query = query.eq('title_id', title);
  if (q) query = query.ilike('player_tag', '%' + q.replace(/[\\%_]/g, m => '\\' + m) + '%');
  return must(await query) || [];
}
const listOr = (rows, empty) => el('div', { class: 'list' }, rows.length ? rows.map(checkRow) : el('p', { class: 'muted' }, empty));

async function viewList() {
  const list = el('div');
  const waiting = el('div');
  const status = el('select', { 'aria-label': 'Status' }, el('option', { value: '' }, 'All statuses'), Object.entries(STATUS).map(([k, v]) => el('option', { value: k }, v)));
  const cur = league()?.current_title;
  const title = el('select', { 'aria-label': 'Title', value: cur }, el('option', { value: '' }, 'All titles'), Object.values(S.titles).map(t => el('option', { value: t.id }, t.name)));
  const search = el('input', { type: 'search', placeholder: 'Search player ID', 'aria-label': 'Search player ID' });
  let timer;
  const load = async () => {
    const [rows, wait] = await Promise.all([
      fetchChecks({ status: status.value, q: search.value.trim(), title: title.value, hideDrafting: true }),
      status.value || search.value ? Promise.resolve([]) : fetchChecks({ status: 'awaiting_staff', title: title.value }),
    ]);
    waiting.replaceChildren(...(wait.length ? [el('h2', {}, `Waiting for staff (${wait.length})`), listOr(wait, ''), el('h2', {}, 'All checks')] : []));
    list.replaceChildren(listOr(rows, search.value || status.value ? 'No checks match.' : 'No checks yet.'));
  };
  const reload = () => load().catch(e => toast(e.message, true));
  status.onchange = reload; title.onchange = reload;
  search.oninput = () => { clearTimeout(timer); timer = setTimeout(reload, 300); };
  page('checks', el('h1', {}, (league()?.name || '') + ' checks'),
    el('p', { class: 'muted small' }, `Current title: ${titleName(cur)}`),
    el('div', { class: 'grid', style: 'margin:12px 0' }, search, status, title), waiting, list);
  await load();
}

async function viewQueue() {
  const [needs, passes, prov] = await Promise.all([fetchChecks({ status: 'needs_signoff' }), fetchChecks({ status: 'passed', limit: 25 }),
    sb.from('checks').select(CHECK_COLS).eq('league_id', S.league).eq('status', 'final').eq('final_decision', 'Provisional').order('review_at').limit(100).then(must)]);
  page('queue', el('h1', {}, 'Sign-off queue'),
    el('p', { class: 'muted' }, 'Checks with flags or an Ineligible result wait here for an admin decision.'),
    listOr(needs, 'Nothing waiting. Nice.'),
    el('h2', {}, 'Recent passes to spot-check'),
    el('p', { class: 'muted small' }, 'These passed screening automatically. Open a few each week and confirm or overturn them.'),
    listOr(passes, 'No passes yet.'),
    el('h2', {}, 'Provisional reviews'),
    el('p', { class: 'muted small' }, 'Players approved on probation, soonest review first. Open one to confirm or deny.'),
    listOr(prov || [], 'No provisional players.'));
}

// ---------- players (staff) ----------
function viewPlayers() {
  const list = el('div', { class: 'list' });
  const search = el('input', { type: 'search', placeholder: 'Search any Activision ID they have used', 'aria-label': 'Search players' });
  let timer;
  const load = async () => {
    const q = search.value.trim();
    if (q.length < 2) { list.replaceChildren(el('p', { class: 'muted' }, 'Type at least 2 characters. Old IDs find the same player.')); return; }
    const rows = must(await sb.from('player_ids').select('activision_id,player_id').ilike('activision_id', '%' + q.replace(/[\\%_]/g, m => '\\' + m) + '%').limit(50)) || [];
    const seen = new Map(); for (const r of rows) if (!seen.has(r.player_id)) seen.set(r.player_id, r.activision_id);
    list.replaceChildren(...(seen.size ? [...seen].map(([pid, idv]) => el('a', { class: 'row', href: '#player-' + pid }, el('strong', {}, idv), el('span', { class: 'small muted' }, 'View profile'))) : [el('p', { class: 'muted' }, 'No players found in this league.')]));
  };
  search.oninput = () => { clearTimeout(timer); timer = setTimeout(() => load().catch(e => toast(e.message, true)), 300); };
  page('players', el('h1', {}, 'Players'), el('div', { style: 'margin:12px 0' }, search), list);
  load();
}

async function viewPlayer(pid) {
  if (!/^[0-9a-f-]{36}$/i.test(pid)) return viewPlayers();
  const [p, ids, checks] = await Promise.all([
    sb.from('players').select('*').eq('id', pid).maybeSingle(),
    sb.from('player_ids').select('activision_id,added_at').eq('player_id', pid).order('added_at'),
    sb.from('checks').select(CHECK_COLS + ',decided_at,assessment').eq('player_id', pid).eq('league_id', S.league).order('created_at', { ascending: false }),
  ]);
  const pl = must(p);
  if (!pl) return page('players', el('p', { class: 'muted' }, 'Player not found in this league.'));
  const rows = must(checks) || [];
  const byTitle = new Map();
  for (const c of rows) { if (!byTitle.has(c.title_id)) byTitle.set(c.title_id, []); byTitle.get(c.title_id).push(c); }
  const titlesSorted = [...byTitle.keys()].sort((a, b) => (S.titles[b]?.sort ?? 0) - (S.titles[a]?.sort ?? 0));

  let adminTools = null;
  if (isAdmin()) {
    const alias = el('input', { placeholder: 'Another Activision ID they use', maxlength: 64 });
    const addBtn = el('button', { class: 'ghost' }, 'Add ID to this player');
    addBtn.onclick = () => busy(addBtn, async () => { must(await sb.rpc('admin_add_alias', { p_league: S.league, p_player: pid, p_activision: alias.value })); toast('ID added.'); route(); });
    const other = el('input', { placeholder: 'Activision ID of the duplicate record', maxlength: 64 });
    const mergeBtn = el('button', { class: 'danger' }, 'Merge into this player');
    mergeBtn.onclick = () => busy(mergeBtn, async () => {
      const found = (must(await sb.rpc('lookup_player', { p_league: S.league, p_activision: other.value })) || [])[0];
      if (!found) throw new Error('No player with that ID in this league.');
      if (found.player_id === pid) throw new Error('That ID already belongs to this player.');
      if (!confirm(`Merge ${found.activision_id} (${found.checks} checks) into ${pl.activision_id}? This can’t be undone from the site.`)) return;
      must(await sb.rpc('admin_merge', { p_league: S.league, p_keep: pid, p_drop: found.player_id })); toast('Records merged.'); route();
    });
    adminTools = card('Identity tools',
      el('p', { class: 'muted small' }, 'Use these when a player changes their Activision ID or ended up with two records. Both are logged.'),
      el('div', { class: 'grid' }, el('label', {}, 'Add an ID', alias), el('label', {}, 'Merge a duplicate', other)),
      el('div', { class: 'actions' }, addBtn, mergeBtn));
  }

  page('players',
    el('h1', {}, pl.activision_id),
    el('p', { class: 'muted small' }, pl.user_id ? `Player account linked${S.members.get(pl.user_id) ? ' · Discord: ' + nameOf(pl.user_id) : ''}` : 'No player account linked (record created by staff)'),
    el('div', { class: 'layout' },
      el('div', { class: 'col' },
        titlesSorted.length ? titlesSorted.map(t => card(titleName(t), el('div', { class: 'list' }, byTitle.get(t).map(checkRow)))) : card(null, el('p', { class: 'muted' }, 'No checks in this league yet.')),
        adminTools),
      el('aside', { class: 'card' },
        el('h3', {}, 'Activision IDs used'),
        el('ul', { class: 'timeline' }, (must(ids) || []).map(i => el('li', {}, el('strong', {}, i.activision_id), el('time', {}, 'First seen ' + fmt(i.added_at))))),
        el('div', { class: 'actions' }, el('a', { class: 'btn', href: '#new', onclick: () => store.set('rv-new-player', pl.activision_id) }, 'New check for this player')))));
}

// ---------- shared check editor ----------
function blankRow(title) { return { title_id: title, label: '', peak_rank: 'Unknown', wins: null, losses: null, kd: null, evidence_url: '', verified: false }; }

// mode: 'staff' | 'player'
function viewEditor(check, seasons, mode) {
  const staff = mode === 'staff';
  const settings = { ...DEFAULT_SETTINGS, ...(league()?.settings || {}) };
  const checkTitle = check?.title_id || league()?.current_title;
  const m = {
    id: check?.id || null, league_id: check?.league_id || S.league, player_tag: check?.player_tag || (staff ? (store.get('rv-new-player') || '') : S.me?.activision_id || ''),
    requested_group: check?.requested_group || 'C', notes: check?.notes || '',
    extras: JSON.parse(JSON.stringify(check?.extras || {})), extrasVerified: !!check?.extras_verified,
    rows: seasons.length ? seasons.map(s => ({ ...s, evidence_url: s.evidence_url || '', _orig: JSON.stringify([s.title_id, s.label, s.peak_rank, s.wins, s.losses, s.kd ?? null, s.evidence_url || '']) }))
      : [blankRow(checkTitle), blankRow(checkTitle)],
    removed: [], files: [],
  };
  store.set('rv-new-player', '');
  const tagged = r => !!r.id && m.files.some(n => seasonOfFile(n) === r.id);
  // Scan seasons: W/L and K/D come only from a Combat Record screenshot the site has read.
  const mustScan = r => needsScan(settings, r.title_id, r.label);
  const scanned = r => r.id ? scanFor(r, m.files) : null;
  // Players can't type W/L and K/D for scan seasons: they come only from a read screenshot.
  // A phone photo the site couldn't read unlocks typing (staff check it by hand); a read screenshot always wins.
  const locked = r => !staff && mustScan(r) && (!!scanned(r) || !photoFor(r, m.files));
  const applyScan = r => {
    const x = locked(r) && scanned(r);
    const want = x ? [x.wins, x.losses, scanKd(x)] : [null, null, null];
    if (locked(r) && (r.wins !== want[0] || r.losses !== want[1] || (r.kd == null ? null : Number(r.kd)) !== want[2])) { [r.wins, r.losses, r.kd] = want; S.dirty = true; }
  };
  // Proof is a screenshot or video attached to the season. Extra links are for staff only.
  const proven = r => tagged(r);
  const blank = r => !String(r.label || '').trim() && r.peak_rank === 'Unknown' && r.wins == null && r.losses == null && r.kd == null && !r.evidence_url && !tagged(r);
  let filesBox = null;
  const loadFiles = async () => {
    if (!m.id) return;
    m.files = (must(await sb.storage.from('evidence').list(`${m.league_id}/${m.id}`, { limit: 1000 })) || []).filter(f => f.id).map(f => f.name);
  };
  const dirty = () => { S.dirty = true; };
  const preview = el('div');
  const seasonBox = el('div'), linksBox = el('div');
  const dupNote = el('p', { class: 'small' });
  const toInput = r => ({ title: r.title_id, label: r.label.trim(), rank: r.peak_rank, w: r.wins, l: r.losses, kd: r.kd, verified: r.verified, proof: proven(r), vodUrl: r.evidence_url });
  const vodMissing = r => settings.vodRequired && !isVodUrl(r.evidence_url);
  // Player checklist: public rules only, applied live to what the player has typed.
  const checklistBox = el('div');
  const checklist = g => playerChecklist({ player: m.player_tag, title: checkTitle, ranks: ranksOf(checkTitle), settings, extras: m.extras,
    seasons: m.rows.filter(r => !blank(r)).map(r => ({ ...toInput(r), verified: true })) }, g);
  const scanRows = () => m.rows.filter(r => !blank(r)).map(r => ({ ...r, title_id: r.title_id || checkTitle }));
  const scanItems = () => {
    if (!(settings.scanSeasons || []).length) return [];
    const gaps = scanGaps(scanRows(), m.files, settings, checkTitle, m.extras), manual = photoManual(scanRows(), m.files, settings, checkTitle);
    return [...gaps, ...manual].map(t => ({ ok: false, text: t })).concat(gaps.length || manual.length ? [] : [{ ok: true, text: `Combat Record read for ${settings.scanSeasons.join(' and ')}` }]);
  };
  const drawChecklist = () => {
    const items = [...checklist(m.requested_group), ...scanItems()], bad = items.filter(i => !i.ok);
    const fits = bad.length ? ['C', 'B', 'A'].filter(g => g !== m.requested_group && checklist(g).every(i => i.ok)).map(g => dn(g, settings)) : [];
    checklistBox.replaceChildren(...[
      el('p', { class: bad.length ? 'warn' : 'good' }, bad.length ? `${bad.length} item${bad.length === 1 ? '' : 's'} to check for ${dn(m.requested_group, settings)}` : `Looks good for ${dn(m.requested_group, settings)} so far`),
      el('ul', { class: 'flags' }, items.map(i => el('li', { class: i.ok ? '' : 'warn' }, (i.ok ? '✓ ' : '✗ ') + i.text))),
      fits.length ? el('p', { class: 'small' }, `Based on what you entered, you may fit: ${fits.join(', ')}.`) : null,
      el('p', { class: 'small muted' }, 'This is a guide, not a decision. Staff check everything against your proof. If you send with ✗ items, staff will see that you were warned.')].filter(Boolean));
  };
  const origExtras = JSON.stringify(check?.extras || {});
  const reqTitle = el('h3', {}), reqBox = el('ul', { class: 'flags' }), stampExtras = el('span', { class: 'small muted' });
  const refresh = () => {
    reqTitle.textContent = `What ${dn(m.requested_group, settings)} requires`;
    const req = requirements(settings, m.requested_group);
    reqBox.replaceChildren(...(req.length ? req : ['No restrictions']).map(t => el('li', {}, t)));
    stampExtras.textContent = check?.extras_verified && m.extrasVerified && JSON.stringify(m.extras) === origExtras
      ? `by ${nameOf(check.extras_verified_by)} · ${fmt(check.extras_verified_at)}` : m.extrasVerified ? '(stamped to you when saved)' : '';
    for (const r of m.rows) if (r._badge) {
      const p = seasonPolicy({ title: r.title_id, label: r.label }, settings, checkTitle);
      r._badge.textContent = p; r._badge.className = 'badge' + (p !== 'Count' ? ' rev' : '');
    }
    if (!staff) { drawChecklist(); return; }
    const input = { player: m.player_tag, title: checkTitle, ranks: ranksOf(checkTitle), settings, extras: { ...m.extras, verified: m.extrasVerified }, seasons: m.rows.filter(r => !blank(r)).map(toInput) };
    const a = assess(input, m.requested_group);
    preview.replaceChildren(assessmentPanel({ ...a, minS: settings.minS, totals: totals(input), divisions: assessAll(input) }, m.requested_group,
      'Live preview', 'The official screening runs when you submit.', settings));
  };
  const intOrNull = v => v === '' ? null : Number(v);
  // Per-season screenshot: the file name carries the season id, so screening knows which season it proves.
  const seasonProof = r => {
    const mine = m.files.filter(n => seasonOfFile(n) === r.id);
    const x = mustScan(r) ? scanned(r) : null;
    const status = mustScan(r)
      ? el('span', { class: x ? 'good' : 'warn' }, x ? `🔒 Read from your screenshot: ${scanLine(x)}` : photoFor(r, m.files) ? (staff ? '📷 Phone photo/video, not read by the site. Check W/L and K/D against it by hand.' : '📷 Photo attached but the site couldn’t read it: type your W/L and K/D. Staff will check them by hand. A real screenshot is faster.') : `Needs a Combat Record screenshot or video with Season ${two(seasonNumber(r.label) ?? '?')} selected (Ranked Play)`)
      : el('span', { class: proven(r) ? 'muted' : 'warn' }, mine.length ? `${mine.length} screenshot${mine.length === 1 ? '' : 's'} attached` : 'No screenshot yet');
    if (!r.id) return el('span', {}, status, el('span', { class: 'muted' }, ' · save the draft to attach a screenshot'));
    const input = el('input', { type: 'file', accept: 'image/*,video/*', multiple: true, class: 'vh', id: 'sp-' + r.id });
    input.onchange = async () => {
      const list = [...input.files]; input.value = '';
      let left = await filesLeft(`${m.league_id}/${m.id}`);
      for (const f of list) {
        if (left <= 0) { toast(`This submission already has ${MAX_FILES} files. Delete some first.`, true); break; }
        if (f.size > MAX_FILE) { toast(`${f.name} is over 50 MB. Trim the video or use a screenshot.`, true); continue; }
        let tag = '';
        const video = /^video\//.test(f.type);
        if (mustScan(r) && video) {
          const want = seasonNumber(r.label);
          let x = null;
          try { x = await (await import('./scan.js')).scanVideo(f, want, (i, n) => { status.textContent = `Reading video… frame ${i} of ${n}`; }); }
          catch { x = null; }
          if (x?.ok) tag = scanTag(x) + '--';
          else if (x && x.season != null && x.season !== want) { if (!staff) { toast(`${f.name}: not accepted. The video shows Season ${two(x.season)}, not Season ${two(want)}.`, true); continue; } toast(`${f.name}: shows Season ${two(x.season)}. Uploaded without a reading.`, true); }
          else { tag = 'photo--'; toast(`${f.name}: the site couldn’t read this video, so it’s attached for staff to check by hand. Type your W/L and K/D.`, true); }
        } else if (mustScan(r) && /^image\//.test(f.type)) {
          status.textContent = 'Reading screenshot… (first time can take a few seconds)';
          const want = seasonNumber(r.label);
          let x;
          try { x = await (await import('./scan.js')).scanFile(f); }
          catch { x = null; }
          const wrong = x && x.season != null && x.season !== want;
          const why = !x ? 'The screenshot reader didn’t load. Check your connection and try again.'
            : wrong ? `This screenshot shows Season ${two(x.season)}. Open the Season ${two(want)} tab and take it again.`
            : x.problems.join(' ');
          if (x && !wrong && !x.lifetime && !x.ok && x.photo) {
            // A phone photo of the screen the site couldn't read: keep it for staff to check by hand.
            tag = 'photo--';
            toast(`${f.name}: looks like a photo of the screen and the site couldn’t read all of it, so it’s attached for staff to check by hand. Type your W/L and K/D. (A real screenshot is faster.)`, true);
          } else if (!x || wrong || !x.ok) {
            if (!staff) { toast(`${f.name}: not accepted. ${why}`, true); continue; }
            toast(`${f.name}: couldn’t confirm it (${why}) Uploaded without a reading.`, true);
          } else tag = scanTag(x) + '--';
        }
        status.textContent = 'Uploading…';
        const safe = f.name.replace(/[^\w.-]+/g, '_').slice(-80) || 'file';
        const { error } = await sb.storage.from('evidence').upload(`${m.league_id}/${m.id}/${Date.now()}--season-${r.id}--${tag}${safe}`, f, { contentType: f.type || undefined, upsert: false });
        if (error) toast(uploadError(f, error), true); else left--;
      }
      await loadFiles().catch(e => toast(e.message, true));
      filesBox?.reload?.(); drawSeasons();
    };
    return el('span', {}, status, ' ', input, el('label', { for: 'sp-' + r.id, class: 'btn ghost', style: 'display:inline-flex;padding:2px 8px' }, mustScan(r) ? (x ? 'Replace screenshot' : 'Attach Combat Record screenshot') : 'Attach screenshot'));
  };
  const titleOpts = Object.values(S.titles).sort((a, b) => b.sort - a.sort).map(t => [t.id, t.id.toUpperCase()]);
  const drawSeasons = () => {
    seasonBox.replaceChildren(...m.rows.map((r, i) => {
      applyScan(r);
      const lock = locked(r), fixed = lock && !!scanned(r);
      r._badge = el('span', { class: 'badge' });
      const note = el('span');
      const setStamp = () => {
        const changed = r._orig !== JSON.stringify([r.title_id, r.label, r.peak_rank, r.wins, r.losses, r.kd ?? null, r.evidence_url]);
        note.textContent = r.verified_by && r.verified && !changed ? `Verified by ${staff ? nameOf(r.verified_by) : 'staff'} · ${fmt(r.verified_at)}`
          : r.verified ? (staff ? 'Will be stamped as verified by you when saved' : 'Changing this season clears its verification')
          : staff ? 'Not verified' : 'Staff will verify this';
        note.className = r.verified || !staff ? 'muted' : 'warn';
      };
      setStamp();
      const on = (k, f = v => v) => e => { r[k] = f(e.target.type === 'checkbox' ? e.target.checked : e.target.value); dirty(); setStamp(); refresh(); };
      return el('div', { class: 'season' },
        el('label', {}, 'Title & season', el('div', { style: 'display:flex;gap:6px;margin-top:4px' },
          el('select', { 'aria-label': 'Title', style: 'width:auto;flex:none', value: r.title_id, disabled: fixed, onchange: e => { r.title_id = e.target.value; if (!ranksOf(r.title_id).includes(r.peak_rank)) r.peak_rank = 'Unknown'; dirty(); drawSeasons(); } }, opts(titleOpts, r.title_id)),
          el('input', { value: r.label, maxlength: 32, placeholder: 'S1', 'aria-label': 'Season', disabled: fixed, oninput: on('label'), onchange: () => drawSeasons() }))),
        el('label', { class: 'rk' }, 'Peak rank', el('select', { value: r.peak_rank, onchange: on('peak_rank') }, opts(ranksOf(r.title_id), r.peak_rank))),
        el('label', {}, 'Wins', el('input', { type: 'number', min: 0, step: 1, inputmode: 'numeric', value: r.wins ?? '', disabled: lock, placeholder: lock ? 'From screenshot' : null, oninput: on('wins', intOrNull) })),
        el('label', {}, 'Losses', el('input', { type: 'number', min: 0, step: 1, inputmode: 'numeric', value: r.losses ?? '', disabled: lock, placeholder: lock ? 'From screenshot' : null, oninput: on('losses', intOrNull) })),
        el('label', {}, 'Overall K/D', el('input', { type: 'number', min: 0, max: 20, step: 0.01, inputmode: 'decimal', placeholder: lock ? 'From screenshot' : '1.05', value: r.kd ?? '', disabled: lock, oninput: on('kd', v => v === '' ? null : Number(v)) })),
        el('button', { class: 'rm', 'aria-label': 'Remove season ' + (i + 1), onclick: () => { if (!r.id && !r.label && r.wins == null || confirm('Remove this season?')) { if (r.id) m.removed.push(r.id); m.rows.splice(i, 1); dirty(); drawSeasons(); } } }, '× Remove'),
        el('div', { class: 'wide' }, el('small', { class: 'muted', style: 'display:block' }, mustScan(r) ? 'Combat Record screenshot (required, read by the site)' : 'Screenshot (required)'), seasonProof(r)),
        staff ? el('label', { class: 'vcell' }, el('input', { type: 'checkbox', checked: r.verified, onchange: e => {
          if (e.target.checked && !proven(r)) { e.target.checked = false; toast(`Attach a screenshot to ${r.label.trim() || 'this season'} before ticking Verified.`, true); return; }
          if (e.target.checked && vodMissing(r)) { e.target.checked = false; toast(`${r.label.trim() || 'This season'} needs a VOD link (${VOD_HOSTS}) before you can tick Verified. Watch it first.`, true); return; }
          on('verified')(e);
        } }), 'Verified') : el('span'),
        el('div', { class: 'stamp' }, r._badge, ' ', note));
    }));
    const named = m.rows.filter(r => !blank(r) || r.label.trim());
    linksBox.replaceChildren(...(named.length ? named.map((r, i) => {
      const hint = el('small', { class: 'muted', style: 'display:block' });
      const setHint = () => {
        const ok = isVodUrl(r.evidence_url);
        hint.textContent = !settings.vodRequired ? '' : ok ? 'VOD link added' : r.evidence_url ? `Not a ${VOD_HOSTS} video link` : 'VOD link required';
        hint.className = settings.vodRequired && !ok ? 'warn small' : 'muted small';
      };
      setHint();
      return el('label', { style: 'margin-top:8px' }, r.label.trim() ? seasonName(r, checkTitle) : `Season row ${i + 1}`,
        el('input', { type: 'url', value: r.evidence_url, placeholder: settings.vodRequired ? 'https://www.twitch.tv/videos/…  or  https://youtu.be/…' : 'https://', maxlength: 500,
          oninput: e => { r.evidence_url = e.target.value.trim(); dirty(); setHint(); refresh(); } }), hint);
    }) : [el('p', { class: 'muted small' }, 'Add a season first.')]));
    refresh();
  };

  async function save() {
    m.player_tag = m.player_tag.trim();
    if (staff && !m.player_tag) throw new Error('Add the player’s Activision ID first.');
    for (const k of ['cmgUrl', 'faceitUrl']) if (m.extras[k] && !/^https:\/\/\S+$/i.test(m.extras[k])) throw new Error('Profile links must start with https://');
    for (const k of ['cmgLifetime', 'cmgTitle', 'proTitle', 'proLifetime']) if (m.extras[k] != null && !(Number.isFinite(m.extras[k]) && m.extras[k] >= 0)) throw new Error('Earnings and Pro Points must be 0 or more.');
    // Empty season rows are dropped; every other row needs a name.
    if (m.rows.some(blank)) {
      for (const r of m.rows) if (blank(r) && r.id) m.removed.push(r.id);
      m.rows = m.rows.filter(r => !blank(r));
      drawSeasons();
    }
    const unnamed = m.rows.findIndex(r => !r.label.trim());
    if (unnamed >= 0) throw new Error(`Season row ${unnamed + 1} needs a name, e.g. S2.`);
    if (staff) for (const r of m.rows) if (r.verified && !proven(r)) throw new Error(`${r.label.trim()} is ticked Verified but has no screenshot.`);
    if (staff) for (const r of m.rows) if (r.verified && vodMissing(r)) throw new Error(`${r.label.trim()} is ticked Verified but has no VOD link.`);
    for (const r of m.rows) {
      if (r.evidence_url && !/^https:\/\/\S+$/i.test(r.evidence_url)) throw new Error(`Proof link for ${r.label || 'a season'} must start with https://`);
      for (const k of ['wins', 'losses']) if (r[k] != null && !(Number.isInteger(r[k]) && r[k] >= 0)) throw new Error(`${k} for ${r.label || 'a season'} must be a whole number.`);
      if (r.kd != null && !(Number.isFinite(r.kd) && r.kd >= 0 && r.kd <= 20)) throw new Error(`K/D for ${r.label || 'a season'} must be between 0 and 20.`);
    }
    if (staff) {
      if (!m.id) {
        const pid = must(await sb.rpc('staff_player', { p_league: S.league, p_activision: m.player_tag }));
        m.id = must(await sb.from('checks').insert({ league_id: S.league, title_id: checkTitle, player_id: pid, requested_group: m.requested_group, notes: m.notes, extras: m.extras, extras_verified: m.extrasVerified }).select('id').single()).id;
      } else must(await sb.from('checks').update({ requested_group: m.requested_group, notes: m.notes, extras: m.extras, extras_verified: m.extrasVerified }).eq('id', m.id));
    } else {
      must(await sb.rpc('player_update', { p_check: m.id, p_group: m.requested_group, p_extras: m.extras }));
    }
    if (m.removed.length) { must(await sb.from('check_seasons').delete().in('id', m.removed)); m.removed = []; }
    for (const [i, r] of m.rows.entries()) {
      const p = { position: i, title_id: r.title_id, label: r.label.trim(), peak_rank: r.peak_rank, wins: r.wins, losses: r.losses, kd: r.kd ?? null, evidence_url: r.evidence_url || null, verified: staff ? r.verified : !!r.verified };
      if (r.id) must(await sb.from('check_seasons').update(p).eq('id', r.id));
      else r.id = must(await sb.from('check_seasons').insert({ check_id: m.id, ...p }).select('id').single()).id;
    }
    S.dirty = false;
    return m.id;
  }
  const reopenAt = id => { if (location.hash === '#check-' + id) route(); else location.hash = '#check-' + id; };

  const saveBtn = el('button', { class: 'ghost' }, 'Save draft');
  saveBtn.onclick = () => busy(saveBtn, async () => { const id = await save(); toast('Saved.'); reopenAt(id); });
  const actions = []; let declCard = null;
  if (staff) {
    const submitBtn = el('button', {}, 'Submit for screening');
    submitBtn.onclick = () => busy(submitBtn, async () => {
      if (!confirm('Submit this check? Seasons lock until an admin reopens it.')) return;
      const id = await save();
      const r = await api('submit', { check_id: id });
      toast(r.check.status === 'passed' ? 'Submitted: passed screening.' : 'Submitted: sent to admin sign-off.');
      reopenAt(id);
    });
    actions.push(submitBtn, saveBtn);
    if (check?.status === 'awaiting_staff' && check.source === 'player') {
      // Send back: staff pick pre-worded findings (per season or for the whole submission); no free text.
      const picked = [];
      const seasonRows = () => m.rows.filter(r => r.id && !blank(r));
      const forMsg = () => seasonRows().map(r => ({ id: r.id, title_id: r.title_id, label: r.label }));
      const seasonSel = el('select', { 'aria-label': 'Season', style: 'width:auto' });
      const reasonSel = el('select', { 'aria-label': 'Finding', style: 'flex:1;min-width:220px' });
      const chosen = el('ul', { class: 'flags' });
      const backPreview = el('p', { class: 'small muted', style: 'white-space:pre-line' });
      const fillReasons = () => reasonSel.replaceChildren(el('option', { value: '' }, 'Choose a finding…'),
        ...SEND_BACK.filter(x => !!x.season === !!seasonSel.value).map(x => el('option', { value: x.key }, x.text)));
      seasonSel.replaceChildren(el('option', { value: '' }, 'Whole submission'), ...seasonRows().map(r => el('option', { value: r.id }, seasonName(r, checkTitle))));
      seasonSel.onchange = fillReasons;
      const drawBack = () => {
        chosen.replaceChildren(...picked.map((p, i) => {
          const d = SEND_BACK.find(x => x.key === p.key), r = m.rows.find(x => x.id === p.season);
          return el('li', {}, (r ? seasonName(r, checkTitle) + ': ' : '') + d.text, ' ',
            el('button', { class: 'ghost', 'aria-label': 'Remove this finding', onclick: () => { picked.splice(i, 1); drawBack(); } }, 'Remove'));
        }));
        const text = sendBackMessage(picked, forMsg(), checkTitle);
        backPreview.textContent = text ? `The player will see:\n${text}\n\n${text.length} of 500 characters` : 'Add at least one finding. The player sees only the findings you pick.';
        backPreview.className = 'small ' + (text && text.length > 500 ? 'bad' : 'muted');
      };
      const addBtn = el('button', { class: 'ghost', onclick: () => {
        if (!reasonSel.value) { toast('Choose a finding first.', true); return; }
        if (!picked.some(p => p.key === reasonSel.value && (p.season || '') === seasonSel.value)) picked.push({ key: reasonSel.value, season: seasonSel.value || null });
        reasonSel.value = ''; drawBack();
      } }, 'Add finding');
      fillReasons(); drawBack();
      const back = el('button', { class: 'ghost' }, 'Send back to player');
      back.onclick = () => busy(back, async () => {
        const text = sendBackMessage(picked, forMsg(), checkTitle);
        if (!text) throw new Error('Add at least one finding for the player to fix.');
        if (text.length > 500) throw new Error('Too many findings for one message. Remove some; you can send it back again later.');
        await save(); await api('return', { check_id: m.id, reasons: picked }); toast('Sent back to the player.'); location.hash = '#checks';
      });
      actions.push(el('div', { style: 'flex-basis:100%' },
        el('h3', {}, 'Send back to player'),
        el('p', { class: 'small muted' }, 'Pick a season (or Whole submission), then the finding, then Add finding. Repeat for each problem. Players only see these pre-written findings.'),
        el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;align-items:center' }, seasonSel, reasonSel, addBtn),
        chosen, backPreview), back);
    }
    if (m.id && check?.source === 'staff') {
      const delBtn = el('button', { class: 'danger' }, 'Delete draft');
      delBtn.onclick = () => busy(delBtn, async () => {
        if (!confirm('Delete this draft and its seasons?')) return;
        must(await sb.from('checks').delete().eq('id', m.id)); S.dirty = false; toast('Draft deleted.'); location.hash = '#checks';
      });
      actions.push(delBtn);
    }
  } else {
    const agree = el('input', { type: 'checkbox' });
    declCard = card('Declaration',
      el('p', { class: 'small' }, DECLARATION.text),
      el('label', { style: 'display:flex;align-items:center;gap:8px;color:var(--ink)' }, agree, `I agree. Stamp this submission as agreed by ${S.name} (${m.player_tag}).`));
    const sendBtn = el('button', {}, 'Send to staff');
    sendBtn.onclick = () => busy(sendBtn, async () => {
      const rows = m.rows.filter(r => !blank(r));
      if (!rows.length && !m.extras.noHistory) throw new Error('Add at least one season, or tick “I have no ranked history to show”.');
      for (const [i, r] of rows.entries()) {
        const gaps = seasonGaps(toInput(r), null, settings);
        if (gaps.length) throw new Error(`${r.label.trim() || 'Season row ' + (i + 1)}: add ${gaps.join(', ')}.${!r.id && gaps.includes('a screenshot') ? ' Save the draft first to attach a screenshot.' : ''}`);
      }
      const scanMiss = scanGaps(scanRows(), m.files, settings, checkTitle, m.extras);
      if (scanMiss.length) throw new Error(scanMiss[0]);
      if (!agree.checked) throw new Error('Tick the box to agree to the declaration before sending.');
      const warned = [...checklist(m.requested_group).filter(i => !i.ok), ...photoManual(scanRows(), m.files, settings, checkTitle).map(text => ({ text }))];
      if (warned.length && !confirm(`Your checklist still shows ${warned.length} problem${warned.length === 1 ? '' : 's'}:\n\n${warned.map(w => '• ' + w.text).join('\n')}\n\nStaff will see that you were warned. Send anyway?`)) return;
      if (!confirm('Send to staff? You can’t edit it after this unless staff send it back.')) return;
      const id = await save(); await api('player_send', { check_id: id, agree: true }); toast('Sent to staff.'); reopenAt(id);
    });
    const delBtn = el('button', { class: 'danger' }, 'Delete');
    delBtn.onclick = () => busy(delBtn, async () => {
      if (!confirm('Delete this submission?')) return;
      must(await sb.rpc('player_delete_check', { p_check: m.id })); S.dirty = false; toast('Deleted.'); location.hash = '#mine';
    });
    actions.push(sendBtn, saveBtn, delBtn);
  }

  const banner = check?.player_message && (check.status === 'player_draft' || (staff && check.status === 'awaiting_staff'))
    ? el('p', { class: 'warn', style: 'white-space:pre-line' }, (staff ? 'Last message to player:\n' : 'Staff asked for changes:\n'), check.player_message)
    : check?.decision_note && check.status === 'draft' ? el('p', { class: 'warn small' }, `Reopened by an admin: ${check.decision_note}`) : null;

  const playerField = staff && !m.id
    ? el('label', {}, 'Player / Activision ID', el('input', { value: m.player_tag, maxlength: 64, placeholder: 'Player#1234567', autocomplete: 'off',
        oninput: e => { m.player_tag = e.target.value; dirty(); refresh(); },
        onchange: async e => {
          const found = (must(await sb.rpc('lookup_player', { p_league: S.league, p_activision: e.target.value })) || [])[0];
          dupNote.replaceChildren(...(found ? [`Known player: ${found.activision_id} has ${found.checks} check${found.checks === 1 ? '' : 's'} here. `, el('a', { href: '#player-' + found.player_id }, 'View profile')] : []));
        } }), dupNote)
    : el('div', {}, el('small', { class: 'muted' }, staff ? 'Player' : 'Submitting as'), el('div', { class: 'metric' }, m.player_tag),
        staff && check?.player_id ? el('a', { class: 'small', href: '#player-' + check.player_id }, 'View player profile') : null);

  const decls = settings.declarations || [];
  const setX = (k, v) => { if (v === '' || v == null || v === false) delete m.extras[k]; else m.extras[k] = v; dirty(); refresh(); };
  const numIn = k => el('input', { type: 'number', min: 0, step: 1, inputmode: 'numeric', value: m.extras[k] ?? '', oninput: e => setX(k, e.target.value === '' ? null : Number(e.target.value)) });
  const urlIn = k => el('input', { type: 'url', placeholder: 'https://', maxlength: 300, value: m.extras[k] || '', oninput: e => setX(k, e.target.value.trim()) });
  const row = 'display:flex;align-items:center;gap:8px;color:var(--ink)';
  const detailsCard = card('Player details',
    el('p', { class: 'muted small' }, staff ? 'Check these against the player’s CMG and FACEIT profiles, then tick Verified. Your name is stamped on it.' : 'Fill in what applies to you. Staff check these against your profiles; wrong answers can get you removed.'),
    el('label', { style: row }, el('input', { type: 'checkbox', checked: !!m.extras.noHistory, onchange: e => setX('noHistory', e.target.checked) }), staff ? 'Player has no ranked history' : 'I have no ranked history to show'),
    el('div', { class: 'grid', style: 'margin-top:8px' },
      el('label', {}, 'CMG profile link', urlIn('cmgUrl')),
      el('label', {}, 'CMG earnings, lifetime ($)', numIn('cmgLifetime')),
      el('label', {}, 'CMG earnings, current title ($)', numIn('cmgTitle')),
      el('label', {}, 'FACEIT profile link', urlIn('faceitUrl')),
      el('label', {}, 'Pro Points, current title', numIn('proTitle')),
      el('label', {}, 'Pro Points, lifetime', numIn('proLifetime'))),
    el('label', { style: 'margin-top:12px' }, 'Other Activision accounts (blank if none)', el('input', { maxlength: 200, value: m.extras.otherAccounts || '', oninput: e => setX('otherAccounts', e.target.value.trim()) })),
    decls.length ? el('div', { class: 'grid', style: 'margin-top:12px' }, decls.map(d => el('label', {}, d.label + '?',
      el('select', { value: m.extras.decl?.[d.key] === true ? 'yes' : m.extras.decl?.[d.key] === false ? 'no' : '', onchange: e => {
        const next = { ...(m.extras.decl || {}) };
        if (e.target.value === '') delete next[d.key]; else next[d.key] = e.target.value === 'yes';
        setX('decl', Object.keys(next).length ? next : null);
      } }, el('option', { value: '' }, 'Choose'), el('option', { value: 'no' }, 'No'), el('option', { value: 'yes' }, 'Yes'))))) : null,
    staff ? el('label', { style: row + ';margin-top:12px' }, el('input', { type: 'checkbox', checked: m.extrasVerified, onchange: e => { m.extrasVerified = e.target.checked; dirty(); refresh(); } }), 'Verified these details ', stampExtras) : null);
  const reqCard = card(null, reqTitle, reqBox);
  const help = staff ? null : card('Before you send',
    el('ul', { class: 'flags' },
      el('li', {}, `List every ranked season you played in ${titleName(checkTitle)}, plus earlier titles if the league asks for them.`),
      el('li', {}, 'Enter your highest rank reached that season (peak), not where you ended.'),
      el('li', {}, 'Every season needs a name (e.g. S2), your peak rank, wins and losses, and a screenshot before you can send.'),
      el('li', {}, 'Save the draft, then use Attach screenshot on each season. Use the original, full-screen screenshot. For Combat Record seasons the site reads it and fills in your W/L and K/D.'),
      settings.vodRequired
        ? el('li', {}, el('b', {}, 'VOD rank check required: '), `for every season, add a link to one continuous video (${VOD_HOSTS}, public or unlisted). Start on your profile with your Activision ID showing, then open each season’s rank and Combat Record. No cuts or edits.`)
        : el('li', {}, 'Optional: add a Twitch / YouTube / Discord link under Extra proof links. Staff use it to double-check anything that looks off.'),
      el('li', {}, 'No ranked history? Tick “I have no ranked history to show” under Player details and send with no seasons.'),
      el('li', {}, 'Staff check everything against the proof. Missing or unclear proof slows your placement.')));

  page(staff ? (m.id ? 'checks' : 'new') : 'mine',
    el('h1', {}, staff ? (m.id ? (check.source === 'player' ? 'Player submission' : 'Draft check') : 'New check') : 'Your submission'),
    el('p', { class: 'muted small' }, `${league()?.name} · ${titleName(checkTitle)}`, m.id ? ` · started ${fmt(check.created_at)}` : '', staff && check?.status ? ' · ' + STATUS[check.status] : ''),
    banner,
    staff && check?.extras?.sent ? card(null, sentBlock(check.extras, true)) : null,
    el('div', { class: staff ? 'layout' : '' },
      el('div', { class: 'col' },
        card(null,
          el('div', { class: 'grid' }, playerField,
            el('label', {}, 'Requested division', el('select', { value: m.requested_group, onchange: e => { m.requested_group = e.target.value; dirty(); refresh(); } }, opts(['C', 'B', 'A'].map(g => [g, dn(g, settings)]), m.requested_group)))),
          staff ? el('label', { style: 'margin-top:12px' }, 'Staff notes (players never see these)', el('textarea', { maxlength: 2000, value: m.notes, oninput: e => { m.notes = e.target.value; dirty(); } })) : null),
        reqCard, help, detailsCard,
        card('Seasons',
          staff ? el('p', { class: 'muted small' }, `Tick Verified only after checking the proof yourself; your name is stamped on it. Counting: ${(settings.countTitles?.length ? settings.countTitles : [checkTitle]).map(t => t.toUpperCase()).join(', ')}. Review-only: ${(settings.reviewOnly || []).join(', ') || 'none'}.`) : null,
          seasonBox,
          el('div', { class: 'actions' }, el('button', { class: 'ghost', onclick: () => { m.rows.push(blankRow(checkTitle)); dirty(); drawSeasons(); } }, 'Add season'))),
        card('Screenshots & video',
          m.id ? (filesBox = filesBlock({ id: m.id, league_id: m.league_id }, true, { seasons: () => m.rows.filter(r => r.id && r.label.trim()).map(r => [r.id, seasonName(r, checkTitle)]), taggable: () => m.rows.filter(r => r.id && r.label.trim() && !locked(r)).map(r => [r.id, seasonName(r, checkTitle)]), onChange: async () => { await loadFiles(); drawSeasons(); } })) : el('p', { class: 'muted' }, 'Save first, then attach screenshots or phone recordings.')),
        settings.vodRequired
          ? card('VOD links (required)',
              el('p', { class: 'muted small' }, staff
                ? 'Watch each VOD before ticking Verified. Check: one continuous take, Activision ID shown on the profile, and this season’s rank, W/L and K/D match what’s entered.'
                : `Required for every season: a link to your video on ${VOD_HOSTS} (public or unlisted). One take, no cuts: start on your profile with your Activision ID showing, then each season’s rank and Combat Record. One video can cover every season; paste the same link on each.`),
              linksBox)
          : card('Extra proof links (optional)',
              el('p', { class: 'muted small' }, staff ? 'Links don’t count as proof. Use them to double-check a season that looks off.' : 'Optional. A Twitch clip, YouTube video or Discord message for any season. Staff use these to double-check; your screenshots are still required.'),
              linksBox),
        staff ? null : card('Your checklist', checklistBox), declCard,
        el('div', { class: 'actions' }, actions)),
      staff ? el('aside', { class: 'card' }, preview) : null));
  drawSeasons();
  loadFiles().then(drawSeasons).catch(e => toast(e.message, true));
}

// ---------- evidence files ----------
function filesBlock(c, editable, hooks = {}) {
  const box = el('div'), grid = el('div', { class: 'files' }), prefix = `${c.league_id}/${c.id}`;
  const load = async () => {
    const files = (must(await sb.storage.from('evidence').list(prefix, { limit: 100, sortBy: { column: 'created_at', order: 'asc' } })) || []).filter(f => f.id);
    if (!files.length) { grid.replaceChildren(el('p', { class: 'muted small' }, 'No files attached.')); return; }
    const urls = must(await sb.storage.from('evidence').createSignedUrls(files.map(f => `${prefix}/${f.name}`), 3600)) || [];
    grid.replaceChildren(...files.map((f, i) => {
      const url = urls[i]?.signedUrl, img = /\.(png|jpe?g|webp|gif)$/i.test(f.name);
      const shown = fileLabel(f.name), tag = seasonOfFile(f.name);
      const seasonList = hooks.seasons ? hooks.seasons() : [], tagList = hooks.taggable ? hooks.taggable() : seasonList, read = scanOfFile(f.name);
      const tagName = tag ? (seasonList.find(s => s[0] === tag)?.[1] || 'a season') : null;
      return el('div', { class: 'file' },
        el('a', { href: url || '#', target: '_blank', rel: 'noopener' }, img && url ? el('img', { src: url, alt: shown, loading: 'lazy' }) : el('div', { class: 'ph' }, /\.(mp4|mov|webm)$/i.test(f.name) ? '▶ Video' : 'File')),
        el('div', { class: 'meta' }, el('span', { title: shown }, shown),
          tagName ? el('span', { class: 'small muted' }, 'Proof for ' + tagName) : null,
          read ? el('span', { class: 'small good' }, 'Read by RankVerify: ' + scanLine(read)) : /--photo--/.test(f.name) ? el('span', { class: 'small warn' }, 'Photo/video, not read: check by hand') : null,
          editable && !tag && tagList.length ? el('select', { 'aria-label': 'Use as proof for a season', style: 'width:auto', onchange: async e => {
            const sid = e.target.value; if (!sid) return;
            try {
              must(await sb.storage.from('evidence').copy(`${prefix}/${f.name}`, `${prefix}/${Date.now()}--season-${sid}--${shown}`));
              must(await sb.storage.from('evidence').remove([`${prefix}/${f.name}`]));
              await load(); await hooks.onChange?.();
            } catch (err) { toast(err.message, true); }
          } }, el('option', { value: '' }, 'Proof for…'), tagList.map(([id, nm]) => el('option', { value: id }, nm))) : null,
          editable ? el('button', { class: 'ghost', 'aria-label': 'Delete ' + shown, onclick: async () => {
            if (!confirm('Delete ' + shown + '?')) return;
            try { must(await sb.storage.from('evidence').remove([`${prefix}/${f.name}`])); await load(); await hooks.onChange?.(); } catch (e) { toast(e.message, true); }
          } }, 'Delete') : null));
    }));
  };
  if (editable) {
    const input = el('input', { type: 'file', accept: 'image/*,video/*', multiple: true, class: 'vh', id: 'up-' + c.id });
    const label = el('label', { for: 'up-' + c.id, class: 'btn ghost', style: 'display:inline-flex' }, 'Add screenshots or video');
    const status = el('span', { class: 'small muted' });
    input.onchange = async () => {
      const list = [...input.files]; input.value = '';
      let left = await filesLeft(prefix);
      for (const [i, f] of list.entries()) {
        if (left <= 0) { toast(`This submission already has ${MAX_FILES} files. Delete some, or use a Twitch/YouTube link.`, true); break; }
        if (f.size > MAX_FILE) { toast(`${f.name} is over 50 MB. Trim the video or share a link instead.`, true); continue; }
        status.textContent = `Uploading ${i + 1} of ${list.length}…`;
        const safe = f.name.replace(/[^\w.-]+/g, '_').slice(-80) || 'file';
        const { error } = await sb.storage.from('evidence').upload(`${prefix}/${Date.now()}-${safe}`, f, { contentType: f.type || undefined, upsert: false });
        if (error) toast(uploadError(f, error), true); else left--;
      }
      status.textContent = '';
      await load().catch(e => toast(e.message, true));
      await hooks.onChange?.();
    };
    box.append(el('div', { class: 'actions', style: 'margin-top:0;align-items:center' }, input, label, status));
  }
  box.append(grid);
  box.reload = () => load().catch(e => toast(e.message, true));
  load().catch(e => grid.replaceChildren(el('p', { class: 'bad small' }, e.message)));
  return box;
}

// Screenshot status for one season in the read-only tables. files: names in the check's evidence folder (null = not loaded).
function shotCell(s, files) {
  if (!files) return el('span', { class: 'muted' }, '…');
  const mine = files.filter(n => seasonOfFile(n) === s.id);
  const x = scanFor(s, files);
  if (x) return el('span', { class: 'good' }, 'Read ✓');
  if (photoFor(s, files)) return el('span', { class: 'warn' }, 'Photo, not read');
  return mine.length ? el('span', {}, `${mine.length} attached`) : el('span', { class: 'warn' }, 'None');
}
const evidenceNames = async c => (must(await sb.storage.from('evidence').list(`${c.league_id}/${c.id}`, { limit: 1000 })) || []).filter(f => f.id).map(f => f.name);

// ---------- staff check view ----------
async function viewCheck(id) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return viewList();
  const c = must(await sb.from('checks').select('*').eq('id', id).maybeSingle());
  if (!c) return page('checks', el('p', { class: 'muted' }, 'Check not found, or you don’t have access to its league.'));
  if (c.league_id !== S.league && S.leagues.some(l => l.id === c.league_id)) { await switchLeague(c.league_id); renderBar(); }
  const seasons = must(await sb.from('check_seasons').select('*').eq('check_id', id).order('position')) || [];
  if (c.status === 'draft' || c.status === 'awaiting_staff') return viewEditor(c, seasons, 'staff');
  return viewDetail(c, seasons);
}

function seasonTable(seasons, settings, checkTitle, staffView, files) {
  return el('div', { class: 'scroll' }, el('table', {},
    el('thead', {}, el('tr', {}, ['Season', 'Policy', 'Peak', 'W–L', 'K/D', 'Screenshot', settings?.vodRequired ? 'VOD' : 'Extra link', 'Verified'].map(h => el('th', {}, h)))),
    el('tbody', {}, seasons.map(s => {
      const pol = seasonPolicy({ title: s.title_id, label: s.label }, settings, checkTitle);
      return el('tr', {},
        el('td', {}, seasonName(s, checkTitle)),
        el('td', {}, el('span', { class: 'badge' + (pol !== 'Count' ? ' rev' : '') }, pol)),
        el('td', {}, s.peak_rank),
        el('td', {}, `${s.wins ?? '?'}–${s.losses ?? '?'}`),
        el('td', {}, s.kd != null ? Number(s.kd).toFixed(2) : '—'),
        el('td', {}, shotCell(s, files)),
        el('td', {}, s.evidence_url ? el('a', { href: s.evidence_url, target: '_blank', rel: 'noopener noreferrer' }, settings?.vodRequired ? 'Watch VOD' : 'Open') : el('span', { class: settings?.vodRequired ? 'warn' : 'muted' }, settings?.vodRequired ? 'Missing' : '—')),
        el('td', {}, s.verified ? (staffView ? el('span', {}, nameOf(s.verified_by), el('br'), el('span', { class: 'small muted' }, fmt(s.verified_at))) : '✓') : el('span', { class: 'warn' }, 'No')));
    }))));
}

function detailsTable(x, settings, c, staffView) {
  x = x || {};
  const link = u => u && /^https:\/\//i.test(u) ? el('a', { href: u, target: '_blank', rel: 'noopener noreferrer' }, 'Open profile') : el('span', { class: 'muted' }, u ? u : 'Not given');
  const val = v => v == null || v === '' ? el('span', { class: 'muted' }, 'Not given') : String(v);
  const rows = [
    ['No ranked history', x.noHistory ? 'Yes' : 'No'],
    ['CMG profile', link(x.cmgUrl)], ['CMG earnings, lifetime', x.cmgLifetime != null ? '$' + x.cmgLifetime : val(null)], ['CMG earnings, current title', x.cmgTitle != null ? '$' + x.cmgTitle : val(null)],
    ['FACEIT profile', link(x.faceitUrl)], ['Pro Points, current title', val(x.proTitle)], ['Pro Points, lifetime', val(x.proLifetime)],
    ['Other accounts', val(x.otherAccounts)],
    ...(withDefaults(settings).declarations || []).map(d => [d.label + '?', x.decl?.[d.key] === true ? el('strong', { class: 'bad' }, 'Yes') : x.decl?.[d.key] === false ? 'No' : val(null)]),
  ];
  return el('div', {},
    el('table', {}, el('tbody', {}, rows.map(([k, v]) => el('tr', {}, el('th', {}, k), el('td', {}, v))))),
    sentBlock(x, staffView),
    staffView ? el('p', { class: 'small ' + (c.extras_verified ? 'muted' : 'warn') }, c.extras_verified ? `Verified by ${nameOf(c.extras_verified_by)} · ${fmt(c.extras_verified_at)}` : 'Not verified by staff') : null);
}

async function viewDetail(c, seasons) {
  const a = c.assessment;
  const files = await evidenceNames(c).catch(() => null);
  const settings = { ...DEFAULT_SETTINGS, ...(a?.settings || {}) };
  const overrode = a && ((a.decision === 'Ineligible' && c.final_decision === 'Eligible') || (a.decision === 'Preliminary pass' && c.final_decision === 'Ineligible'));
  const verdict = c.status === 'final'
    ? card(null,
        el('p', { class: 'small muted' }, 'Admin decision'),
        el('p', { class: 'verdict ' + decisionTone(c.final_decision) }, `${c.final_decision} — ${dn(c.requested_group, settings)}`),
        c.final_decision === 'Provisional' ? el('p', { class: 'warn' }, `On probation until review on ${c.review_at}.`) : null,
        el('p', { class: 'small muted' }, `Signed off by ${nameOf(c.decided_by)} · ${fmt(c.decided_at)}`),
        overrode ? el('p', { class: 'warn small' }, `Overrode the screening result (${a.decision}).`) : null,
        c.decision_note ? el('p', {}, 'Internal note: “', c.decision_note, '”') : null,
        c.player_message ? el('p', { class: 'small muted' }, 'Message to player: “', c.player_message, '”') : null)
    : null;

  let actions = null;
  if (isAdmin()) {
    const note = el('textarea', { maxlength: 500, placeholder: 'Internal reason (log and Discord post; players don’t see it). Required unless you’re confirming a clean pass or Ineligible result.' });
    const msg = el('textarea', { maxlength: 500, placeholder: c.source === 'player' ? 'Optional message the player will see' : 'Optional' });
    const go = (btn, action, extra) => busy(btn, async () => {
      if (action === 'reopen' && !note.value.trim()) throw new Error('Add a reason for reopening.');
      const clean = c.status !== 'final' && ((a?.decision === 'Preliminary pass' && extra.decision === 'Eligible') || (a?.decision === 'Ineligible' && extra.decision === 'Ineligible'));
      if (action === 'decide' && !clean && !note.value.trim()) throw new Error('Add an internal note explaining this decision. Only a clean pass or a clean Ineligible result can be confirmed without one.');
      await api(action, { check_id: c.id, note: note.value, message: msg.value, ...extra });
      toast(action === 'reopen' ? 'Reopened for changes.' : 'Decision saved.'); route();
    });
    const yes = el('button', {}, 'Approve: Eligible'), no = el('button', { class: 'danger' }, 'Deny: Ineligible'), back = el('button', { class: 'ghost' }, 'Reopen for changes');
    const prov = el('button', { class: 'ghost' }, 'Provisional until'), date = el('input', { type: 'date', 'aria-label': 'Review date', style: 'width:auto', value: new Date(Date.now() + 14 * 864e5).toISOString().slice(0, 10) });
    prov.onclick = () => go(prov, 'decide', { decision: 'Provisional', review_at: date.value });
    yes.onclick = () => go(yes, 'decide', { decision: 'Eligible' });
    no.onclick = () => go(no, 'decide', { decision: 'Ineligible' });
    back.onclick = () => go(back, 'reopen', {});
    actions = card(c.final_decision === 'Provisional' ? 'Provisional review' : c.status === 'final' ? 'Change this decision' : 'Admin sign-off',
      el('label', {}, 'Internal note', note),
      c.source === 'player' ? el('label', { style: 'margin-top:10px' }, 'Message to player', msg) : null,
      el('div', { class: 'actions' }, c.status !== 'final' || c.final_decision === 'Provisional' ? [yes, el('span', { style: 'display:inline-flex;gap:6px' }, prov, date), no] : null, back),
      c.status === 'final' ? el('p', { class: 'small muted' }, 'Reopening returns it to staff as a draft so evidence can be fixed and resubmitted.') : null);
  }

  const history = card('History', el('p', { class: 'muted small' }, 'Loading…'));
  page('checks',
    el('h1', {}, c.player_tag),
    el('p', {}, el('span', { class: 'badge ' + c.status }, STATUS[c.status]), ' ',
      el('span', { class: 'muted small' }, `${titleName(c.title_id)} · ${dn(c.requested_group, settings)} requested · ${c.source === 'player' ? 'player submission' : 'staff check'} · `),
      el('a', { class: 'small', href: '#player-' + c.player_id }, 'Player profile')),
    el('div', { class: 'layout' },
      el('div', { class: 'col' },
        verdict, actions,
        card('Seasons', seasonTable(seasons, settings, c.title_id, true, files),
          c.notes ? el('p', { class: 'small' }, el('strong', {}, 'Staff notes: '), c.notes) : null),
        card('Player details', detailsTable(c.extras, settings, c, true)),
        card('Screenshots & video', filesBlock(c, isAdmin(), { seasons: () => seasons.filter(s => s.label).map(s => [s.id, seasonName(s, c.title_id)]) })),
        history),
      el('aside', { class: 'card' }, a
        ? assessmentPanel({ ...a, minS: settings.minS }, c.requested_group, 'Official screening', `Screened by ${nameOf(c.submitted_by)} · ${fmt(c.submitted_at)}`, settings)
        : el('p', { class: 'muted' }, 'No screening recorded.'))));

  const items = isAdmin()
    ? (must(await sb.from('audit_log').select('*').eq('check_id', c.id).order('at')) || []).map(x => [x.at, nameOf(x.actor), describe(x)])
    : [[c.created_at, c.source === 'player' ? 'Player' : nameOf(c.created_by), 'started the check'], c.submitted_at && [c.submitted_at, nameOf(c.submitted_by), `screened (${a?.decision})`], c.decided_at && [c.decided_at, nameOf(c.decided_by), `signed off: ${c.final_decision}`]].filter(Boolean);
  history.replaceChildren(el('h2', { style: 'margin-top:0' }, 'History'),
    el('ul', { class: 'timeline' }, items.map(([at, who, what]) => el('li', {}, el('time', {}, fmt(at)), el('strong', {}, who), ' ', what))));
}

// ---------- player portal ----------
function viewProfile() {
  const input = el('input', { value: S.me?.activision_id || '', maxlength: 64, placeholder: 'Name#1234567', autocomplete: 'off' });
  const btn = el('button', {}, S.me ? 'Update Activision ID' : 'Save Activision ID');
  btn.onclick = () => busy(btn, async () => {
    if (S.me && input.value.trim() === S.me.activision_id) return;
    if (S.me && !confirm('Change your Activision ID? Your old ID stays on your record so your history carries over.')) return;
    must(await sb.rpc('player_register', { p_activision: input.value }));
    S.me = (must(await sb.rpc('my_player')) || [])[0] || null;
    toast('Saved.'); location.hash = '#mine'; route();
  });
  page('profile', el('h1', {}, 'My profile'),
    card(null,
      el('p', { class: 'muted' }, S.me ? 'This is the Activision ID staff will check your proof against.' : 'First, add your Activision ID exactly as it appears in game (including the # and numbers). Staff check your screenshots against it.'),
      el('label', {}, 'Activision ID', input),
      el('div', { class: 'actions' }, btn),
      S.me && S.me.ids?.length > 1 ? el('p', { class: 'small muted' }, 'IDs on your record: ', S.me.ids.join(', ')) : null),
    el('p', { class: 'muted small' }, 'One record follows you across leagues’ titles and seasons. If someone else has already linked your ID, contact league staff.'));
}

async function viewMine() {
  const rows = (must(await sb.rpc('my_checks')) || []).filter(c => c.league_id === S.league);
  page('mine', el('h1', {}, 'My submissions'),
    el('p', { class: 'muted small' }, `${S.me?.activision_id} · ${league()?.name} · current title ${titleName(league()?.current_title)}`),
    el('div', { class: 'list' }, rows.length ? rows.map(c => {
      const res = c.status === 'final' ? [c.final_decision, decisionTone(c.final_decision)] : [PLAYER_STATUS[c.status], c.status === 'player_draft' ? 'warn' : 'muted'];
      return el('a', { class: 'row', href: '#check-' + c.id },
        el('div', {}, el('strong', {}, `${c.title_name} · ${dn(c.requested_group)}`), el('div', { class: 'small muted' }, 'Updated ' + fmt(c.updated_at))),
        el('span', { class: res[1] }, res[0]), el('span', { class: 'hide-sm' }), el('span', { class: 'hide-sm small muted' }, c.player_message && c.status === 'player_draft' ? 'Changes requested' : ''));
    }) : el('p', { class: 'muted' }, 'Nothing yet. Start with New submission.')),
    rows.length ? el('p', { class: 'small muted', style: 'margin-top:16px' }, el('a', { href: '#rules' }, 'What is RankVerify and what do I need?'))
      : aboutBlock(league()?.settings, true));
}

function viewPlayerNew() {
  const group = el('select', { value: 'C' }, opts(['C', 'B', 'A'].map(g => [g, dn(g)]), 'C'));
  const btn = el('button', {}, 'Start submission');
  btn.onclick = () => busy(btn, async () => {
    const id = must(await sb.rpc('player_start_check', { p_league: S.league, p_group: group.value }));
    location.hash = '#check-' + id;
  });
  page('submit', el('h1', {}, 'New submission'),
    card(null,
      el('p', {}, `For ${league()?.name}, ${titleName(league()?.current_title)}. Pick the division you’re applying for; staff decide where you’re eligible. `, el('a', { href: '#rules' }, 'See each division’s requirements.')),
      el('label', {}, 'Division', group), el('div', { class: 'actions' }, btn)));
}

async function playerCheck(id) {
  const c = (must(await sb.rpc('my_checks')) || []).find(x => x.id === id);
  if (!c) return page('mine', el('p', { class: 'muted' }, 'Submission not found.'));
  const seasons = must(await sb.from('check_seasons').select('*').eq('check_id', id).order('position')) || [];
  const full = { ...c, player_tag: S.me?.activision_id, source: 'player' };
  if (c.status === 'player_draft') return viewEditor(full, seasons, 'player');
  const done = c.status === 'final';
  page('mine',
    el('h1', {}, `${c.title_name} · ${dn(c.requested_group)}`),
    card(null,
      el('p', { class: 'small muted' }, 'Status'),
      el('p', { class: 'verdict ' + (done ? decisionTone(c.final_decision) : '') },
        done ? (c.final_decision === 'Eligible' ? `Approved for ${dn(c.requested_group)}` : c.final_decision === 'Provisional' ? `Provisionally approved for ${dn(c.requested_group)}` : `Not approved for ${dn(c.requested_group)}`) : PLAYER_STATUS[c.status]),
      done && c.final_decision === 'Provisional' ? el('p', { class: 'muted' }, `Staff will review your play by ${c.review_at}. If you’re clearly above this division, you’ll be moved up.`) : null,
      c.player_message && done ? el('p', {}, '“', c.player_message, '”') : null,
      !done ? el('p', { class: 'muted' }, 'Staff are reviewing your proof. You’ll see the decision here.') : null),
    card('Your seasons', seasonTable(seasons, league()?.settings, c.title_id, false, await evidenceNames(c).catch(() => null))),
    card('Your details', detailsTable(c.extras, league()?.settings, c, false)),
    card('Your screenshots & video', filesBlock({ id: c.id, league_id: c.league_id }, false, { seasons: () => seasons.filter(s => s.label).map(s => [s.id, seasonName(s, c.title_id)]) })));
}

// ---------- audit log ----------
const LABELS = { kd: 'K/D', extras_verified: 'details verified', requested_group: 'division', notes: 'notes', label: 'season', title_id: 'title', peak_rank: 'peak', wins: 'wins', losses: 'losses', evidence_url: 'proof link', verified: 'verified' };
function changes(o, n, keys) {
  return keys.filter(k => JSON.stringify(o?.[k]) !== JSON.stringify(n?.[k]))
    .map(k => k === 'notes' || k === 'evidence_url' ? `${LABELS[k]} changed` : `${LABELS[k] || k}: ${o?.[k] ?? '—'} → ${n?.[k] ?? '—'}`);
}
function describe(x) {
  const o = x.detail?.old, n = x.detail?.new, d = x.detail || {};
  switch (x.action) {
    case 'checks.insert': return n?.source === 'player' ? `started a player submission (${n?.player_tag})` : `created check for ${n?.player_tag}`;
    case 'checks.delete': return `deleted draft for ${o?.player_tag}`;
    case 'checks.update':
      if (o?.status !== n?.status) {
        if (n.status === 'final') return `signed off ${n.player_tag}: ${n.final_decision}${n.decision_note ? ` — “${n.decision_note}”` : ''}`;
        if (n.status === 'draft') return `reopened ${n.player_tag}${n.decision_note ? ` — “${n.decision_note}”` : ''}`;
        if (n.status === 'awaiting_staff') return `sent ${n.player_tag}'s submission to staff`;
        if (n.status === 'player_draft') return `sent ${n.player_tag}'s submission back to the player${n.player_message ? ` — “${n.player_message}”` : ''}`;
        return `screened ${n.player_tag}: ${n.assessment?.decision}`;
      }
      if (o?.player_id !== n?.player_id) return `moved ${n?.player_tag} to a merged player record`;
      if (JSON.stringify(o?.extras) !== JSON.stringify(n?.extras)) return `edited ${n?.player_tag}'s player details${n?.extras_verified ? ' (verified)' : ''}`;
      return `edited ${n?.player_tag}: ${changes(o, n, ['requested_group', 'notes', 'extras_verified']).join(', ')}`;
    case 'hub_seasons.insert': return `added season ${d.name}`;
    case 'hub_seasons.update': return `updated season ${d.name}`;
    case 'hub_seasons.delete': return `deleted season ${d.name}`;
    case 'teams.insert': return `added team ${d.name}`;
    case 'teams.update': return `edited team ${d.name}`;
    case 'teams.delete': return `deleted team ${d.name}`;
    case 'team_players.insert': return `added a player to a roster${d.role === 'captain' ? ' as captain' : ''}`;
    case 'team_players.update': return `changed a roster role to ${d.role}`;
    case 'team_players.delete': return 'removed a player from a roster';
    case 'match.reported': return `reported a match result (${d.home_maps}–${d.away_maps})`;
    case 'match.confirmed': return `confirmed a match result (${d.home_maps}–${d.away_maps})`;
    case 'match.forfeit': return 'recorded a forfeit';
    case 'match.cancelled': return 'cancelled a match';
    case 'match.reopen': return 'reopened a match';
    case 'check_seasons.insert': return `added season ${seasonName(n || {}, '')}: ${n?.peak_rank}, ${n?.wins ?? '?'}–${n?.losses ?? '?'}${n?.kd != null ? `, ${n.kd} K/D` : ''}${n?.verified ? ', verified' : ''}`;
    case 'check_seasons.delete': return `removed season ${seasonName(o || {}, '')}`;
    case 'check_seasons.update': {
      const c = changes(o, n, ['title_id', 'label', 'peak_rank', 'wins', 'losses', 'kd', 'evidence_url', 'verified']);
      return c.length ? `changed season ${seasonName(n || o || {}, '')}: ${c.join(', ')}` : `reordered season ${n?.label}`;
    }
    case 'leagues.update': {
      const parts = Object.keys({ ...o?.settings, ...n?.settings })
        .filter(k => JSON.stringify(o?.settings?.[k]) !== JSON.stringify(n?.settings?.[k]))
        .map(k => `${k} ${JSON.stringify(o?.settings?.[k] ?? null)} → ${JSON.stringify(n?.settings?.[k] ?? null)}`);
      if (o?.current_title !== n?.current_title) parts.unshift(`current title ${o?.current_title} → ${n?.current_title}`);
      return 'changed league policy: ' + parts.join(', ');
    }
    case 'access.admin': return 'signed in with admin access';
    case 'access.staff': return 'signed in with staff access';
    case 'access.player': return 'signed in as a player';
    case 'access.removed': return 'lost access (Discord role or membership removed)';
    case 'player.registered': return `registered as ${d.activision_id}`;
    case 'player.claimed': return `linked their account to existing record ${d.activision_id}`;
    case 'player.id_added': return `changed Activision ID to ${d.activision_id} (old ID kept on record)`;
    case 'player.id_updated': return `updated Activision ID formatting: ${d.activision_id}`;
    case 'player.created': return `created player record ${d.activision_id}`;
    case 'player.alias_added': return `added ID ${d.activision_id} to a player`;
    case 'player.merged': return `merged ${d.removed_id} into ${d.kept_id}`;
    default: return x.action;
  }
}

async function viewLog() {
  const who = el('select', { 'aria-label': 'Filter by person' }, el('option', { value: '' }, 'Everyone'),
    [...S.members.entries()].filter(([, mm]) => mm.access !== 'player').map(([id, mm]) => el('option', { value: id }, mm.display_name)));
  const list = el('ul', { class: 'timeline' });
  const load = async () => {
    let q = sb.from('audit_log').select('*').eq('league_id', S.league).order('at', { ascending: false }).limit(200);
    if (who.value) q = q.eq('actor', who.value);
    const rows = must(await q) || [];
    list.replaceChildren(...(rows.length ? rows.map(x => el('li', {}, el('time', {}, fmt(x.at)), el('strong', {}, nameOf(x.actor)), ' ', describe(x),
      x.detail?.match_id ? [' · ', el('a', { href: '#hubmatch-' + x.detail.match_id }, 'match')] :
      x.check_id ? [' · ', el('a', { href: '#check-' + x.check_id }, 'open')] : x.detail?.player_id || x.detail?.kept ? [' · ', el('a', { href: '#player-' + (x.detail.kept || x.detail.player_id) }, 'player')] : null))
      : [el('li', { class: 'muted' }, 'No activity yet.')]));
  };
  who.onchange = () => load().catch(e => toast(e.message, true));
  page('log', el('h1', {}, 'Activity log'),
    el('p', { class: 'muted' }, 'Every change, who made it and when. Entries can’t be edited or deleted from the site.'),
    el('div', { style: 'max-width:320px;margin:12px 0' }, who), card(null, list));
  await load();
}

// ---------- policy ----------
function viewPolicy() {
  const lg = league();
  const s = withDefaults(lg?.settings);
  const titles = Object.values(S.titles).sort((a, b) => b.sort - a.sort);
  const cur = el('select', { value: lg.current_title }, opts(titles.map(t => [t.id, t.name]), lg.current_title));
  const ranks = () => ranksOf(cur.value).slice(1);
  const numIn = (v, min = 0) => el('input', { type: 'number', min, step: 1, value: v ?? '' });
  const names = { A: el('input', { value: s.names.A, maxlength: 24 }), B: el('input', { value: s.names.B, maxlength: 24 }), C: el('input', { value: s.names.C, maxlength: 24 }) };
  const f = {
    capB: el('select', {}), capC: el('select', {}),
    minB: numIn(s.minB), minC: numIn(s.minC), minCombinedB: numIn(s.minCombinedB), minCombinedC: numIn(s.minCombinedC),
    minS: numIn(s.minS, 1), threshold: el('input', { type: 'number', min: 0, max: 100, value: s.threshold }),
    kdReview: el('input', { type: 'number', min: 0, step: 0.05, value: s.kdReview || '', placeholder: 'Off' }),
    reviewOnly: el('input', { value: (s.reviewOnly || []).join(', '), placeholder: 'BO7 S4' }),
    countSeasons: el('input', { value: (s.countSeasons || []).join(', '), placeholder: 'Blank = every season of the ticked titles' }),
    scanSeasons: el('input', { value: (s.scanSeasons || []).join(', '), placeholder: 'Blank = off' }),
    vodRequired: el('input', { type: 'checkbox', checked: !!s.vodRequired }),
    declarations: el('textarea', { rows: 3, value: (s.declarations || []).map(d => d.label).join('\n'), placeholder: 'Active or former CCL or U18 player' }),
    announcement: el('textarea', { rows: 14, value: s.announcement || '', placeholder: '# Season 1\nBuy-ins, format, dates… (headings with #, lists with -, **bold**)' }),
  };
  const fillCaps = () => {
    for (const k of ['capB', 'capC']) { const v = f[k].value || s[k]; f[k].replaceChildren(...opts(ranks(), v)); f[k].value = ranks().includes(v) ? v : ranks().at(-1); }
  };
  fillCaps();
  const counts = new Set(s.countTitles?.length ? s.countTitles : [lg.current_title]);
  const countBox = el('div', { class: 'grid' }, titles.map(t => el('label', { style: 'display:flex;align-items:center;gap:8px;color:var(--ink)' },
    el('input', { type: 'checkbox', value: t.id, checked: counts.has(t.id) }), t.name)));
  const titleChange = el('p', { class: 'warn small' });
  cur.onchange = () => {
    fillCaps();
    for (const cb of countBox.querySelectorAll('input')) cb.checked = cb.value === cur.value;
    titleChange.textContent = cur.value !== lg.current_title ? `Switching to ${titleName(cur.value)} starts fresh: new checks use its ranks and only its seasons count. Past checks stay on every player’s profile.` : '';
  };

  // Per-division rules
  const rule = {};
  const decKey = label => label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'q';
  const ruleCard = g => {
    const r = s.rules[g] || {};
    const cb = (k, label) => el('label', { style: 'display:flex;align-items:center;gap:8px;color:var(--ink)' }, rule[g][k] = el('input', { type: 'checkbox', checked: !!r[k] }), label);
    const lim = (k, label) => el('label', {}, label, rule[g][k] = el('input', { type: 'number', min: 0, step: 1, value: r[k] ?? '', placeholder: 'No limit' }));
    rule[g] = {};
    rule[g].decl = el('div', { class: 'grid' }, (s.declarations || []).map(d => el('label', { style: 'display:flex;align-items:center;gap:8px;color:var(--ink)' },
      el('input', { type: 'checkbox', value: d.key, checked: (r.declarations || []).includes(d.key) }), 'Must answer No: ' + d.label)));
    return card(null, el('h3', {}, names[g].value),
      el('div', { class: 'grid' }, cb('cmgRequired', 'CMG required'), cb('faceitRequired', 'FACEIT required')),
      el('div', { class: 'grid', style: 'margin-top:8px' },
        lim('cmgLifetimeMax', 'Max lifetime CMG earnings ($)'), lim('cmgTitleMax', 'Max CMG earnings, current title ($)'),
        lim('proTitleMax', 'Max Pro Points, current title (0 = none)'), lim('proLifetimeMax', 'Max lifetime Pro Points (0 = none)')),
      el('div', { style: 'margin-top:8px' }, rule[g].decl),
      el('label', { style: 'margin-top:8px' }, 'Extra rules shown to players (one per line)', rule[g].notes = el('textarea', { rows: 2, value: (r.notes || []).join('\n') })));
  };

  const btn = el('button', {}, 'Save policy');
  btn.onclick = () => busy(btn, async () => {
    const n = v => v === '' ? null : Number(v);
    const countTitles = [...countBox.querySelectorAll('input:checked')].map(cb => cb.value);
    const list = v => v.split(',').map(x => x.trim()).filter(Boolean).slice(0, 30);
    const declarations = f.declarations.value.split('\n').map(x => x.trim()).filter(Boolean).slice(0, 10)
      .map(label => ({ key: (s.declarations || []).find(d => d.label === label)?.key || decKey(label), label }));
    const rules = {};
    for (const g of ['A', 'B', 'C']) {
      const R = rule[g], o = {};
      if (R.cmgRequired.checked) o.cmgRequired = true;
      if (R.faceitRequired.checked) o.faceitRequired = true;
      for (const k of ['cmgLifetimeMax', 'cmgTitleMax', 'proTitleMax', 'proLifetimeMax']) if (R[k].value !== '') o[k] = Number(R[k].value);
      const d = [...R.decl.querySelectorAll('input:checked')].map(x => x.value).filter(k => declarations.some(x => x.key === k));
      if (d.length) o.declarations = d;
      const notes = R.notes.value.split('\n').map(x => x.trim()).filter(Boolean).slice(0, 10);
      if (notes.length) o.notes = notes;
      rules[g] = o;
    }
    const next = {
      ...(lg.settings || {}),
      names: { A: names.A.value.trim() || 'Group A', B: names.B.value.trim() || 'Group B', C: names.C.value.trim() || 'Group C' },
      capB: f.capB.value, capC: f.capC.value, minB: n(f.minB.value), minC: n(f.minC.value),
      minCombinedB: n(f.minCombinedB.value) || 0, minCombinedC: n(f.minCombinedC.value) || 0,
      minS: n(f.minS.value), threshold: n(f.threshold.value), kdReview: n(f.kdReview.value) || 0,
      reviewOnly: list(f.reviewOnly.value), countSeasons: list(f.countSeasons.value), scanSeasons: list(f.scanSeasons.value), vodRequired: f.vodRequired.checked,
      countTitles: countTitles.length ? countTitles : [cur.value], declarations, rules,
      announcement: f.announcement.value.slice(0, 8000),
    };
    if (![next.minB, next.minC, next.minCombinedB, next.minCombinedC].every(x => Number.isInteger(x) && x >= 0)) throw new Error('Game minimums must be whole numbers.');
    if (!(Number.isInteger(next.minS) && next.minS >= 1)) throw new Error('Qualifying seasons must be at least 1.');
    if (!(next.threshold >= 0 && next.threshold <= 100)) throw new Error('Win-rate threshold must be 0–100.');
    if (ranks().indexOf(next.capB) < ranks().indexOf(next.capC)) throw new Error(`${next.names.B} ceiling can’t be below ${next.names.C}.`);
    if (cur.value !== lg.current_title && !confirm(`Switch ${lg.name} to ${titleName(cur.value)}?`)) return;
    const rows = must(await sb.from('leagues').update({ settings: next, current_title: cur.value }).eq('id', S.league).select('settings,current_title'));
    if (!rows?.length) throw new Error('Not saved: admin access needed.');
    Object.assign(lg, rows[0]); titleChange.textContent = ''; toast('Policy saved. New screenings use it.');
  });

  page('policy', el('h1', {}, (lg?.name || '') + ' policy'),
    el('p', { class: 'muted' }, 'Applies to checks screened from now on. Past results keep the policy they were screened with, and every change is logged. The Requirements page updates from these settings.'),
    card('Title and seasons',
      el('label', {}, 'Current title (new checks and submissions use this)', cur), titleChange,
      el('p', { class: 'muted small', style: 'margin:12px 0 4px' }, 'Titles whose seasons count toward eligibility'), countBox,
      el('label', { style: 'margin-top:12px' }, 'Only count these seasons (comma separated, e.g. BO7 S2, BO7 S3)', f.countSeasons),
      el('label', { style: 'margin-top:12px' }, 'Require a Combat Record screenshot the site reads (comma separated, e.g. BO7 S2, BO7 S3). Players can’t type W/L or K/D for these, and can’t send until the screenshot shows the right season tab.', f.scanSeasons),
      el('label', { style: 'margin-top:12px' }, 'Review-only seasons (shown and flagged, never counted)', f.reviewOnly),
      el('label', { style: 'margin-top:12px;display:flex;align-items:center;gap:8px;color:var(--ink)' }, f.vodRequired, `Require a VOD rank check for every season (a ${VOD_HOSTS} video link). Staff can’t tick Verified without one.`)),
    card('Divisions',
      el('div', { class: 'grid' }, el('label', {}, 'Top division name (no rank cap)', names.A), el('label', {}, 'Middle division name', names.B), el('label', {}, 'Lowest division name', names.C)),
      el('div', { class: 'grid', style: 'margin-top:12px' },
        el('label', {}, 'Middle: highest allowed peak', f.capB), el('label', {}, 'Lowest: highest allowed peak', f.capC),
        el('label', {}, 'Middle: games per season', f.minB), el('label', {}, 'Lowest: games per season', f.minC),
        el('label', {}, 'Middle: total games across counted seasons', f.minCombinedB), el('label', {}, 'Lowest: total games across counted seasons', f.minCombinedC),
        el('label', {}, 'Qualifying seasons needed', f.minS), el('label', {}, 'Win-rate review threshold (%)', f.threshold),
        el('label', {}, 'K/D review threshold (blank = off)', f.kdReview))),
    card('Yes/no questions every player answers',
      el('p', { class: 'muted small' }, 'One per line, phrased so that “Yes” is the restricted answer. Then tick which divisions require “No”.'), f.declarations),
    el('h2', {}, 'Division rules'), ['A', 'B', 'C'].map(ruleCard),
    card('Announcement (shown on the Requirements page and sign-in page)', f.announcement),
    el('div', { class: 'actions' }, btn),
    el('p', { class: 'muted small' }, 'Who counts as admin, staff or player is set by Discord role IDs in the database (leagues.sql), so league owners stay in control through their own roles.'));
}

boot().catch(e => renderMessage('Something went wrong', e.message || String(e)));
