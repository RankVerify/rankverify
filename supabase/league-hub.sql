-- RankVerify League Hub: seasons, teams and rosters, schedule, match results and player stats.
-- Run once in Supabase → SQL Editor, after the other updates.
--
-- Who can do what
--   Anyone (no sign-in): standings, schedule, confirmed results, leaderboards, team and player
--     pages, through the hub_* read functions. Players show by in-game name (no #digits) and,
--     if they passed a rank check, their verified division. Screenshots, VODs and notes stay private.
--   Staff: create seasons, teams, rosters and the schedule; enter, fix and confirm results.
--   Team captains: report their own matches with scoreboard screenshots. Staff confirm them.

begin;

-- Tables -------------------------------------------------------------------
create table public.hub_seasons (
  id uuid primary key default gen_random_uuid(),
  league_id text not null references public.leagues on delete cascade,
  name text not null check (char_length(btrim(name)) between 1 and 40),
  title_id text not null references public.titles,
  starts_on date,
  current boolean not null default false,
  created_at timestamptz not null default now(),
  unique (league_id, name)
);
create unique index hub_seasons_one_current on public.hub_seasons (league_id) where current;

create table public.teams (
  id uuid primary key default gen_random_uuid(),
  league_id text not null references public.leagues on delete cascade,
  season_id uuid not null references public.hub_seasons on delete cascade,
  name text not null check (char_length(btrim(name)) between 2 and 40),
  tag text not null default '' check (char_length(tag) <= 6),
  division text not null check (division in ('A', 'B', 'C')),
  created_at timestamptz not null default now(),
  unique (season_id, name)
);
create index teams_season on public.teams (season_id);

create table public.team_players (
  team_id uuid not null references public.teams on delete cascade,
  player_id uuid not null references public.players on delete cascade,
  role text not null default 'player' check (role in ('captain', 'player', 'sub')),
  added_at timestamptz not null default now(),
  primary key (team_id, player_id)
);
create index team_players_player on public.team_players (player_id);

create table public.matches (
  id uuid primary key default gen_random_uuid(),
  league_id text not null references public.leagues on delete cascade,
  season_id uuid not null references public.hub_seasons on delete cascade,
  division text not null check (division in ('A', 'B', 'C')),
  week int check (week between 0 and 99),
  kind text not null default 'regular' check (kind in ('regular', 'playoff')),
  scheduled_at timestamptz,
  home_id uuid not null references public.teams on delete cascade,
  away_id uuid not null references public.teams on delete cascade,
  best_of int not null default 5 check (best_of in (1, 3, 5, 7)),
  status text not null default 'scheduled' check (status in ('scheduled', 'reported', 'confirmed', 'forfeit', 'cancelled')),
  home_maps int, away_maps int,
  winner_id uuid references public.teams on delete set null,
  note text not null default '' check (char_length(note) <= 300),
  reported_by uuid references auth.users on delete set null, reported_at timestamptz,
  confirmed_by uuid references auth.users on delete set null, confirmed_at timestamptz,
  created_at timestamptz not null default now(),
  check (home_id <> away_id)
);
create index matches_season on public.matches (season_id, scheduled_at);

create table public.match_maps (
  id uuid primary key default gen_random_uuid(),
  match_id uuid not null references public.matches on delete cascade,
  n int not null check (n between 1 and 7),
  mode text not null check (char_length(btrim(mode)) between 1 and 24),
  map text not null default '' check (char_length(map) <= 40),
  home_score int not null check (home_score between 0 and 9999),
  away_score int not null check (away_score between 0 and 9999),
  shot text check (shot is null or char_length(shot) <= 300),
  unique (match_id, n)
);

create table public.map_stats (
  id bigint generated always as identity primary key,
  map_id uuid not null references public.match_maps on delete cascade,
  team_id uuid not null references public.teams on delete cascade,
  player_id uuid references public.players on delete set null,
  gamertag text not null check (char_length(btrim(gamertag)) between 1 and 64),
  kills int not null check (kills between 0 and 999),
  deaths int not null check (deaths between 0 and 999),
  assists int check (assists between 0 and 999),
  damage int check (damage between 0 and 99999),
  score int check (score between 0 and 999999)
);
create index map_stats_map on public.map_stats (map_id);
create index map_stats_player on public.map_stats (player_id);

-- Helpers ------------------------------------------------------------------
-- In-game names: the Activision ID without the #digits, and without a [clan] tag.
create function public.hub_name(t text) returns text language sql immutable as $$
  select btrim(regexp_replace(split_part(coalesce(t, ''), '#', 1), '^\s*[\[\(][^\]\)]{0,8}[\]\)]\s*', '')) $$;
create function public.hub_norm(t text) returns text language sql immutable as $$
  select lower(regexp_replace(public.hub_name(t), '[^A-Za-z0-9]', '', 'g')) $$;

create function public.team_league(p_team uuid) returns text
language sql stable security definer set search_path = public as $$ select league_id from public.teams where id = p_team $$;

-- Is the signed-in user the captain of this team?
create function public.is_captain(p_team uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.team_players tp join public.players p on p.id = tp.player_id join public.teams t on t.id = tp.team_id
    where tp.team_id = p_team and tp.role = 'captain' and p.user_id = auth.uid() and public.is_member(t.league_id)) $$;

-- A player's verified division in a league: the most recent final Eligible or Provisional check.
create function public.hub_verified(p_league text, p_player uuid) returns text
language sql stable security definer set search_path = public as $$
  select requested_group from public.checks
  where league_id = p_league and player_id = p_player and status = 'final' and final_decision in ('Eligible', 'Provisional')
  order by decided_at desc nulls last limit 1 $$;

-- Keep a team in its season's league, a match between two teams of the same season,
-- and a player on one team per season.
create function public.hub_guard() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'teams' then
    if not exists (select 1 from public.hub_seasons s where s.id = new.season_id and s.league_id = new.league_id) then
      raise exception 'That season belongs to another league.'; end if;
  elsif tg_table_name = 'matches' then
    if not exists (select 1 from public.hub_seasons s where s.id = new.season_id and s.league_id = new.league_id)
       or (select count(*) from public.teams t where t.id in (new.home_id, new.away_id) and t.season_id = new.season_id) <> 2 then
      raise exception 'Both teams must be in this season.'; end if;
  elsif tg_table_name = 'team_players' then
    if exists (select 1 from public.team_players tp join public.teams t on t.id = tp.team_id
               where tp.player_id = new.player_id and tp.team_id <> new.team_id
                 and t.season_id = (select season_id from public.teams where id = new.team_id)) then
      raise exception 'That player is already on another team this season.'; end if;
  end if;
  return new;
end $$;
create trigger teams_guard before insert or update on public.teams for each row execute function public.hub_guard();
create trigger matches_guard before insert or update on public.matches for each row execute function public.hub_guard();
create trigger team_players_guard before insert or update on public.team_players for each row execute function public.hub_guard();

-- Changing who plays in a match after it has a result would break the record.
create function public.hub_lock_match() returns trigger language plpgsql as $$
begin
  if old.status in ('reported', 'confirmed', 'forfeit') and (new.home_id <> old.home_id or new.away_id <> old.away_id or new.best_of <> old.best_of) then
    raise exception 'This match already has a result. Reopen it before changing the teams or format.'; end if;
  return new;
end $$;
create trigger matches_lock before update on public.matches for each row execute function public.hub_lock_match();

-- Audit: every hub change is logged like rank checks.
create function public.hub_audit() returns trigger language plpgsql security definer set search_path = public as $$
declare j jsonb := to_jsonb(coalesce(new, old)); lg text;
begin
  lg := coalesce(j->>'league_id', public.team_league((j->>'team_id')::uuid));
  insert into public.audit_log (actor, league_id, action, detail)
  values (public.actor(), lg, tg_table_name || '.' || lower(tg_op),
    case when tg_table_name = 'team_players' then jsonb_build_object('team_id', j->'team_id', 'player_id', j->'player_id', 'role', j->'role')
         else jsonb_build_object('id', j->'id', 'name', j->'name') end);
  return coalesce(new, old);
end $$;
create trigger hub_seasons_audit after insert or update or delete on public.hub_seasons for each row execute function public.hub_audit();
create trigger teams_audit after insert or update or delete on public.teams for each row execute function public.hub_audit();
create trigger team_players_audit after insert or update or delete on public.team_players for each row execute function public.hub_audit();

-- Reporting results ----------------------------------------------------------
-- p_maps: [{ mode, map, home_score, away_score, shot,
--            stats: [{ side: 'home'|'away', player_id?, gamertag, kills, deaths, assists?, damage?, score? }] }]
-- Captains of either team can report (status → reported). Staff can report or confirm.
create function public.hub_save_result(p_match uuid, p_maps jsonb, p_confirm boolean default false) returns text
language plpgsql security definer set search_path = public as $$
declare
  m public.matches; staff boolean; mp jsonb; st jsonb; i int := 0; hw int := 0; aw int := 0; need int;
  map_id uuid; side text; tid uuid; pid uuid; tag text; new_status text;
begin
  select * into m from public.matches where id = p_match for update;
  if m.id is null then raise exception 'Match not found.'; end if;
  staff := public.is_staff(m.league_id);
  if not staff and not (public.is_captain(m.home_id) or public.is_captain(m.away_id)) then
    raise exception 'Only staff or a team captain can report this match.'; end if;
  if not staff and m.status not in ('scheduled', 'reported') then raise exception 'This match is already confirmed. Ask staff to reopen it.'; end if;
  if p_confirm and not staff then raise exception 'Only staff can confirm a result.'; end if;
  if m.status in ('forfeit', 'cancelled') then raise exception 'This match is a forfeit or cancelled. Reopen it first.'; end if;
  if jsonb_typeof(p_maps) <> 'array' or jsonb_array_length(p_maps) < 1 then raise exception 'Add at least one map.'; end if;
  if jsonb_array_length(p_maps) > m.best_of then raise exception 'A best of % has at most % maps.', m.best_of, m.best_of; end if;
  need := m.best_of / 2 + 1;

  delete from public.match_maps where match_id = m.id;
  for mp in select * from jsonb_array_elements(p_maps) loop
    i := i + 1;
    if hw >= need or aw >= need then raise exception 'Map % was played after the series was already won.', i; end if;
    if (mp->>'home_score')::int = (mp->>'away_score')::int then raise exception 'Map % has no winner.', i; end if;
    if mp->>'shot' is not null and mp->>'shot' not like m.league_id || '/' || m.id || '/%' then raise exception 'Map % has an invalid screenshot.', i; end if;
    insert into public.match_maps (match_id, n, mode, map, home_score, away_score, shot)
    values (m.id, i, btrim(mp->>'mode'), btrim(coalesce(mp->>'map', '')), (mp->>'home_score')::int, (mp->>'away_score')::int, mp->>'shot')
    returning id into map_id;
    if (mp->>'home_score')::int > (mp->>'away_score')::int then hw := hw + 1; else aw := aw + 1; end if;
    for st in select * from jsonb_array_elements(coalesce(mp->'stats', '[]')) loop
      side := st->>'side';
      if side not in ('home', 'away') then raise exception 'Map %: each stat line needs a team.', i; end if;
      tid := case side when 'home' then m.home_id else m.away_id end;
      tag := btrim(coalesce(st->>'gamertag', ''));
      if st->>'kills' is null or st->>'deaths' is null then raise exception 'Map %: every player needs kills and deaths.', i; end if;
      pid := public.try_uuid(st->>'player_id');
      -- A linked player must be on that team. Otherwise, link by in-game name if it matches the roster.
      if pid is not null and not exists (select 1 from public.team_players where team_id = tid and player_id = pid) then
        raise exception 'Map %: % isn’t on that team’s roster.', i, coalesce(nullif(tag, ''), 'a player'); end if;
      if pid is null and tag <> '' then
        select tp.player_id into pid from public.team_players tp join public.players p on p.id = tp.player_id
        where tp.team_id = tid and public.hub_norm(p.activision_id) = public.hub_norm(tag) limit 1;
      end if;
      if pid is not null and tag = '' then select public.hub_name(activision_id) into tag from public.players where id = pid; end if;
      insert into public.map_stats (map_id, team_id, player_id, gamertag, kills, deaths, assists, damage, score)
      values (map_id, tid, pid, tag, (st->>'kills')::int, (st->>'deaths')::int, (st->>'assists')::int, (st->>'damage')::int, (st->>'score')::int);
    end loop;
  end loop;
  if hw < need and aw < need then raise exception 'The series isn’t finished: one team needs % map wins in a best of %.', need, m.best_of; end if;

  new_status := case when p_confirm then 'confirmed' else 'reported' end;
  update public.matches set status = new_status, home_maps = hw, away_maps = aw,
    winner_id = case when hw > aw then home_id else away_id end,
    reported_by = case when p_confirm then coalesce(reported_by, auth.uid()) else auth.uid() end,
    reported_at = case when p_confirm then coalesce(reported_at, now()) else now() end,
    confirmed_by = case when p_confirm then auth.uid() end, confirmed_at = case when p_confirm then now() end
  where id = m.id;
  insert into public.audit_log (actor, league_id, action, detail)
  values (auth.uid(), m.league_id, 'match.' || new_status, jsonb_build_object('match_id', m.id, 'home_maps', hw, 'away_maps', aw));
  return new_status;
end $$;

-- Staff: forfeit (p_winner wins), cancel, or reopen (back to scheduled, or to reported if it has maps).
create function public.hub_set_status(p_match uuid, p_status text, p_winner uuid default null) returns void
language plpgsql security definer set search_path = public as $$
declare m public.matches;
begin
  select * into m from public.matches where id = p_match for update;
  if m.id is null or not public.is_staff(m.league_id) then raise exception 'Staff access needed.'; end if;
  if p_status = 'forfeit' then
    if p_winner not in (m.home_id, m.away_id) then raise exception 'Pick the team that wins by forfeit.'; end if;
    delete from public.match_maps where match_id = m.id;
    update public.matches set status = 'forfeit', winner_id = p_winner, home_maps = null, away_maps = null,
      confirmed_by = auth.uid(), confirmed_at = now() where id = m.id;
  elsif p_status = 'cancelled' then
    update public.matches set status = 'cancelled', winner_id = null, home_maps = null, away_maps = null, confirmed_by = null, confirmed_at = null where id = m.id;
  elsif p_status = 'reopen' then
    update public.matches set
      status = case when exists (select 1 from public.match_maps where match_id = m.id) then 'reported' else 'scheduled' end,
      winner_id = case when exists (select 1 from public.match_maps where match_id = m.id) then winner_id end,
      home_maps = case when exists (select 1 from public.match_maps where match_id = m.id) then home_maps end,
      away_maps = case when exists (select 1 from public.match_maps where match_id = m.id) then away_maps end,
      confirmed_by = null, confirmed_at = null where id = m.id;
  else raise exception 'Unknown status.'; end if;
  insert into public.audit_log (actor, league_id, action, detail)
  values (auth.uid(), m.league_id, 'match.' || p_status, jsonb_build_object('match_id', m.id, 'winner_id', p_winner));
end $$;

-- Staff: add a player to a roster by Activision ID (creates the player record if new).
create function public.hub_add_player(p_team uuid, p_activision text, p_role text default 'player') returns uuid
language plpgsql security definer set search_path = public as $$
declare lg text := public.team_league(p_team); pid uuid;
begin
  if lg is null or not public.is_staff(lg) then raise exception 'Staff access needed.'; end if;
  pid := public.staff_player(lg, p_activision);
  if p_role = 'captain' then update public.team_players set role = 'player' where team_id = p_team and role = 'captain'; end if;
  insert into public.team_players (team_id, player_id, role) values (p_team, pid, coalesce(p_role, 'player'))
  on conflict (team_id, player_id) do update set role = excluded.role;
  return pid;
end $$;

-- Reading ------------------------------------------------------------------
-- Public: leagues with their seasons, for the hub's league and season pickers.
create function public.hub_index() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', l.id, 'name', l.name, 'settings', l.settings,
    'seasons', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'title', t.name, 'current', s.current, 'starts_on', s.starts_on)
                 order by s.current desc, s.starts_on desc nulls last, s.created_at desc), '[]')
                from public.hub_seasons s join public.titles t on t.id = s.title_id where s.league_id = l.id))
    order by l.name), '[]')
  from public.leagues l where exists (select 1 from public.hub_seasons s where s.league_id = l.id) $$;

-- Public: everything for one season. Results and stats only for confirmed matches.
create function public.hub_season(p_season uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'season', jsonb_build_object('id', s.id, 'name', s.name, 'league_id', s.league_id, 'current', s.current),
    'teams', (select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'name', t.name, 'tag', t.tag, 'division', t.division,
        'roster', (select coalesce(jsonb_agg(jsonb_build_object('player_id', p.id, 'name', public.hub_name(p.activision_id), 'role', tp.role,
                     'verified', public.hub_verified(s.league_id, p.id)) order by tp.role = 'captain' desc, tp.role = 'sub', p.activision_id), '[]')
                   from public.team_players tp join public.players p on p.id = tp.player_id where tp.team_id = t.id)) order by t.division, t.name), '[]')
      from public.teams t where t.season_id = s.id),
    'matches', (select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'division', m.division, 'week', m.week, 'kind', m.kind,
        'scheduled_at', m.scheduled_at, 'home_id', m.home_id, 'away_id', m.away_id, 'best_of', m.best_of,
        'status', m.status, 'final', m.status in ('confirmed', 'forfeit'),
        'home_maps', case when m.status = 'confirmed' then m.home_maps end, 'away_maps', case when m.status = 'confirmed' then m.away_maps end,
        'winner_id', case when m.status in ('confirmed', 'forfeit') then m.winner_id end, 'confirmed_at', m.confirmed_at,
        'maps', case when m.status = 'confirmed' then (select coalesce(jsonb_agg(jsonb_build_object('n', mm.n, 'mode', mm.mode, 'map', mm.map,
             'home_score', mm.home_score, 'away_score', mm.away_score,
             'stats', (select coalesce(jsonb_agg(jsonb_build_object('team_id', x.team_id, 'player_id', x.player_id, 'gamertag', x.gamertag,
                 'kills', x.kills, 'deaths', x.deaths, 'assists', x.assists, 'damage', x.damage, 'score', x.score) order by x.score desc nulls last, x.kills desc), '[]')
               from public.map_stats x where x.map_id = mm.id)) order by mm.n), '[]')
           from public.match_maps mm where mm.match_id = m.id) else '[]'::jsonb end)
      order by m.scheduled_at nulls last, m.created_at), '[]')
      from public.matches m where m.season_id = s.id and m.status <> 'cancelled'))
  from public.hub_seasons s where s.id = p_season $$;

-- Public: one player's league career, every confirmed map across seasons.
create function public.hub_player(p_league text, p_player uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object('player_id', p.id, 'name', public.hub_name(p.activision_id), 'verified', public.hub_verified(p_league, p.id),
    'teams', (select coalesce(jsonb_agg(jsonb_build_object('team_id', t.id, 'team', t.name, 'tag', t.tag, 'division', t.division, 'role', tp.role,
               'season_id', s.id, 'season', s.name) order by s.created_at desc), '[]')
              from public.team_players tp join public.teams t on t.id = tp.team_id join public.hub_seasons s on s.id = t.season_id
              where tp.player_id = p.id and t.league_id = p_league),
    'maps', (select coalesce(jsonb_agg(jsonb_build_object('match_id', m.id, 'season', s.name, 'season_id', s.id, 'at', m.scheduled_at, 'n', mm.n,
               'mode', mm.mode, 'map', mm.map, 'team_id', x.team_id, 'opp_id', case when x.team_id = m.home_id then m.away_id else m.home_id end,
               'team', (select name from public.teams where id = x.team_id),
               'opp', (select name from public.teams where id = case when x.team_id = m.home_id then m.away_id else m.home_id end),
               'won', (x.team_id = m.home_id) = (mm.home_score > mm.away_score),
               'kills', x.kills, 'deaths', x.deaths, 'assists', x.assists, 'damage', x.damage, 'score', x.score)
               order by m.scheduled_at desc nulls last, mm.n), '[]')
             from public.map_stats x join public.match_maps mm on mm.id = x.map_id join public.matches m on m.id = mm.match_id
             join public.hub_seasons s on s.id = m.season_id
             where x.player_id = p.id and m.league_id = p_league and m.status = 'confirmed'))
  from public.players p
  where p.id = p_player
    and (exists (select 1 from public.team_players tp join public.teams t on t.id = tp.team_id where tp.player_id = p.id and t.league_id = p_league)
      or exists (select 1 from public.map_stats x join public.match_maps mm on mm.id = x.map_id join public.matches m on m.id = mm.match_id
                 where x.player_id = p.id and m.league_id = p_league and m.status = 'confirmed')) $$;

-- Staff or a captain of either team: the full match, including unconfirmed results and screenshot paths.
create function public.hub_match(p_match uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare m public.matches; who text;
begin
  select * into m from public.matches where id = p_match;
  if m.id is null then return null; end if;
  who := case when public.is_staff(m.league_id) then 'staff' when public.is_captain(m.home_id) then 'home' when public.is_captain(m.away_id) then 'away' end;
  if who is null then raise exception 'Only staff or a team captain can open this match.'; end if;
  return to_jsonb(m) - 'reported_by' - 'confirmed_by' || jsonb_build_object('me', who,
    'home', (select jsonb_build_object('id', t.id, 'name', t.name, 'tag', t.tag) from public.teams t where t.id = m.home_id),
    'away', (select jsonb_build_object('id', t.id, 'name', t.name, 'tag', t.tag) from public.teams t where t.id = m.away_id),
    'rosters', (select coalesce(jsonb_agg(jsonb_build_object('team_id', tp.team_id, 'player_id', p.id, 'name', public.hub_name(p.activision_id), 'role', tp.role)), '[]')
                from public.team_players tp join public.players p on p.id = tp.player_id where tp.team_id in (m.home_id, m.away_id)),
    'maps', (select coalesce(jsonb_agg(jsonb_build_object('n', mm.n, 'mode', mm.mode, 'map', mm.map, 'home_score', mm.home_score, 'away_score', mm.away_score, 'shot', mm.shot,
               'stats', (select coalesce(jsonb_agg(jsonb_build_object('side', case when x.team_id = m.home_id then 'home' else 'away' end, 'player_id', x.player_id,
                   'gamertag', x.gamertag, 'kills', x.kills, 'deaths', x.deaths, 'assists', x.assists, 'damage', x.damage, 'score', x.score) order by x.id), '[]')
                 from public.map_stats x where x.map_id = mm.id)) order by mm.n), '[]')
             from public.match_maps mm where mm.match_id = m.id));
end $$;

-- Signed-in player: matches of teams they captain, in seasons of leagues they belong to.
create function public.hub_my_matches(p_league text) returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'season', s.name, 'week', m.week, 'scheduled_at', m.scheduled_at, 'status', m.status,
      'best_of', m.best_of, 'home', h.name, 'away', a.name, 'home_maps', m.home_maps, 'away_maps', m.away_maps) order by m.scheduled_at nulls last), '[]')
  from public.matches m join public.hub_seasons s on s.id = m.season_id
  join public.teams h on h.id = m.home_id join public.teams a on a.id = m.away_id
  where m.league_id = p_league and public.is_member(p_league) and m.status <> 'cancelled'
    and (public.is_captain(m.home_id) or public.is_captain(m.away_id)) $$;

-- Scoreboard screenshots ------------------------------------------------------
-- scoreboards/<league>/<match id>/<file>. Staff of the league, and captains of either team
-- while the match isn't confirmed, can upload. Same people can view. Not public.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('scoreboards', 'scoreboards', false, 15728640, array['image/png', 'image/jpeg', 'image/webp', 'image/heic'])
on conflict (id) do nothing;

create function public.scoreboard_ok(p_name text, p_edit boolean) returns boolean
language sql stable security definer set search_path = public, storage as $$
  select exists (
    select 1 from public.matches m
    where m.id = public.try_uuid(split_part(p_name, '/', 2)) and m.league_id = split_part(p_name, '/', 1)
      and (public.is_staff(m.league_id)
        or ((public.is_captain(m.home_id) or public.is_captain(m.away_id)) and (not p_edit or m.status in ('scheduled', 'reported')))))
    and (not p_edit or (select count(*) from storage.objects o where o.bucket_id = 'scoreboards'
                        and o.name like split_part(p_name, '/', 1) || '/' || split_part(p_name, '/', 2) || '/%') < 30)
$$;
create policy scoreboard_read on storage.objects for select to authenticated
  using (bucket_id = 'scoreboards' and public.scoreboard_ok(name, false));
create policy scoreboard_upload on storage.objects for insert to authenticated
  with check (bucket_id = 'scoreboards' and public.scoreboard_ok(name, true));
create policy scoreboard_delete on storage.objects for delete to authenticated
  using (bucket_id = 'scoreboards' and public.scoreboard_ok(name, true));

-- Privileges and row-level security --------------------------------------------
revoke all on public.hub_seasons, public.teams, public.team_players, public.matches, public.match_maps, public.map_stats from anon, authenticated;
grant all on public.hub_seasons, public.teams, public.team_players, public.matches, public.match_maps, public.map_stats to service_role;

grant select, delete on public.hub_seasons, public.teams, public.team_players, public.matches to authenticated;
grant insert (league_id, name, title_id, starts_on, current), update (name, title_id, starts_on, current) on public.hub_seasons to authenticated;
grant insert (league_id, season_id, name, tag, division), update (name, tag, division) on public.teams to authenticated;
grant update (role) on public.team_players to authenticated;
grant insert (league_id, season_id, division, week, kind, scheduled_at, home_id, away_id, best_of, note),
      update (division, week, kind, scheduled_at, home_id, away_id, best_of, note) on public.matches to authenticated;

alter table public.hub_seasons enable row level security;
alter table public.teams enable row level security;
alter table public.team_players enable row level security;
alter table public.matches enable row level security;
alter table public.match_maps enable row level security;
alter table public.map_stats enable row level security;

create policy hub_seasons_staff on public.hub_seasons for all to authenticated using (public.is_staff(league_id)) with check (public.is_staff(league_id));
create policy teams_staff on public.teams for all to authenticated using (public.is_staff(league_id)) with check (public.is_staff(league_id));
create policy team_players_staff on public.team_players for all to authenticated
  using (public.is_staff(public.team_league(team_id))) with check (public.is_staff(public.team_league(team_id)));
create policy matches_staff on public.matches for all to authenticated using (public.is_staff(league_id)) with check (public.is_staff(league_id));
-- match_maps and map_stats: no direct access. Written by hub_save_result, read through hub_* functions.

revoke all on function public.hub_save_result(uuid, jsonb, boolean), public.hub_set_status(uuid, text, uuid), public.hub_add_player(uuid, text, text),
  public.hub_match(uuid), public.hub_my_matches(text), public.is_captain(uuid), public.team_league(uuid), public.hub_verified(text, uuid),
  public.scoreboard_ok(text, boolean), public.hub_guard(), public.hub_audit() from public, anon;
grant execute on function public.hub_save_result(uuid, jsonb, boolean), public.hub_set_status(uuid, text, uuid), public.hub_add_player(uuid, text, text),
  public.hub_match(uuid), public.hub_my_matches(text), public.is_captain(uuid), public.team_league(uuid), public.scoreboard_ok(text, boolean) to authenticated;
grant execute on function public.hub_index(), public.hub_season(uuid), public.hub_player(text, uuid), public.hub_name(text), public.hub_norm(text) to anon, authenticated;
grant execute on function public.hub_guard(), public.hub_audit(), public.hub_verified(text, uuid) to service_role;

commit;
