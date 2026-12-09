# RankVerify — league eligibility screening

A website for FOCUS League and Blacksite COD League. Players sign in with Discord, register their Activision ID and submit their rank history with proof. Staff verify it, and admins sign off. Access comes from each person's roles in each league's own Discord server. Every check records who verified each season, what proof they used, and who signed off, in a log that can't be edited from the site. Records are kept per title (starting with MW4), and every past title stays on the player's profile.

**What it costs:** nothing to start. It uses GitHub Pages (free hosting), Supabase (free database, sign-in and file storage) and a free Discord application.

---

## How it works

| Piece | Job |
|---|---|
| **Website** (`docs/`) | Player screens (profile, submissions, uploads) and staff screens (checks, players, sign-off queue, activity log, policy). |
| **Discord sign-in** | Proves who someone is, and lets the site read *their own* roles in each league server. No bot is needed. |
| **Database** (`supabase/schema.sql`) | Stores checks and enforces the rules: staff only see their own league, seasons lock after submission, and every verification is stamped with the person who ticked it. |
| **Server function** (`supabase/functions/api/index.ts`) | Refreshes roles at sign-in, runs the official screening when a check is submitted, handles admin sign-off, and posts to Discord log channels. |

**Access:** a Discord admin role in a league gives admin access (sign-off, policy, activity log, identity tools). A staff role gives staff access (review submissions, run checks). Any other member of the server signs in as a player, unless you list player role IDs to limit it. Roles are re-read at every sign-in. Access lasts 24 hours, then people sign in again, so removing someone's Discord role removes their access within a day.

**Player flow:** a player signs in → adds their Activision ID → *New submission* → lists their seasons with peak rank, W/L and a screenshot for each season (plus optional Twitch/YouTube/Discord links for staff) → *Send to staff*. After that they can't edit it unless staff send it back with a message. Players see their status, the final decision and any message from staff. They never see staff notes, screening flags or who verified what.

**Staff flow:** submissions appear under *Waiting for staff*. Staff check each season against the proof and tick *Verified* (their name is stamped on it), or *Send back to player* with what to fix. Then they *Submit for screening* → *Passed screening* (spot-check these) or *Needs sign-off* → an admin approves (Eligible) or denies (Ineligible) with an internal note and an optional message to the player → *Final*. Staff can also start a check themselves for a player who hasn't signed up. Every step goes in the activity log and, if set up, the league's Discord log channel.

**Players and titles:** each real player has one record that follows them across titles. Every Activision ID they've used stays on it, so an ID change doesn't lose their history. Each check belongs to a title. When a new title launches, add it with `supabase/titles.sql`, then each league admin switches *Policy → Current title*. New checks then start fresh on the new title, and older titles show as history (flagged if a past peak is above the ceiling, but not counted unless the admin ticks that title). Staff see a player's whole history, grouped by title, on their profile page.

---

## Setup

Allow about an hour. Steps 1–3 and 7 work fine on a phone. Steps 4–6 involve copying keys between sites, which is easier on a computer.

### 1. Get approval and collect IDs

1. Message the FOCUS and Blacksite owners: what the site does, that it reads staff roles at sign-in, and where players' proof is stored. Ask each for an optional log channel webhook (step 7).
2. In Discord: **Settings → Advanced → Developer Mode** on.
3. For each league, write down:
   - **Server ID:** long-press the server icon → *Copy Server ID*.
   - **Admin role ID(s)** and **staff role ID(s):** *Server Settings → Roles* → long-press a role → *Copy Role ID*.
   - **Optional player role ID:** only if you want to limit player sign-in to a role (e.g. "Registered"). Leave it out to let any server member sign in as a player.

### 2. Create the Supabase project

1. Sign up at **supabase.com** → *New project*. Pick a region near your players (e.g. West US) and save the database password somewhere safe.
2. Open **Project Settings → API keys** (or *Data API*). Copy the **Project URL** and the **anon** key. If you see *Legacy API keys*, use the anon key there; otherwise use the *publishable* key.

### 3. Set up the database

1. Supabase → **SQL Editor → New query**. Paste all of `supabase/schema.sql` → **Run**. You should see *Success*.
   This also adds MW4 (the current title) and BO7 (so players can list earlier seasons as history).
2. Open `supabase/leagues.sql`, replace every `PASTE_…` value with the IDs from step 1, paste it into a new query → **Run**. It refuses to run while any placeholder is left, which protects you from typos.

### 3b. Run the updates
In the SQL Editor, run these in order (each once):
1. `supabase/update-2.sql`: per-season K/D, player details (CMG, FACEIT, Pro Points, yes/no questions), Provisional decisions and the public Requirements page.
2. `supabase/blacksite-first-season.sql`: Blacksite counts BO7 seasons, with BO7 S4 review-only.
3. `supabase/update-3.sql`: caps uploads at 20 files per submission.
4. `supabase/focus-season1.sql`: **only after FOCUS is added in `leagues.sql`**. Sets Open / Uppers / Lowers, their restrictions and the Season 1 announcement.
5. `supabase/screenshot-scan.sql`: BO7 Season 2 and Season 3 need a Combat Record screenshot that the site reads (see *Screenshot reading* below).
6. `supabase/blacksite-vod.sql`: Blacksite requires a VOD rank check for every season — a Twitch, YouTube or Medal link. Players can’t send without one and staff can’t tick *Verified* without one. Any league can turn this on or off under **Policy → Title and seasons**. Redeploy the `api` function after pulling this change.

7. `supabase/league-hub.sql`: the **League Hub** — seasons, teams, rosters, schedule, results, player stats and the public stats pages at `/stats/`. Captains report matches with scoreboard screenshots; staff confirm them. See *League Hub* below.

### 4. Create the Discord application

1. Go to **discord.com/developers/applications** → *New Application* → name it *RankVerify*.
2. **OAuth2** page: copy the **Client ID**. Click *Reset Secret* and copy the **Client Secret**.
3. Under **Redirects**, add `https://YOUR-PROJECT-REF.supabase.co/auth/v1/callback` (your Project URL from step 2, with `/auth/v1/callback` on the end) → *Save*.

### 5. Turn on Discord sign-in in Supabase

1. Supabase → **Authentication → Sign In / Providers → Discord**. Turn it on, paste the Client ID and Client Secret → *Save*.
2. Supabase → **Authentication → URL Configuration**. Set **Site URL** to your website address from step 6 (e.g. `https://yourname.github.io/rankverify/`) and add the same address under **Redirect URLs**. You can come back and fill this in after step 6.

### 6. Put the website online (GitHub Pages)

1. Sign up at **github.com** → *New repository* → name `rankverify`, **Public** → *Create*.
2. Upload this whole project: *Add file → Upload files*. Keep the folders (`docs`, `supabase`, `tools`). Or have Claude push it for you if GitHub is connected to your chat.
3. Edit `docs/config.js` on GitHub (pencil icon). Paste your Project URL and anon/publishable key → *Commit*. This key is safe to publish; the database rules decide what it can do.
4. Repository **Settings → Pages** → *Deploy from a branch* → branch `main`, folder **`/docs`** → *Save*. After a minute your site appears at `https://YOUR-GITHUB-NAME.github.io/rankverify/`.
5. Go back to step 5.2 and make sure that address is saved.

### 7. Deploy the server function

1. Supabase → **Edge Functions → Deploy a new function → Via editor**.
2. Name it exactly **`api`**. Replace the sample code with all of `supabase/functions/api/index.ts` → **Deploy**.
3. Supabase → **Edge Functions → Secrets** → add `SITE_URL` = your website address (so Discord posts link back to the check).
4. **Optional log channels:** in each league server, *Channel Settings → Integrations → Webhooks → New Webhook → Copy Webhook URL*. Paste them into the commented block at the bottom of `supabase/leagues.sql`, remove the `--` from those lines, and run it again.

### 8. Test it

1. Open your site → **Sign in with Discord** → approve. Discord will ask to read your server member info; that's how roles are checked.
2. You should see both leagues in the switcher, with *Sign-off queue*, *Activity log* and *Policy* tabs where you're an admin.
3. Ask a trusted member without a staff role to sign in as a player, add their Activision ID and send a test submission with a screenshot.
4. As staff: open it from *Waiting for staff*, send it back once with a message, let them resend, verify the seasons, submit, then sign off as admin with a message. Check that the player sees the decision and that the activity log shows every step.
5. Ask one staff member from each league to sign in and confirm they only see their own league.
6. On your phone: open the site → Share → **Add to Home Screen** so it opens like an app. Share the link with players in each league's announcements.

---

## Day to day

- **Players:** *My profile* (Activision ID) → *New submission* → add every season and its proof → *Send to staff*. Check back for the decision.
- **Staff:** work through *Waiting for staff* on the Checks page. Tick **Verified** only after checking the proof (your name is stamped on it). Use *Send back to player* when proof is missing. *New check* is for players who haven't signed up; it warns you if the ID already has a record.
- **Admins:** work through the **Sign-off queue**, and open a few *Recent passes* each week to spot-check them. Use the **Activity log** filter to review one staff member's work.
- **ID changes and duplicates:** when a player changes their own ID in *My profile*, the old one stays on their record. Admins can also open a player's profile → *Identity tools* to add an ID or merge a duplicate record. Both are logged.
- **Changing rules:** *Policy* tab (current title, which titles count, ceilings, minimum games, qualifying seasons, win-rate threshold, review-only seasons). Each league has its own settings, and changes apply to new screenings only.
- **New title launch:** edit and run `supabase/titles.sql` (name and rank list), then switch *Policy → Current title* in each league.
- **Changing who has access:** change roles in Discord. To use different roles, update `leagues.sql` and run it again.

## Screenshot reading

For the seasons listed under *Policy → Require a Combat Record screenshot* (BO7 S2 and S3 to start):

- The player attaches a screenshot (or a video file) of **Combat Record → Ranked Play** with that season's tab selected. For videos, the site steps through the frames until it finds that season. The site reads it on their device (nothing is sent anywhere else): the selected tab, wins, losses, eliminations, deaths, and the W/L and K/D ratios.
- It checks the math: wins ÷ losses must match the W/L shown, eliminations ÷ deaths must match the K/D shown, and wins + losses can't be more than games played.
- **Wrong season, Lifetime selected, not Ranked Play, unreadable, or math that doesn't add up → the screenshot is refused** and the player is told what to fix.
- When it passes, wins, losses and K/D fill in automatically and **lock**. Players can't type them for these seasons.
- *Send to staff* stays blocked until every required season has a passing screenshot. The server checks this again when the player sends.
- **Links (Twitch, YouTube, Discord)** live in the *Extra proof links* section at the bottom of the form. They're optional and don't count as proof: every season needs a screenshot, and a link never unlocks W/L or K/D. Staff use links to double-check a season that looks off.
- **Phone photos or videos of a TV/monitor:** the site finds the screen in the photo and tries to read it. If it can't read everything, the photo is still accepted (unless it clearly shows the wrong season or Lifetime), the player types W/L and K/D, and the season is flagged "phone photo or video, not read" so staff check the numbers against it by hand.
- Staff see "Read by RankVerify: Season 02 · 93–70 · …" under each read screenshot. Staff still verify each season themselves: a carefully edited image can pass the math, and the Combat Record screen doesn't show the player's Activision ID or peak rank.

Tips for players: use the original screenshot (not a resized or cropped copy), keep the cursor off the season tabs, and include the whole screen.

## Troubleshooting

| Problem | Fix |
|---|---|
| "No league access" | Check the person is in the league's Discord server (and has the player role, if you set one), and that the role IDs in `leagues.sql` are right. Then have them tap *Refresh with Discord*. |
| Staff member only sees player screens | Their staff role ID isn't in `staff_role_ids` for that league. Fix `leagues.sql`, run it again, and have them sign in again. |
| "That Activision ID is linked to another account" | Someone else registered that ID. An admin can check the player's profile and activity log, and merge or fix the records. |
| Discord says "Invalid redirect" | The redirect in step 4.3 must exactly match your Supabase Project URL + `/auth/v1/callback`. |
| Sign-in returns to the wrong page | Fix the Site URL / Redirect URLs in step 5.2. |
| Submit or sign-off fails | Supabase → Edge Functions → `api` → **Logs**. Make sure the function is named `api`. |
| Site says "Almost there" | `docs/config.js` still has the placeholder values. |
| Site stopped working after a quiet week | Free Supabase projects pause when idle. Open the Supabase dashboard and restore the project. |

## Changing the screening rules in code

The rules live in `docs/rankverify.js`. After editing it, run `node tools/build-function.mjs` to copy them into the server function, then paste the new `supabase/functions/api/index.ts` into the `api` function and deploy. The website preview and the official screening always use the same rules.


## League Hub (public stats)

Public pages at **`/stats/`** (no sign-in): Overview, Standings, Schedule, Results, Leaders, Teams, plus a page for every team, player and confirmed match. Works for every league that has a season, with a league and season picker.

**Staff** (app → *League hub*): add a season, add teams by division, add players by Activision ID and set one captain per team, then build the schedule. Results a captain reports show under *Results to confirm*. Open one, check the numbers against the scoreboard screenshots, fix anything, and tap *Confirm result*. Staff can also enter results themselves, record forfeits, cancel or reopen a match.

**Captains** (app → *My matches*): open the match, enter each map's mode, map and score, add the end-of-game scoreboard screenshot, tap *Read scoreboard* to fill in kills and deaths (read on the phone, nothing is sent anywhere), check every number, and send it to staff.

**What's public:** in-game names (the Activision ID without the #numbers), rosters, confirmed results and stats, and a ✓ with the division a player was verified for. Screenshots, VODs, rank-check details and staff notes stay private. Nothing shows until staff confirm it.

**Standings:** series wins, then map differential, maps won, head-to-head. Forfeits count as a series result with no maps. Playoff matches don't count toward standings.

**Scoreboard reading** finds each rostered player's row and reads the numbers under the column headings it recognises (Score, Kills/E, Deaths/D, Assists/A, Damage). It's a helper, not proof: always check its numbers. Send a few real end-of-game screenshots from your title to tune it.

Optional league settings (in `leagues.settings`): `hubModes` (list of modes, default Hardpoint, Search & Destroy, Overload, Control) and `hubMaps` (map names suggested when typing).
