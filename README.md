# SENTINEL-X

Flood early warning for the last mile. A rule engine scores river readings, a person approves the
warning, and each village is reached over the best channel it has: internet, cellular or offline relay.

## Run it locally

You need Node 20.19+ (or 22.12+) and Python 3.11+. No Supabase account is needed: demo mode uses sample data in memory.

```bash
npm install
npm run build
cd server
python -m venv .venv
.venv\Scripts\activate          # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
uvicorn app.main:app
```

Open http://localhost:8000 and choose a role. To work on the frontend, keep the server running and
use `npm run dev` in a second terminal (http://localhost:5173).

### Five-minute demo

1. **Control Room**: press *Replay sample flood* (*Replay history* when the live feed is off). The rule
   engine scores 12 readings and raises an alert.
2. **Review alert & impact**: approve it, with a comment. Dispatch is simulated.
3. **Village delivery**, **Connectivity** and **Audit** now show what was sent, how, and who approved it.
4. Sign in as **Community Member**: the warning is there. Acknowledge it and submit a report.
5. Sign in as **Village Authority**: verify that report, which adds it to the risk score.

*Reset to live* (or *Reset demo*) clears the alert and brings the current river levels back.

## Roles

| Role | Can see | Can do |
|---|---|---|
| Control Room | Both basins, inbound data, delivery, connectivity, audit | Replay history, approve alerts |
| Disaster Authority | Regional hazard and impact | Approve alerts |
| Village Authority | Own village only | Submit and verify local reports |
| Community Member | Own village, approved warnings only | Acknowledge warnings, submit reports |
| System Admin | Platform health, data freshness, role counts | Read only in the dashboard |

The API checks the role on every request and takes the village from the account, never from the browser.

## Use real data (Supabase)

1. New project: run `server/scripts/schema.sql` in the Supabase SQL Editor, then add your basins, stations,
   villages and readings. Existing project: run `server/scripts/community_schema_migration.sql` instead.
   The dashboard expects basins `TEESTA` and `DESANG` with stations `CWC_MELLI` and `CWC_NANGLAMORAGHAT`.
2. In `server/.env` set `DEMO_MODE=false` and fill in the three `SUPABASE_` values. The service-role key
   belongs only on the server.
3. Create each user under Authentication > Users, then give them a role:

```sql
insert into user_profiles (id, full_name, role, village_id)
select u.id, 'Full name', 'village_authority', v.id
from auth.users u, villages v
where u.email = 'person@example.com' and v.village_code = 'VILLAGE_CODE';
```

For roles without a village, drop `villages v` and use `null` for `village_id`.

## Deploy

`render.yaml` and the `Dockerfile` build one service that hosts the dashboard and the API. In Render choose
New > Blueprint and select this repository. It starts in demo mode; switch to real data with the environment
variables above. An older static site on Render has no API behind it and should be replaced by this service.

## Live river levels

With `LIVE_FEED=true` the server fetches both stations every `LIVE_FEED_MINUTES` (20 by default, never under 5):

| Data | Source | Used for |
|---|---|---|
| River level, and the warning, danger and highest levels | [Central Water Commission](https://ffs.india-water.gov.in/) (`016-UBDDIB` Nanglamoraghat, `DWRIS-06` Melli) | Risk score and alerts |
| Rain and modelled river flow | [Open-Meteo](https://open-meteo.com/) | Shown for context only |

- CWC has no documented public API. The feed reads the service behind its website, which can change without
  notice. Ask CWC for permission before any operational use.
- CWC reports a few times a day, so a level can be many hours old. The dashboard shows its age, and a level
  older than 24 hours never raises an alert.
- If a source fails, the last level stays on screen with a notice. Implausible levels are ignored.
- The stored station limits are overwritten with CWC's.
- A server that sleeps does not fetch. For round-the-clock alerts, use a host that stays awake, or have a
  scheduler call `POST /api/live/refresh` with the `X-Sensor-Key` header.
- CWC does not answer some servers, Render among them. Send the levels from a computer it does answer: see below.
- Replay is refused when the feed runs on real data (`DEMO_MODE=false`), so an old flood cannot raise a real alert.

### Send levels from your computer

1. In Render, open the service > Environment and copy the value of `SENSOR_INGEST_KEY`.
2. In `server/.env` on your computer, set `SENSOR_INGEST_KEY` to it and `LIVE_SITE_URL` to the site's address.
3. Run this in the project folder and leave it open:

```powershell
server\.venv\Scripts\python server\scripts\send_levels.py
```

It asks CWC every 20 minutes and sends every 10, which also keeps a free Render server awake. When it stops, the
site keeps its last levels until it restarts, then shows sample data again.

## Send a sensor reading

Set `SENSOR_INGEST_KEY` on the server, then `POST /api/sensors/readings` with the header `X-Sensor-Key`.
The full API reference is at `/docs`.

## Tests

```bash
cd server
pip install -r requirements.txt -r requirements-dev.txt
python -m pytest
```

GitHub Actions runs these tests, the frontend build and the Docker build on every pull request.

## How an alert behaves

- It is raised when the risk score reaches 70, and rises with the risk until someone decides.
- **Approve** sends it to the assessed villages. **Dismiss** needs a reason and sends nothing; the same risk
  stays quiet for 6 hours, a higher score raises a new alert.
- **End warning** needs a reason and tells the villages it is over. A later dangerous reading raises a new alert.
- The control room refreshes every 15 seconds and shows waiting alerts for both rivers on every tab.

## What is simulated

- SMS, calls, sirens, LoRa and push are recorded as simulated deliveries. No provider is connected.
- Without the live feed, and during a replay, river levels are made-up sample data. The village figures are
  illustrative too.
- Time to impact uses village order, not a terrain or hydraulic model. Do not use it for real evacuations.
- The Android relay app in `android/` works on its own and does not report back to the dashboard yet.
- `server/src` is an earlier Node service for SACHET and Sentinel-1 ingestion. It is not deployed.
