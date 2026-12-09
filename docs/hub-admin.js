// League Hub inside the signed-in app: staff run seasons, teams, rosters and the schedule,
// and confirm results. Team captains report their matches with scoreboard screenshots.
import { MODES, parseScoreboard } from './hub-lib.js';

export function hubViews(x) {
  const { sb, el, page, card, toast, must, busy, league, isStaff, S, fmt, opts, titleName, dn } = x;
  const MAX_SHOT = 15 * 1024 * 1024;
  const modes = () => (league()?.settings?.hubModes?.length ? league().settings.hubModes : MODES);
  const statsLink = (path = 'overview') => el('a', { class: 'btn ghost', href: `../stats/#/${S.league}/${path}`, target: '_blank', rel: 'noopener' }, 'Public stats ↗');
  const localInput = ts => { if (!ts) return ''; const d = new Date(ts); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
  const fromLocal = v => v ? new Date(v).toISOString() : null;
  const STATUS = { scheduled: 'Scheduled', reported: 'Reported · needs confirming', confirmed: 'Confirmed', forfeit: 'Forfeit', cancelled: 'Cancelled' };
  const tone = s => s === 'reported' ? 'warn' : s === 'confirmed' || s === 'forfeit' ? 'good' : 'muted';
  const confirmDo = (msg, fn) => () => { if (confirm(msg)) fn(); };

  // ---------- staff: League hub ----------
  async function viewHub(seasonId) {
    const seasons = must(await sb.from('hub_seasons').select('*').eq('league_id', S.league).order('created_at', { ascending: false })) || [];
    const cur = seasons.find(s => s.id === seasonId) || seasons.find(s => s.current) || seasons[0];
    const sd = cur ? must(await sb.rpc('hub_season', { p_season: cur.id })) : null;
    const reload = () => viewHub(cur?.id);

    // Seasons
    const sName = el('input', { placeholder: 'Season 1', maxlength: 40 });
    const sTitle = el('select', {}, opts(Object.values(S.titles).map(t => [t.id, t.name]), league()?.current_title));
    const sStart = el('input', { type: 'date' });
    const sCur = el('input', { type: 'checkbox', checked: !seasons.length });
    const addSeason = el('button', {}, 'Add season');
    addSeason.onclick = () => busy(addSeason, async () => {
      if (!sName.value.trim()) throw new Error('Name the season.');
      if (sCur.checked) must(await sb.from('hub_seasons').update({ current: false }).eq('league_id', S.league).eq('current', true));
      const row = must(await sb.from('hub_seasons').insert({ league_id: S.league, name: sName.value.trim(), title_id: sTitle.value, starts_on: sStart.value || null, current: sCur.checked }).select().single());
      toast('Season added.'); viewHub(row.id);
    });
    const makeCurrent = s => async () => {
      must(await sb.from('hub_seasons').update({ current: false }).eq('league_id', S.league).eq('current', true));
      must(await sb.from('hub_seasons').update({ current: true }).eq('id', s.id));
      toast(`${s.name} is now the current season.`); viewHub(s.id);
    };
    const seasonCard = card('Seasons',
      seasons.length ? el('div', { class: 'list' }, seasons.map(s => el('div', { class: 'row' },
        el('div', {}, el('strong', {}, s.name), el('div', { class: 'small muted' }, `${titleName(s.title_id)}${s.starts_on ? ' · starts ' + s.starts_on : ''}`)),
        s.current ? el('span', { class: 'good' }, 'Current') : el('button', { class: 'ghost', onclick: makeCurrent(s) }, 'Make current'),
        s.id === cur?.id ? el('span', { class: 'badge passed' }, 'Showing') : el('button', { class: 'ghost', onclick: () => viewHub(s.id) }, 'Open')))) : el('p', { class: 'muted' }, 'No seasons yet. Add your first one to start building teams and a schedule.'),
      el('div', { class: 'grid', style: 'margin-top:12px' }, el('label', {}, 'Season name', sName), el('label', {}, 'Title', sTitle), el('label', {}, 'Start date (optional)', sStart)),
      el('label', { style: 'display:flex;align-items:center;gap:8px;color:var(--ink)' }, sCur, 'Make this the current season'),
      el('div', { class: 'actions' }, addSeason));

    if (!sd) return page('hub', el('div', { class: 'col' }, el('h1', {}, 'League hub'), el('div', { class: 'actions' }, statsLink()), seasonCard));

    const teams = sd.teams, byId = Object.fromEntries(teams.map(t => [t.id, t]));
    const reported = sd.matches.filter(m => m.status === 'reported');

    // Teams and rosters
    const tName = el('input', { placeholder: 'Team name', maxlength: 40 }), tTag = el('input', { placeholder: 'TAG', maxlength: 6, style: 'text-transform:uppercase' });
    const tDiv = el('select', {}, opts(['A', 'B', 'C'].map(g => [g, dn(g)]), 'C'));
    const addTeam = el('button', {}, 'Add team');
    addTeam.onclick = () => busy(addTeam, async () => {
      if (tName.value.trim().length < 2) throw new Error('Enter a team name.');
      must(await sb.from('teams').insert({ league_id: S.league, season_id: cur.id, name: tName.value.trim(), tag: tTag.value.trim().toUpperCase(), division: tDiv.value }));
      toast('Team added.'); reload();
    });
    const teamBlock = t => {
      const pid = el('input', { placeholder: 'Activision ID (Name#1234567)', maxlength: 64 });
      const role = el('select', {}, opts([['player', 'Player'], ['captain', 'Captain'], ['sub', 'Sub']], 'player'));
      const add = el('button', {}, 'Add');
      add.onclick = () => busy(add, async () => {
        if (!/#\d{3,}$/.test(pid.value.trim())) throw new Error('Enter the full Activision ID, including the #numbers.');
        must(await sb.rpc('hub_add_player', { p_team: t.id, p_activision: pid.value.trim(), p_role: role.value }));
        toast('Player added.'); reload();
      });
      const setRole = p => async e => {
        if (e.target.value === 'captain') must(await sb.from('team_players').update({ role: 'player' }).eq('team_id', t.id).eq('role', 'captain'));
        must(await sb.from('team_players').update({ role: e.target.value }).eq('team_id', t.id).eq('player_id', p.player_id));
        toast('Role updated.'); reload();
      };
      return el('details', { class: 'card', style: 'padding:12px' },
        el('summary', { style: 'cursor:pointer' }, el('strong', {}, t.name), ' ', el('span', { class: 'muted small' }, `${t.tag ? '[' + t.tag + '] ' : ''}${dn(t.division)} · ${t.roster.length} players${t.roster.some(p => p.role === 'captain') ? '' : ' · no captain'}`)),
        el('div', { class: 'list', style: 'margin-top:10px' }, t.roster.map(p => el('div', { class: 'row' },
          el('div', {}, el('strong', {}, p.name), p.verified ? el('div', { class: 'small good' }, '✓ Verified ' + dn(p.verified)) : el('div', { class: 'small muted' }, 'No rank check on file')),
          el('select', { 'aria-label': 'Role', style: 'width:auto', onchange: setRole(p) }, opts([['player', 'Player'], ['captain', 'Captain'], ['sub', 'Sub']], p.role)),
          el('button', { class: 'danger', onclick: confirmDo(`Remove ${p.name} from ${t.name}?`, async () => { must(await sb.from('team_players').delete().eq('team_id', t.id).eq('player_id', p.player_id)); reload(); }) }, 'Remove')))),
        el('div', { class: 'grid', style: 'margin-top:10px;grid-template-columns:minmax(0,2fr) minmax(0,1fr) auto;align-items:end' }, el('label', {}, 'Add player', pid), el('label', {}, 'Role', role), add),
        el('p', { class: 'small muted' }, 'Captains can report this team’s matches. One captain per team: making someone captain replaces the current one.'),
        el('div', { class: 'actions' }, el('button', { class: 'danger', onclick: confirmDo(`Delete ${t.name}? Its matches and stats are deleted too.`, async () => { must(await sb.from('teams').delete().eq('id', t.id)); toast('Team deleted.'); reload(); }) }, 'Delete team')));
    };

    // Schedule
    const home = el('select', {}, el('option', { value: '' }, 'Home team'), teams.map(t => el('option', { value: t.id }, `${t.name} (${dn(t.division)})`)));
    const away = el('select', {}, el('option', { value: '' }, 'Away team'), teams.map(t => el('option', { value: t.id }, `${t.name} (${dn(t.division)})`)));
    const week = el('input', { type: 'number', min: 0, max: 99, placeholder: '1', inputmode: 'numeric' });
    const at = el('input', { type: 'datetime-local' });
    const bo = el('select', {}, opts([['1', 'Bo1'], ['3', 'Bo3'], ['5', 'Bo5'], ['7', 'Bo7']], '5'));
    const playoff = el('input', { type: 'checkbox' });
    const addMatch = el('button', {}, 'Add match');
    addMatch.onclick = () => busy(addMatch, async () => {
      if (!home.value || !away.value || home.value === away.value) throw new Error('Pick two different teams.');
      must(await sb.from('matches').insert({ league_id: S.league, season_id: cur.id, division: byId[home.value].division, week: week.value === '' ? null : Number(week.value),
        scheduled_at: fromLocal(at.value), home_id: home.value, away_id: away.value, best_of: Number(bo.value), kind: playoff.checked ? 'playoff' : 'regular' }));
      toast('Match added.'); reload();
    });
    const matchLine = m => el('a', { class: 'row', href: '#hubmatch-' + m.id },
      el('div', {}, el('strong', {}, `${byId[m.home_id]?.name} vs ${byId[m.away_id]?.name}`),
        el('div', { class: 'small muted' }, [m.kind === 'playoff' ? 'Playoffs' : m.week != null ? 'Week ' + m.week : '', dn(m.division), 'Bo' + m.best_of, m.scheduled_at ? fmt(m.scheduled_at) : 'No time set'].filter(Boolean).join(' · '))),
      el('span', { class: tone(m.status) }, m.status === 'confirmed' ? `${m.home_maps}–${m.away_maps}` : STATUS[m.status]), el('span', { class: 'hide-sm' }), el('span', { class: 'hide-sm small muted' }, 'Open'));

    page('hub', el('div', { class: 'col' },
      el('h1', {}, 'League hub'),
      el('p', { class: 'muted small' }, `${cur.name} · ${titleName(cur.title_id)}. Everything here shows on the public stats pages once it’s confirmed.`),
      el('div', { class: 'actions' }, statsLink(), el('a', { class: 'btn ghost', href: '#hub-seasons', onclick: e => { e.preventDefault(); document.getElementById('hub-seasons')?.scrollIntoView({ behavior: 'smooth' }); } }, 'Seasons')),
      reported.length ? card(`Results to confirm (${reported.length})`, el('p', { class: 'small muted' }, 'A captain reported these. Check the scoreboard screenshots against the numbers, fix anything wrong, then confirm.'),
        el('div', { class: 'list' }, reported.map(matchLine))) : null,
      card(`Teams (${teams.length})`,
        teams.length ? el('div', { class: 'col' }, ['A', 'B', 'C'].filter(g => teams.some(t => t.division === g)).map(g => el('div', { class: 'col' }, el('h3', {}, dn(g)), teams.filter(t => t.division === g).map(teamBlock)))) : el('p', { class: 'muted' }, 'No teams yet.'),
        el('div', { class: 'grid', style: 'margin-top:14px' }, el('label', {}, 'Team name', tName), el('label', {}, 'Tag (optional)', tTag), el('label', {}, 'Division', tDiv)),
        el('div', { class: 'actions' }, addTeam)),
      card('Schedule',
        teams.length >= 2 ? el('div', {},
          el('div', { class: 'grid' }, el('label', {}, 'Home', home), el('label', {}, 'Away', away), el('label', {}, 'Week', week), el('label', {}, 'Date and time', at), el('label', {}, 'Format', bo)),
          el('label', { style: 'display:flex;align-items:center;gap:8px;color:var(--ink)' }, playoff, 'Playoff match (doesn’t count toward standings)'),
          el('div', { class: 'actions' }, addMatch)) : el('p', { class: 'muted' }, 'Add at least two teams first.'),
        sd.matches.length ? el('div', { class: 'list', style: 'margin-top:14px' }, sd.matches.map(matchLine)) : null),
      el('div', { id: 'hub-seasons' }, seasonCard)));
  }

  // ---------- captains: My matches ----------
  async function viewMyMatches() {
    const rows = must(await sb.rpc('hub_my_matches', { p_league: S.league })) || [];
    page('matches', el('h1', {}, 'My matches'),
      el('p', { class: 'muted small' }, 'As a team captain you report your matches here: the score of each map and a screenshot of each end-of-game scoreboard. Staff confirm it before it shows on the public stats.'),
      el('div', { class: 'actions' }, statsLink()),
      el('div', { class: 'list', style: 'margin-top:12px' }, rows.length ? rows.map(m => el('a', { class: 'row', href: '#hubmatch-' + m.id },
        el('div', {}, el('strong', {}, `${m.home} vs ${m.away}`), el('div', { class: 'small muted' }, [m.season, m.week != null ? 'Week ' + m.week : '', 'Bo' + m.best_of, m.scheduled_at ? fmt(m.scheduled_at) : ''].filter(Boolean).join(' · '))),
        el('span', { class: tone(m.status) }, m.status === 'confirmed' ? `Final ${m.home_maps}–${m.away_maps}` : m.status === 'scheduled' ? 'Report result' : STATUS[m.status]),
        el('span', { class: 'hide-sm' }), el('span', { class: 'hide-sm small muted' }, 'Open')))
        : el('p', { class: 'muted' }, 'No matches to report. Only team captains report results; ask your league staff if you should be captain.')));
  }

  // ---------- one match: report, review, confirm ----------
  async function viewMatch(id) {
    const m = must(await sb.rpc('hub_match', { p_match: id }));
    if (!m) throw new Error('Match not found.');
    const staff = m.me === 'staff', open = staff || ['scheduled', 'reported'].includes(m.status);
    const roster = side => m.rosters.filter(r => r.team_id === (side === 'home' ? m.home.id : m.away.id));
    const prefix = `${m.league_id}/${m.id}/`;
    // Working copy of the maps.
    const maps = (m.maps.length ? m.maps : [{}]).map(mp => ({ mode: mp.mode || modes()[0], map: mp.map || '', home_score: mp.home_score ?? '', away_score: mp.away_score ?? '', shot: mp.shot || null,
      stats: ['home', 'away'].flatMap(side => {
        const have = (mp.stats || []).filter(s => s.side === side);
        const rows = roster(side).filter(r => r.role !== 'sub').map(r => ({ side, player_id: r.player_id, gamertag: r.name, ...(have.find(s => s.player_id === r.player_id) || {}) }));
        return rows.concat(have.filter(s => !rows.some(r => r.player_id && r.player_id === s.player_id)).map(s => ({ ...s })));
      }) }));
    const box = el('div', { class: 'col' });
    const shotUrls = new Map();
    const signed = async path => {
      if (!shotUrls.has(path)) { const { data } = await sb.storage.from('scoreboards').createSignedUrl(path, 600); shotUrls.set(path, data?.signedUrl || null); }
      return shotUrls.get(path);
    };
    const n = v => v === '' || v == null ? null : Number(v);

    const statRows = (mp, side) => {
      const tbody = el('tbody');
      const opts2 = cur => [el('option', { value: '' }, 'Not on roster (type name)'), ...roster(side).map(r => el('option', { value: r.player_id, selected: r.player_id === cur }, r.name + (r.role === 'sub' ? ' (sub)' : '')))];
      const draw = () => tbody.replaceChildren(...mp.stats.flatMap((s, i) => s.side !== side ? [] : el('tr', {},
        el('td', {}, s.player_id || !open ? el('select', { 'aria-label': 'Player', disabled: !open, onchange: e => { s.player_id = e.target.value || null; s.gamertag = roster(side).find(r => r.player_id === s.player_id)?.name || ''; draw(); } }, opts2(s.player_id))
          : el('input', { 'aria-label': 'In-game name', value: s.gamertag || '', placeholder: 'In-game name', maxlength: 64, oninput: e => { s.gamertag = e.target.value; } })),
        ...['kills', 'deaths', 'assists', 'damage', 'score'].map(k => el('td', {}, el('input', { type: 'number', min: 0, inputmode: 'numeric', 'aria-label': k, value: s[k] ?? '', disabled: !open, style: 'min-width:64px',
          oninput: e => { s[k] = n(e.target.value); } }))),
        el('td', {}, open ? el('button', { class: 'rm', 'aria-label': 'Remove line', onclick: () => { mp.stats.splice(i, 1); draw(); } }, '×') : null))));
      draw();
      return el('div', {},
        el('h3', { style: 'margin-top:12px' }, side === 'home' ? m.home.name : m.away.name),
        el('div', { class: 'scroll' }, el('table', {}, el('thead', {}, el('tr', {}, ['Player', 'Kills', 'Deaths', 'Assists', 'Damage', 'Score', ''].map(h => el('th', {}, h)))), tbody)),
        open ? el('button', { class: 'ghost', style: 'margin-top:6px', onclick: () => { mp.stats.push({ side, player_id: null, gamertag: '' }); draw(); } }, '+ Add player line') : null);
    };

    const mapCard = (mp, i) => {
      const shotBox = el('div', { class: 'small' }), notes = el('ul', { class: 'flags warn' });
      const drawShot = async () => {
        if (!mp.shot) { shotBox.replaceChildren(el('span', { class: 'warn' }, 'No scoreboard screenshot yet.')); return; }
        const url = await signed(mp.shot);
        shotBox.replaceChildren(url ? el('a', { href: url, target: '_blank', rel: 'noopener' }, el('img', { src: url, alt: `Map ${i + 1} scoreboard`, style: 'max-width:100%;max-height:260px;border-radius:8px;border:1px solid var(--line);display:block' })) : el('span', { class: 'muted' }, 'Screenshot saved.'));
      };
      const file = el('input', { type: 'file', accept: 'image/*', hidden: true });
      const up = el('button', { class: 'ghost' }, mp.shot ? 'Replace screenshot' : 'Add scoreboard screenshot');
      const readBtn = el('button', { class: 'ghost', disabled: !mp.shot }, 'Read scoreboard');
      up.onclick = () => file.click();
      file.onchange = () => busy(up, async () => {
        const f = file.files[0]; file.value = '';
        if (!f) return;
        if (f.size > MAX_SHOT) throw new Error('That image is over 15 MB. Use the original screenshot, not a screen recording.');
        const path = `${prefix}${Date.now()}--map${i + 1}--${f.name.replace(/[^\w.-]+/g, '_').slice(-60)}`;
        const { error } = await sb.storage.from('scoreboards').upload(path, f, { contentType: f.type || 'image/png' });
        if (error) throw new Error(/row-level|403|unauthorized/i.test(error.message) ? 'Upload refused. Results can only be changed until staff confirm them.' : error.message);
        mp.shot = path; mp._file = f; readBtn.disabled = false; up.textContent = 'Replace screenshot';
        shotUrls.set(path, URL.createObjectURL(f)); drawShot(); toast('Screenshot added. Tap “Read scoreboard” to fill in the stats.');
      });
      readBtn.onclick = () => busy(readBtn, async () => {
        readBtn.textContent = 'Reading…';
        try {
          const { readWords } = await import('./scan.js');
          if (!mp._file) {
            const url = await signed(mp.shot);
            if (!url) throw new Error('Couldn’t open the saved screenshot.');
            mp._file = await (await fetch(url)).blob();
          }
          const words = await readWords(mp._file);
          const all = ['home', 'away'].flatMap(side => roster(side).map(r => ({ side, player_id: r.player_id, name: r.name })));
          const res = parseScoreboard(words, all);
          for (const line of res.lines) {
            const row = mp.stats.find(s => s.player_id === line.player_id) || (mp.stats.push({ side: line.side, player_id: line.player_id, gamertag: line.gamertag }), mp.stats.at(-1));
            for (const k of ['kills', 'deaths', 'assists', 'damage', 'score']) if (line[k] != null) row[k] = line[k];
          }
          notes.replaceChildren(el('li', { class: 'muted' }, `Read ${res.lines.length} player${res.lines.length === 1 ? '' : 's'}. Check every number against the screenshot before sending.`), ...res.notes.map(t => el('li', {}, t)));
          drawAll();
        } finally { readBtn.textContent = 'Read scoreboard'; }
      });
      drawShot();
      return card(`Map ${i + 1}`,
        el('div', { class: 'grid' },
          el('label', {}, 'Mode', el('select', { disabled: !open, onchange: e => { mp.mode = e.target.value; } }, opts([...new Set([...modes(), mp.mode])], mp.mode))),
          el('label', {}, 'Map', el('input', { value: mp.map, maxlength: 40, disabled: !open, list: 'hub-maps', oninput: e => { mp.map = e.target.value; } })),
          el('label', {}, `${m.home.name} score`, el('input', { type: 'number', min: 0, inputmode: 'numeric', value: mp.home_score, disabled: !open, oninput: e => { mp.home_score = e.target.value; } })),
          el('label', {}, `${m.away.name} score`, el('input', { type: 'number', min: 0, inputmode: 'numeric', value: mp.away_score, disabled: !open, oninput: e => { mp.away_score = e.target.value; } }))),
        el('div', { style: 'margin-top:10px' }, shotBox, open ? el('div', { class: 'actions' }, up, readBtn, file) : null, notes),
        statRows(mp, 'home'), statRows(mp, 'away'),
        open && maps.length > 1 ? el('div', { class: 'actions' }, el('button', { class: 'danger', onclick: () => { maps.splice(i, 1); drawAll(); } }, 'Remove this map')) : null);
    };

    const payload = () => maps.map((mp, i) => {
      if (mp.home_score === '' || mp.away_score === '') throw new Error(`Map ${i + 1}: enter both teams’ scores.`);
      return { mode: mp.mode, map: mp.map, home_score: Number(mp.home_score), away_score: Number(mp.away_score), shot: mp.shot,
        stats: mp.stats.filter(s => s.kills != null || s.deaths != null).map(s => {
          if (s.kills == null || s.deaths == null) throw new Error(`Map ${i + 1}: ${s.gamertag || 'a player'} needs both kills and deaths (or clear the line).`);
          if (!s.player_id && !String(s.gamertag || '').trim()) throw new Error(`Map ${i + 1}: a stat line has no player.`);
          return { side: s.side, player_id: s.player_id || null, gamertag: s.gamertag || '', kills: s.kills, deaths: s.deaths, assists: s.assists ?? null, damage: s.damage ?? null, score: s.score ?? null };
        }) };
    });
    const save = (btn, confirmIt) => busy(btn, async () => {
      const p = payload();
      if (!staff && p.some(mp => !mp.shot)) throw new Error('Add a scoreboard screenshot for every map.');
      const st = must(await sb.rpc('hub_save_result', { p_match: m.id, p_maps: p, p_confirm: confirmIt }));
      toast(st === 'confirmed' ? 'Result confirmed. It’s on the public stats now.' : staff ? 'Saved. Not public until confirmed.' : 'Sent to staff to confirm.');
      viewMatch(m.id);
    });
    const actions = () => {
      const out = [];
      if (open) {
        if (maps.length < m.best_of) out.push(el('button', { class: 'ghost', onclick: () => { maps.push({ mode: modes()[0], map: '', home_score: '', away_score: '', shot: null,
          stats: ['home', 'away'].flatMap(side => roster(side).filter(r => r.role !== 'sub').map(r => ({ side, player_id: r.player_id, gamertag: r.name }))) }); drawAll(); } }, '+ Add map'));
        if (!staff) { const b = el('button', {}, m.status === 'reported' ? 'Update result' : 'Send result to staff'); b.onclick = () => save(b, false); out.push(b); }
        else {
          const b1 = el('button', { class: 'ghost' }, 'Save without confirming'); b1.onclick = () => save(b1, false);
          const b2 = el('button', {}, m.status === 'confirmed' ? 'Save and keep confirmed' : 'Confirm result'); b2.onclick = () => save(b2, true);
          out.push(b1, b2);
        }
      }
      if (staff) {
        const status = (s, w) => async () => { must(await sb.rpc('hub_set_status', { p_match: m.id, p_status: s, p_winner: w || null })); toast('Match updated.'); viewMatch(m.id); };
        if (m.status !== 'forfeit') out.push(el('button', { class: 'ghost', onclick: confirmDo(`${m.home.name} wins by forfeit?`, status('forfeit', m.home.id)) }, `Forfeit: ${m.home.name} wins`),
          el('button', { class: 'ghost', onclick: confirmDo(`${m.away.name} wins by forfeit?`, status('forfeit', m.away.id)) }, `Forfeit: ${m.away.name} wins`));
        if (['confirmed', 'forfeit', 'cancelled'].includes(m.status)) out.push(el('button', { class: 'ghost', onclick: status('reopen') }, 'Reopen'));
        if (m.status !== 'cancelled') out.push(el('button', { class: 'danger', onclick: confirmDo('Cancel this match? It disappears from the public schedule.', status('cancelled')) }, 'Cancel match'));
      }
      return el('div', { class: 'actions' }, out);
    };

    // Staff can also change when it's played.
    const timeEdit = staff && !['confirmed', 'forfeit'].includes(m.status) ? (() => {
      const at = el('input', { type: 'datetime-local', value: localInput(m.scheduled_at) }), wk = el('input', { type: 'number', min: 0, max: 99, value: m.week ?? '' });
      const b = el('button', { class: 'ghost' }, 'Save time');
      b.onclick = () => busy(b, async () => { must(await sb.from('matches').update({ scheduled_at: fromLocal(at.value), week: wk.value === '' ? null : Number(wk.value) }).eq('id', m.id)); toast('Saved.'); });
      return el('div', { class: 'grid', style: 'align-items:end;margin-top:10px' }, el('label', {}, 'Date and time', at), el('label', {}, 'Week', wk), b);
    })() : null;

    const drawAll = () => box.replaceChildren(...[
      el('h1', {}, `${m.home.name} vs ${m.away.name}`),
      el('p', { class: 'muted small' }, [m.kind === 'playoff' ? 'Playoffs' : m.week != null ? 'Week ' + m.week : '', dn(m.division), 'Bo' + m.best_of, m.scheduled_at ? fmt(m.scheduled_at) : 'No time set'].filter(Boolean).join(' · ')),
      el('p', {}, el('span', { class: tone(m.status) }, STATUS[m.status]), m.status === 'confirmed' ? [' · ', el('a', { href: `../stats/#/${S.league}/match/${m.id}`, target: '_blank', rel: 'noopener' }, 'View public result ↗')] : null),
      timeEdit,
      open ? card(null, el('ul', { class: 'flags' },
        el('li', {}, 'Enter each map in the order it was played, with the final score (e.g. 250–212 in Hardpoint, 6–4 in Search & Destroy).'),
        el('li', {}, 'Add the end-of-game scoreboard screenshot for every map. Tap “Read scoreboard” to fill in kills and deaths, then check every number.'),
        el('li', {}, 'A player not on the roster (an emergency sub) can be added with “+ Add player line”. Their stats won’t link to a profile until staff add them to the roster.'),
        staff ? el('li', {}, 'Confirming puts the result and stats on the public pages. You can reopen it later to fix a mistake.') : el('li', {}, 'Staff check your screenshots before the result goes public.'))) : null,
      el('datalist', { id: 'hub-maps' }, (league()?.settings?.hubMaps || []).map(v => el('option', { value: v }))),
      ...maps.map(mapCard),
      actions()].filter(Boolean));
    page(staff ? 'hub' : 'matches', box);
    drawAll();
  }

  return { viewHub, viewMyMatches, viewMatch };
}
