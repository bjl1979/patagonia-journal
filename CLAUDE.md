# Field Journal (multi-trip travel & wildlife journal — started for Patagonia)

Bobby's offline travel and wildlife diary for his Patagonia photography trip (from 30 Nov 2026, ~10–12 days).
Long-term goal: turn the journal into a photography book.

## How it's built
- Plain HTML/CSS/JS progressive web app, no build step, no framework. Hosted on GitHub Pages.
- Installs to the home screen on iPhone (Safari → Share → Add to Home Screen) and Android (Chrome → Install app).
- All data is stored on the phone in IndexedDB (`db.js`). Nothing is sent to any server.
- `sw.js` caches the app so it opens with no signal. **Bump `CACHE` in sw.js and `APP_VERSION` in app.js on every change.**
- Files: `index.html` (layout), `styles.css`, `app.js` (all app logic), `db.js` (storage), `utils.js` (EXIF reader, photo resize, zip writer/reader),
  `sync.js` (Supabase cloud sync, plain fetch), `config.js` (Supabase URL + anon/publishable key — public by design; never the service_role key),
  `setup.sql` (tables, RLS, private `journal` storage bucket — paste into Supabase SQL Editor),
  `weather.js` (Open-Meteo forecast + per-entry/day weather; golden hour from a solar-elevation calc),
  `plans.js` (Plans tab: sections + checklist items),
  `camera.js` (in-app camera via getUserMedia; ImageCapture.takePhoto where available, else video frame),
  `trips.js` (multi-trip: My trips home, trip rows, cover photos, open/switch trip).

## Cloud sync (v1.2.0)
- Offline-first. Every local change sets `dirty: true`; deletes are tombstones (`deleted: true`, media blob dropped) so they sync.
- Sync order (v1.2.2): pull entries/media changed since `cloudCursor` (server_ts, 10 s overlap) → push entries → upload media files + rows → download missing files.
  Pull-first means a newer cloud edit replaces an older phone copy before anything uploads.
- Items saved before sync existed have `dirty` undefined (and media no `uploaded`) — these count as needing upload.
- Conflicts: newer `updated` wins. Triggers: app open, back online, visible again, 2.5 s after a save, every 5 min, "Sync now".
- Auth: email + password user created in the Supabase dashboard (sign-ups disabled). Session stored in IndexedDB settings; refresh token keeps it signed in.
- "Free up space": photos already uploaded keep only a 480 px `thumb` (`offloaded: true`); full copy fetched from cloud on demand (gallery, backup export).
- Tested against a local mock of the Supabase endpoints with two simulated phones (iPhone + Android).

## Data model
- Entry: id, at (epoch ms), tz, offsetMin, device, text, species[], place, lat/lon/acc/alt, created, updated.
- Media: id, entryId, kind (photo|audio), mime, blob, takenAt, durationSec, originalName, species (set = ID photo for that species tag; one per species per entry; never moves the entry's time).
- Photos are resized to max 2048px JPEG on capture. Gallery photos use their EXIF time and GPS.

## Backup format (important for Phase 2)
Store-only zip: `journal.json` (all entries + media index), `journal.md` (readable day-by-day text),
`media/YYYY-MM-DD_HHMM_<species-or-place>_<kind>_<id>.<ext>`. Import merges by entry id (newer `updated` wins),
which is how two phones (iPhone + Android) are combined.

## Phases
- **Phase 1 (done, v1.0.0):** capture — voice, text, photo; auto time + GPS; species tags and life list; day timeline with trip-day numbers; backup and merge.
- **Phase 2 (after the trip):** book builder. Transcribe voice notes, match Bobby's edited camera photos to entries by capture time
  (camera clock must match phone; time-zone offset may need correcting), and generate a draft photography-journal layout with chosen photos.

## Where we left off
- 2026-11-07: Phase 1 built and tested end to end in a mobile browser emulator. Pushed to github.com/bjl1979/patagonia-journal
  (public), GitHub Pages enabled from `main` / root. Live at https://bjl1979.github.io/patagonia-journal/.
  Next: Bobby installs on iPhone + Android and does a real-world field test before 30 Nov; fix anything that comes up.
- 2026-11-07 (v1.0.1): iPhone field-test fix — editor Save button was off screen. Editor is now a full-screen page with notch padding,
  plus a second Save at the bottom. Service worker switched to network-first so updates reach phones on next open.
- 2026-11-07 (v1.1.0): species ID photos — 📷 on each species tag in the editor, avatars on timeline chips, thumbnails + per-species gallery on Species tab.
- 2026-11-07 (v1.2.0): cloud sync built and tested on mock. OneDrive stays the archive via Save backup.
- 2026-11-07 (v1.2.1): config.js connected to Bobby's Supabase project (mwtnoarhuizfozvnolci). The Claude workspace cannot reach supabase.co
  (proxy blocks it), so real-sync checks happen on Bobby's phones. Next: confirm setup.sql run + user created + sign-ups off; sign in on both phones.
- 2026-11-07 (v1.2.2): real-phone bug — Android entries made before sync (no `dirty` flag) never uploaded while badge said synced. Fixed: undefined dirty = needs push; sync now pulls before pushing.
- 2026-11-07 (v1.2.3): Android species ID photo showed gallery only (newer Android picker hides camera). Non-iOS now gets a Take photo / Choose from gallery menu; iOS keeps its native sheet.
- 2026-11-07 (v1.2.4): delete needs two confirmations (confirm, then type DELETE). Media tombstones now keep only id/entryId/kind/mime.
- 2026-11-07 (v1.3.0): Journal shows one day at a time (today by default; follows today until another day is picked), day strip with counts + swipe, dark day summary card (route, entries/species/photos/voice), entries morning→evening. New Calendar tab: weeks with trip days/entries/today only, counts per day, busiest in amber, tap → opens day in Journal; trip totals + best day. Setting: trip length (default 12). Saving jumps to the entry's day.
- 2026-11-07 (v1.4.0): Map tab — Leaflet bundled in vendor/leaflet (offline). Whole trip = coloured line per day + dashed day links + colour key; single day = numbered stops; popups with photo/species and Open this day; Map (OSM) / Terrain (OpenTopoMap); km between entries. sw.js caches viewed tiles (field-journal-tiles, max ~4000) — no bulk prefetch (OSM policy).
- 2026-11-07 (v1.4.1): real-phone surprise — old gallery photo (EXIF 5 Jul, Doha GPS) silently moved a new entry to July. Now asks first (OK = photo's date/place, Cancel = now); EXIF GPS only auto-used for photos taken in the last 30 min. Entry date/time editable in the editor (tap ✎).
- 2026-11-08 (v1.5.0): tapping an entry opens a read-only view (photos swipeable, place, text in serif, voice players, species with ID photos, Edit top-right + Edit entry at bottom). Full-screen lightbox for photos and ID photos (swipe/arrows, tap to zoom; fetches full photo from cloud if freed).
- 2026-11-08 (v1.5.1): Android showed Chrome's 'You're offline' page. Could not reproduce (works offline in emulated GitHub Pages incl. after update); only failing case found = opening …/patagonia-journal without trailing slash (outside SW scope). Hardened sw.js: navigation handled separately (no RequestInit on navigate requests), fresh precache with cache:'reload', core files atomic, ignoreVary, redirected responses cleaned, old caches deleted only when new one complete, 3 s timeout + 60 s 'network dead' fast path, friendly fallback page. Backup tab shows 'Ready to use offline' check; storage.persist() at boot.
- 2026-11-08 (v1.5.2–1.5.3): Android 'can't install' after uninstalling old app; Chrome installability check passes (no errors). Added manifest id + maskable icon, then an Install bar (beforeinstallprompt → prompt()) under the header and an Install card in Backup; hidden when running installed; iOS shows Add to Home Screen steps.
- 2026-11-08: Android install works via Install bar; installed app appears in app drawer as "Journal" (short_name). Offline confirmed working on Bobby's phones.
- 2026-11-08 (v1.6.0): Weather tab (Backup moved to ⚙ gear in header; tabs: Journal, Calendar, Map, Weather, Species). Open-Meteo, no key, timeformat=unixtime, timezone=auto.
  Forecast at GPS (fallback: last entry) saved in settings `wxForecast` (16 days) → offline uses saved hourly for "now"; expired forecast hides forecast sections.
  Per-entry/day weather fetched per day+0.1° cell into settings `wxDays` (local only, NOT synced — avoids overwriting edits from the other phone); shown on day card,
  entry view, Trip weather list, and exported in backup journal.json as entry.weather. Workspace can't reach open-meteo; tested with wxmock.mjs.
- 2026-11-09 (v1.7.0): Plans tab (6 tabs; tab bar scrolls if too narrow). Bobby wants NO dates/reminders — plans are ideas & lists (things to buy, shot ideas, packing).
  Rows live in the `entries` store/table with kind 'plan-section' | 'plan-item' (sectionId, text, note, done, heading, order) so they sync with no setup.sql change;
  one row per item so ticks on two phones merge. liveEntries() excludes plan rows (journal/calendar/map/weather never see them). Templates: Blank, Things to buy,
  Shot ideas, Packing (‘# ’ lines = headings). Item sheet: edit text/note, move up/down, delete. Section ⋯: rename/icon, untick all, remove ticked, delete (type DELETE).
  Tapping Plans tab again returns to the section list. Backup journal.json has `plans`.
- 2026-11-28 (v1.8.0): real-phone bug 2 days before the trip — Photo button handed over to the phone's camera app (file input capture); on return the
  photo wasn't saved and the new entry was gone (phone closed the PWA in the background while the camera was open). Fix: in-app camera (multi-shot, Done,
  flip, 'Use the phone's camera app instead' fallback; species ID photo = single shot) for the Photo button, editor 📷 Camera and species 'Take photo'
  (species 📷 now shows the Take photo / Gallery menu on iPhone too). Unsaved entry auto-saved as settings `draft` (text, place, species, photos, voice,
  time) on every change + when the app goes to background; restored on next open; cleared on Save/Cancel. Cancel on a new entry with content asks first.
  If camera permission is blocked → toast, then 📷 Camera opens the phone camera (draft saved first).
- 2026-11-29 (v1.8.1): pinching on the in-app camera zoomed the whole page. Now pinch zooms the camera (hardware zoom via applyConstraints where the phone offers it, else digital centre-crop on capture, preview scaled), 1×/2×/5× buttons, zoom label; page zoom blocked (.cam touch-action:none, touchmove preventDefault, iOS gesture* preventDefault, viewport maximum-scale=1).
- 2026-11-30 (v1.9.1): Expenses tab REMOVED (v1.9.0 reverted) — Bobby meant it for his separate Voyager Vault app (repo bjl1979/voyager-vault),
  not this journal. liveEntries() keeps filtering any row with a `kind`, so an `exp-me` row that may already have synced stays hidden.
  The removed expenses.js is in git history at commit 70fe1d4 if it's ever wanted again.
- 2026-11-30 (v2.0.0): MULTI-TRIP. Trip = row in `entries` with kind 'trip' {name, where, start 'YYYY-MM-DD', length days, coverId}. Journal entries and
  plan sections carry `tripId`; rows WITHOUT tripId belong to 'trip-legacy' (= Patagonia, auto-created from the old tripName/tripStart/tripLength settings
  with fixed id and updated:1 so both phones make the same row and real edits win). Trips.tripOf(e) = e.tripId || 'trip-legacy'.
  The rest of the app still reads the current trip from settings.tripStart/tripLength/tripName (Trips.apply sets them) → day numbers, calendar, map work unchanged.
  renderAll filters entries to the current trip; Plans.load filters sections by trip. Boot: a trip 'on now' opens directly, else My trips home (fixed overlay).
  Cover photo: media row kind 'cover' (entryId = trip id, synced like photos) or an existing photo id from the trip; fallback = trip's first photo.
  Editor has a Trip picker (when >1 trip) to move an entry. ⚙ 'This trip' card edits current trip. Backup: all trips or this trip only (journal.json has trips + scope).
  Delete trip = confirm + type DELETE; tombstones its entries, media, plans and own cover. Booklet maker (PDF per trip) planned for AFTER the Patagonia trip.
- 2026-11-30 (v2.0.1): Bobby: every open should land on the active trip, else My trips. Cold start already did; now also on returning from background
  after ≥2 min away (trips.js wireResume/landOnActive): trip on now → opens it (if on another trip or home), none → My trips. Skipped while busy
  (editor, entry view, camera, lightbox, viewer or any .chooser-backdrop sheet open). Short app switches (<2 min) don't move him. Tested in resume.mjs.
- 2026-11-30 (v2.0.2): header was wrapping on Bobby's Android (big text): title split 'Day / 1', sync badge 2 lines. Header is now a 2-row grid —
  row 1: ‹ My trips … ● sync status ⚙ (nowrap); row 2: trip title full width, one line (clamp 20–26px, ellipsis if still too long).
- 2026-11-30 (v2.0.3): Weather hero 'updated HH:MM' pill now has a ↻ Update now button (#wxNow, force refresh, spins while fetching, toast result;
  shown whenever online, even when the forecast is stale). Pill needs z-index above .loc or taps miss. Tested in wxnow.mjs.
- 2026-11-30 (v2.0.4): Bobby in Chile saw the weather 'updated' time as Doha-like clock time vs local 5:30. The pill now says 'updated just now / N min ago'
  (no clock time → no time-zone confusion). Sunrise/sunset/hours still show the forecast location's local time.
- 2026-12-01 (v2.1.0): Bobby's OWN logo ('JOURNAL — MY DAILY LOG', silhouette writing on a hill arc; he made it). Vector-traced (potracer) to icons/logo.svg;
  app icons (192/512/apple-touch/maskable) = figure+arc on #f2f2f0. My trips header is now light #f2f2f0 with the full logo, gear top-right, theme-color
  switches light on home / dark in a trip. Manifest background_color #f2f2f0 (Android splash). Don't redesign the logo — it's his.
- 2026-12-01 (v2.1.1): Android launch screen still showed the old icon (WebAPK keeps install-time icon). Icon/manifest URLs now ?v=2 so Chrome sees new files;
  real fix on phone = Chrome's update prompt (can take ~a day) or uninstall + reinstall after 'synced'.
- 2026-12-02 (v2.1.3): ⚙ on My trips opened Patagonia's settings. Now html.app-settings mode: title 'Settings', no tabs, no 'This trip' card,
  no 'this trip only' backup, header ⚙ hidden; '‹ My trips' goes back. Cleared by showHome/open. ⚙ inside a trip unchanged. Tested in appset.mjs.
- 2026-12-02 (v2.2.0): Species tab: 'All species | By day' toggle (remembered in localStorage spMode). By day = day cards newest first, tap to
  expand/collapse (latest day open at first), Expand/Collapse all, per-day ⧉ copy, 'new' badge = first sighting of the trip that day. ⧉ Copy list / Copy all days
  → plain text (copyText(): clipboard API → execCommand → share sheet). Tested in spday.mjs.
- 2026-12-03 (v2.2.1): Bobby thought the map was plotted in reverse. Order was already oldest→newest (sorted by at, grouped by entryDay), but lines had no
  direction. Added arrows mid-leg (.arrow divIcons, skip legs <150 m) + Start / Latest (or End for past days) tags on first/last stop. NEVER set position on .pin —
  it overrides .leaflet-marker-icon absolute and detaches markers from the line. Tested in maporder.mjs (shuffled entries).
- 2026-12-03 (v2.3.0): web reference pictures for species (spref.js). Wikipedia REST summary (exact title, follows redirects) → else search '<name> animal'
  then '<name>' (pageimages 480px); blob saved per phone in settings 'spref:<lowercase name>' + 'spRefIndex' (NOT synced). Queued on render/editor; fetched when online
  ('online' event). Priority: own ID photo > web picture (marked 'WEB' / dashed avatar / 📷 badge in editor). Viewer shows credit + 'Wrong picture? Remove it' (hidden,
  never refetched). No picture found → retry after 7 days. ⚙ Settings checkbox 'Show web pictures of species' (spRefOn). Not for the book — Bobby's own photos only.
  Workspace can't reach Wikipedia; tested with mocks in spref.mjs.
- 2026-12-03 (v2.3.1): wantSpeciesPictures() — fetch web pictures for species in ALL trips (not just the open one), skipping species that already have
  Bobby's own ID photo anywhere (case-insensitive); editor skips species with an ID photo in that entry. Tested in spref2.mjs.
- 2026-12-03 (v2.3.2): Bobby: pictures not added to existing species on his phone (cause unknown — can't reach Wikipedia from workspace). Changes: thumbnails
  now requested at 330px (Wikimedia standard width; 480 isn't and may be throttled) with fallback to the URL as given; SpRef.run() is one shared awaitable loop;
  ⚙ Settings shows 'N saved · N not found · last problem: …' (#spRefStatus) + 'Fetch species pictures now' (retries not-found too, toasts result/error).
  If it still fails, ask Bobby for the status line text. Tested spref.mjs, spref2.mjs, spref3.mjs (429 then recovery).
- 2026-12-08 (v2.4.0): Species search (#spSearch in a static .sp-search wrapper; only #spBody re-renders so typing keeps focus; filters All and By day —
  By day shows only matching days, opened, matching rows). Species page (openGallery) now always opens: ID photos / web picture / 'no ID photo yet', then
  'Seen in N entries' rows (Day · date · time, place, text snippet; newest first) → tap closes viewer and openView(id). speciesEntries built in renderSpecies
  (current trip only). Tests now in scratchpad spsearch.mjs (container was reset; symlink node_modules → npm root -g for playwright ESM import).
- 2026-12-09 (v2.5.0): Species tab refactor — speciesModel() (search + New only) feeds the list, Copy (speciesText) and PDF. 'All | New only' toggle
  (localStorage spNew): new = not logged on any EARLIER trip (priorSpecies, computed in renderAll from other trips' entries before this trip's start);
  By day + New only shows each such species on the day first seen. ⤓ PDF → #pdfChooser 'With pictures' / 'Without pictures (list only)'; jsPDF 2.5.2 bundled
  at vendor/jspdf (lazy-loaded, in sw EXTRA); follows current view/filters; pictures = own ID photo else web picture (marked WEB + footnote); 22 mm square
  thumbs via canvas; share sheet (navigator.share files) else download. No other PDF export exists yet — trip booklet still planned after the trip.
  Tested in scratchpad sppdf.mjs (+ pdftoppm render).
- 2026-12-09 (v2.5.1): new-species COUNT shown: badge on 'New only' button, summary line ('6 species logged · 5 new' / '5 new species of 6'),
  By day meta, Copy header and PDF header. nNew = species in this trip not logged on earlier trips (ignores search). Per-day 'new' badge now uses the same rule.
- 2026-12-09 (v2.5.2): 'All' button also shows a count badge (total species this trip), next to 'New only' badge.
