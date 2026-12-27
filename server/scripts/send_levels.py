"""Send CWC river levels from this computer to a site that CWC does not answer.

Run it with the server's Python and leave it open:

    server\\.venv\\Scripts\\python server\\scripts\\send_levels.py

It reads LIVE_SITE_URL and SENSOR_INGEST_KEY from server/.env. The key must be the
one set on the site. Use --once to send a single time.
"""

from __future__ import annotations

import os
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlsplit

SERVER = Path(__file__).resolve().parents[1]
os.chdir(SERVER)
sys.path.insert(0, str(SERVER))

import httpx  # noqa: E402

from app.core.config import get_settings  # noqa: E402
from app.services.live_feed import CWC_CODES, HTTP_HEADERS, HTTP_TIMEOUT, fetch_levels, fetch_limits  # noqa: E402

# Ask CWC every 20 minutes, but send every 10: a free Render server that slept
# has lost its levels, and this also keeps it awake.
FETCH_EVERY = timedelta(minutes=20)
SEND_EVERY = timedelta(minutes=10)


def say(text: str) -> None:
    print(f"{datetime.now():%d %b %H:%M}  {text}", flush=True)


def check_settings(site: str, key: str) -> str:
    """The address to send to. The key must never travel over plain http."""
    address = urlsplit(site)
    local = address.hostname in {"localhost", "127.0.0.1"}
    if not address.hostname or not (address.scheme == "https" or (local and address.scheme == "http")):
        raise SystemExit("Set LIVE_SITE_URL in server/.env to the site's https:// address.")
    if not key:
        raise SystemExit("Set SENSOR_INGEST_KEY in server/.env to the key shown in Render > Environment.")
    return site.rstrip("/")


def fetch_payload(cwc: httpx.Client, cwc_code: str) -> dict | None:
    levels = fetch_levels(cwc, cwc_code, datetime.now(timezone.utc))
    if not levels:
        return None
    return {
        **fetch_limits(cwc, cwc_code),
        "levels": [{"observed_at": at.isoformat(), "water_level_m": level} for at, level in levels],
    }


def send(site: httpx.Client, code: str, payload: dict) -> bool:
    try:
        response = site.post(f"/api/live/levels/{code}", json=payload)
    except httpx.HTTPError as exc:
        say(f"{code}: the site did not answer ({type(exc).__name__}). Trying again later.")
        return False
    if response.status_code == 401:
        raise SystemExit("The site refused the key. SENSOR_INGEST_KEY must match the one in Render.")
    if response.status_code != 200:
        say(f"{code}: the site answered {response.status_code}: {response.text[:200]}")
        return False
    latest = payload["levels"][-1]
    observed = datetime.fromisoformat(latest["observed_at"]).astimezone()
    say(f"{code}: sent {latest['water_level_m']} m, observed {observed:%d %b %H:%M}")
    return True


def main() -> int:
    once = "--once" in sys.argv[1:]
    settings = get_settings()
    address = check_settings(settings.live_site_url, settings.sensor_ingest_key)
    payloads: dict[str, dict] = {}
    fetched_at: datetime | None = None
    say(f"Sending to {address}. Press Ctrl+C to stop.")
    # The first request can take a minute while a sleeping server starts.
    with (
        httpx.Client(timeout=HTTP_TIMEOUT, headers=HTTP_HEADERS) as cwc,
        httpx.Client(base_url=address, timeout=120, headers={"X-Sensor-Key": settings.sensor_ingest_key}) as site,
    ):
        while True:
            now = datetime.now(timezone.utc)
            if not fetched_at or now - fetched_at >= FETCH_EVERY:
                fetched_at = now
                # Never resend a level that CWC could not confirm this time.
                payloads = {}
                for code, cwc_code in CWC_CODES.items():
                    try:
                        payload = fetch_payload(cwc, cwc_code)
                    except Exception as exc:  # a malformed answer must not stop the sender
                        say(f"{code}: CWC could not be read ({type(exc).__name__}).")
                        continue
                    if payload:
                        payloads[code] = payload
                    else:
                        say(f"{code}: CWC has no recent level.")
            sent = [send(site, code, payload) for code, payload in payloads.items()]
            if once:
                return 0 if len(sent) == len(CWC_CODES) and all(sent) else 1
            time.sleep(SEND_EVERY.total_seconds())


if __name__ == "__main__":
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        say("Stopped.")
