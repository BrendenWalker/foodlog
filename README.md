# Calorie Tracker

A small calorie tracker you can install on an iPhone. It works offline and keeps your foods and history on the phone. No account.

**[Install Calorie Tracker](https://brendenwalker.github.io/foodlog/)**

Contributing, branches, and releases: [CONTRIBUTING.md](CONTRIBUTING.md).

## Add to your Home Screen

1. Open the link above in **Safari**.
2. Tap the Share button.
3. Tap **Add to Home Screen**.
4. Open **Calories** from your Home Screen.

After that first open, tracking works without a network connection.

## Features

- **Today** — Daily progress vs target, remaining calories by meal window, quick add, recently used foods, and today’s entries with undo.
- **Active energy** — Optional Apple Health Active Energy for today; the food budget becomes sedentary base plus that number (manual field, Shortcut → PWA URL, or Shortcut → sync server).
- **Add from Library** — Search and filter the library to log a food or meal; serving size can be scaled unless the category is fixed-amount.
- **Library** — Save foods with name, serving, calories, and category; search and filter by category; edit or delete items.
- **Meals** — Build a meal from gram-weighted foods, keep a draft on the phone, log it to today, or save it to the library for reuse.
- **Categories** — Organize foods; mark a category Fixed amount so those foods always log at their saved size.
- **Calorie target** — Manual daily target, or calculated from profile, activity, and desired weekly loss (Mifflin–St Jeor), with optional trend-based stepping.
- **Meal distribution** — Split the day into breakfast, lunch, and dinner percentages and start times for pacing on Today.
- **Weight** — Log weigh-ins (manual or Shortcut → sync from Apple Health Body Mass), see 7- and 30-day rates and a trend chart, and track target-weight goals.
- **Import / Export** — Download or restore a JSON backup of foods, meals, entries, targets, weights, goals, active energy, categories, and distribution.
- **Offline PWA** — Installable shell that works without a network after the first load; data stays on the device.
- **Sync Settings** — Optional link to a small sync server so phone and desktop stay aligned, including an offline change queue.

## Active energy from Apple Health

A PWA cannot read HealthKit directly. You can still raise today’s budget with Active Energy:

`budget = sedentary base + Active Energy so far`

Each update should send Health’s **cumulative** total for today (replace, not stack). The day is overwritten, so running a Shortcut several times is safe.

- **Manual:** On Today, enter the Active Energy kcal from the Health app and Save. Clear the field and Save to remove it.
- **Shortcut → PWA URL:** Opens the site and writes into that browser’s storage.
- **Shortcut → sync server:** Writes into your user partition; any device with Sync enabled picks it up on the next sync. Prefer this if you use a Home Screen app (avoids the Safari vs Home Screen storage split).

When Active Energy is set for a day, calculated targets use the **sedentary** activity factor for that day’s base so you do not double-count lifestyle multipliers on top of Health.

### Shortcut → PWA URL

1. **Find Health Samples** → Active Energy (kcal), from the start of today through now (or Group By Day for today).
2. **Open URL** → `https://brendenwalker.github.io/foodlog/?activeEnergy=VALUE` (insert the sample Value).

The shortcut has to use the same path you installed. A pin is `/v1.2.3/`, and dev is `/dev/`. The root URL above is the stable app.

Automations can run that after meals or when a workout ends.

**Locked phone:** iOS often blocks Health access for background automations while the device is locked. In **Settings → Sync Settings**, set **iPhone Shortcut for health info sync** to your Shortcut’s name. Today then shows a link that opens `shortcuts://run-shortcut` so you can run the sync while unlocked.

**Safari vs Home Screen:** Home Screen web apps keep **separate** storage from Safari. Shortcuts **Open URL** usually opens Safari, so the burn may land in a different container than the Home Screen icon. Use the sync-server Shortcut below, or the in-app field in the app you actually track with.

### Shortcut → sync server

Requires Sync set up (HTTPS URL + your bearer token). Auth is a header only — do not put the token in the URL.

`PUT /v1/activeEnergy/{date}` — the date is only in the URL. Body needs **`kcal`**; the server fills `dateKey` from the path and `updatedAt` with the current time.

```json
{"kcal":350}
```

Example with curl (cumulative Active Energy for today):

```bash
DATE=$(date +%F)
KCAL=350
TOKEN='your-bearer-token'
HOST='https://sync.example.com'

curl -sS -X PUT "$HOST/v1/activeEnergy/$DATE" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"kcal\":$KCAL}"
```

Example Shortcut (**Get Contents of URL**, not Open URL):

1. **Find Health Samples** → Active Energy (kcal) for today. Remember the sample **Value** (a Number) — call it `KCAL`.
2. **Format Date** → Current Date → Date Format **ISO 8601** → Time Format **None**. Remember that Text as `DATE` (must be `yyyy-MM-dd`, e.g. `2026-12-04`). Do **not** use Custom `yyyy-MM-DD` (`DD` is day-of-year). Do **not** build the path from bare Day/Month numbers (those skip zero-padding). Optional: Show Result / Notification on `DATE` before the PUT — it must look like `2026-12-04`.
3. **Get Contents of URL**
   - **URL** (URL): `https://YOUR_SYNC_HOST/v1/activeEnergy/` then insert the `DATE` Magic Variable (the Format Date Text — not Day/Month/Year from Get Details of Dates) so the path ends with today’s `yyyy-MM-dd` (example: `https://sync.example.com/v1/activeEnergy/2026-12-04`).
   - **Method**: `PUT`
   - **Headers**: only `Authorization` → Text `Bearer YOUR_TOKEN` (one space after `Bearer`). Do **not** leave blank/extra header rows — Shortcuts will fail with “cannot parse response”. `Content-Type` is optional when Request Body is JSON (Shortcuts usually sets it).
   - **Request Body**: JSON — one dictionary entry:
     - `kcal` → **Number** → insert `KCAL` (the Health Value; whole kcal is fine)

If you use Format Date → Custom instead of ISO 8601, the token case matters: `yyyy-MM-dd` is correct (lowercase **`dd`**); `yyyy-MM-DD` is wrong (**`DD`** = day of year, e.g. Dec 4 → `2026-12-338`); `yyyy-MM-d` is wrong (unpadded day, e.g. `2026-12-4`). The sync server rejects path ids that are not zero-padded `yyyy-MM-dd`.

A successful PUT returns HTTP 200 with `{"ok":true}`. Open the PWA (or wait for its next sync); Today’s budget should include that burn once `activeEnergy` has been pulled.

If something still fails: confirm Request Body is **JSON** (not Form) and `kcal` is a **Number**; re-test with the curl above; or set `FOODLOG_DEBUG=1` on the sync service (logs method/path/status/body preview, never the bearer token).

## Weight from Apple Health

A PWA cannot read HealthKit directly. Weigh-ins still sync the same way as Active Energy when you use the sync server.

Foodlog stores **pounds** (70–700, one decimal). Prefer Health samples in lb, or convert in the Shortcut before the PUT — sending kg as `pounds` will silently skew trends.

Each update **replaces** that day’s weigh-in (one row per `dateKey`). Running the Shortcut again for the same day is safe.

- **Manual:** Weight tab → enter pounds and Save.
- **Shortcut → sync server:** Writes into your user partition; any device with Sync enabled picks it up on the next sync. Prefer this over Open URL (same Safari vs Home Screen storage split as Active Energy).

When calculated targets are on, the sedentary base uses the weigh-in **trend** for Mifflin–St Jeor, so Health weigh-ins keep that base current as you lose weight.

### Shortcut → sync server

Requires Sync set up (HTTPS URL + your bearer token). Auth is a header only — do not put the token in the URL.

`PUT /v1/weights/{date}` — the date is only in the URL. Body needs **`pounds`**; the server fills `dateKey` from the path and `updatedAt` with the current time.

```json
{"pounds":180.2}
```

Example with curl:

```bash
DATE=$(date +%F)
POUNDS=180.2
TOKEN='your-bearer-token'
HOST='https://sync.example.com'

curl -sS -X PUT "$HOST/v1/weights/$DATE" \
  -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" \
  -d "{\"pounds\":$POUNDS}"
```

Example Shortcut (**Get Contents of URL**, not Open URL):

1. **Find Health Samples** → Body Mass for today (or the latest sample). Use **lb** if Health offers a unit. Remember the sample **Value** (a Number) — call it `POUNDS`.
2. **Format Date** → Current Date → Date Format **ISO 8601** → Time Format **None**. Remember that Text as `DATE` (must be `yyyy-MM-dd`, e.g. `2026-12-09`). Same Format Date caveats as Active Energy (`dd` not `DD`).
3. **Get Contents of URL**
   - **URL** (URL): `https://YOUR_SYNC_HOST/v1/weights/` then insert the `DATE` Magic Variable so the path ends with today’s `yyyy-MM-dd` (example: `https://sync.example.com/v1/weights/2026-12-09`).
   - **Method**: `PUT`
   - **Headers**: only `Authorization` → Text `Bearer YOUR_TOKEN` (one space after `Bearer`). Do **not** leave blank/extra header rows.
   - **Request Body**: JSON — one dictionary entry:
     - `pounds` → **Number** → insert `POUNDS` (Health Value in lb)

Automations can run that when a new Body Mass sample is logged, or on a morning schedule after you weigh in.

A successful PUT returns HTTP 200 with `{"ok":true}`. Open the PWA (or wait for its next sync); the Weight tab should show that day’s weigh-in once `weights` has been pulled.

If something still fails: confirm Request Body is **JSON** (not Form) and `pounds` is a **Number** in lb; re-test with the curl above; or set `FOODLOG_DEBUG=1` on the sync service.

## On this phone

Foods, meals, and the daily calorie target stay in this browser. Use **Settings → Export Data** to save a backup, and **Import Data** to restore one.

## Optional sync server

The PWA stores data on-device by default. Settings → Sync can point at a small Docker API that keeps a central copy in Postgres (or SQLite) so desktop and phone stay aligned, including offline queues.

Put **HAProxy** (or similar) in front to terminate TLS with your wildcard cert. Keep the Go process on a private network — do not expose port 8080 publicly. Auth is a bearer secret; set `FOODLOG_TRUST_PROXY=1` only when the proxy sets `X-Forwarded-For`.

### Secrets and users

Each `name:token` pair is one user partition (`user_id` = name). Tokens must be at least 16 characters. Rotate a token by changing it under the **same name** and restarting; data stays put.

```
cd server
export FOODLOG_SYNC_SECRETS='alice:replace-with-long-secret,bob:another-long-secret'
export FOODLOG_CORS_ORIGINS='https://brendenwalker.github.io'
docker compose up --build -d
```

Legacy single-secret still works: `FOODLOG_SYNC_SECRET` alone maps to user id `default`. Prefer `FOODLOG_SYNC_SECRETS` when both are set.

Give each person their token in the PWA Sync settings (same HTTPS URL). A stable semver tag publishes the Pages root and `ghcr.io/brendenwalker/foodlog-sync` (`latest`, the `X.Y` tag, and the version, e.g. `1.17.3`). Pushes to `dev` that touch `server/` publish the moving image tag `dev`. A prerelease tag publishes that version only, not `latest`. PRs that touch `server/` only test-build the image. For Swarm, pull that image and point `DATABASE_URL` at your Postgres; see `server/docker-stack.example.yml`. Optional: `FOODLOG_DEBUG=1` for request logging.

### Claim existing data as a named user

After upgrading, existing rows are under `user_id = default`. To rename that partition (e.g. to `brenden`) after configuring `brenden:<token>`, run the plain SQL in [`server/scripts/rename-user.sql`](server/scripts/rename-user.sql) (edit the name literals; works in DBeaver). Schema migration itself runs automatically on server start.

## Publish

The app is the `docs/` folder. The README stays in the repository and is not part of the site.

Pushes to `main` do not publish. A stable semver tag (`v1.2.3`, no prerelease suffix) cut from `main` publishes the Pages root and freezes that same release at `/v1.2.3/`. Pushes to `dev` publish `/dev/` only. A prerelease tag such as `v1.2.3-rc.1` publishes `/v1.2.3-rc.1/` and does not move the root.

- Stable (Home Screen): https://brendenwalker.github.io/foodlog/
- Dev: https://brendenwalker.github.io/foodlog/dev/
- Pin: https://brendenwalker.github.io/foodlog/v1.2.3/

Opening or installing a pin URL stays on that version. The header shows the tag, or `dev@` plus a short commit on the dev path. Dev keeps its own on-phone database (`foodlog-dev`). Stable and pins share the existing log. An older pin that cannot read a newer database leaves the data alone and asks you to open the current app.

Once, in the repository settings, open **Pages → Build and deployment** and set **Source** to **GitHub Actions**. While Source is still "Deploy from a branch", pushes to `main` keep publishing.

```
git tag v1.2.3
git push origin v1.2.3
```
