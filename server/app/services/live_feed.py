"""Live river levels from the Central Water Commission, rain and flow from Open-Meteo.

CWC has no documented public API. This reads the same service its public flood
website uses, so it can change without notice: every failure is reported in
status() and leaves the stored readings alone. Rain and modelled flow are shown
for context and are not part of the risk score.
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID

import httpx

from app.core.config import get_settings
from app.db.supabase import first_row, get_admin_client
from app.services.impact_engine import build_impact_assessment
from app.services.readings import replay_running
from app.services.rule_engine import evaluate_hydro_reading

log = logging.getLogger("uvicorn.error")

CWC_API = "https://ffs.india-water.gov.in/iam/api"
RAIN_API = "https://api.open-meteo.com/v1/forecast"
FLOW_API = "https://flood-api.open-meteo.com/v1/flood"
# Our station code -> the code CWC uses.
CWC_CODES = {"CWC_NANGLAMORAGHAT": "016-UBDDIB", "CWC_MELLI": "DWRIS-06"}

IST = timezone(timedelta(hours=5, minutes=30))
HISTORY_DAYS = 4
# CWC reports a few times a day, so an overnight gap is normal.
STALE_AFTER = timedelta(hours=24)
MIN_INTERVAL = timedelta(minutes=5)
# Levels sent by scripts/send_levels.py stand in for CWC this long.
RECEIVED_FOR = timedelta(hours=1)
HTTP_TIMEOUT = httpx.Timeout(30, connect=10)
HTTP_HEADERS = {"User-Agent": "Mozilla/5.0 (river level monitor)"}

_lock = asyncio.Lock()
_state: dict[str, Any] = {"checked_at": None, "stations": {}}
_fetched: dict[str, dict] = {}
_received: dict[str, datetime] = {}


def _condition(field: str, operator: str, value: str) -> dict:
    return {"expression": {"valueIsRelationField": False, "fieldName": field, "operator": operator, "value": value}}


def parse_levels(rows: list[dict]) -> list[tuple[datetime, float]]:
    """CWC sends Indian time without an offset. Rows without a level are skipped."""
    levels = {}
    for row in rows:
        value = row.get("dataValue")
        if isinstance(value, (int, float)) and not isinstance(value, bool):
            at = datetime.fromisoformat(row["id"]["dataTime"]).replace(tzinfo=IST).astimezone(timezone.utc)
            levels[at] = float(value)
    return sorted(levels.items())


def fetch_levels(client: httpx.Client, cwc_code: str, now: datetime) -> list[tuple[datetime, float]]:
    local = now.astimezone(IST)
    period = f"{local - timedelta(days=HISTORY_DAYS):%Y-%m-%dT%H:%M:%S},{local:%Y-%m-%dT%H:%M:%S}"
    specification = {
        "where": _condition("id.stationCode", "eq", cwc_code),
        "and": {**_condition("id.datatypeCode", "eq", "HHS"), "and": _condition("id.dataTime", "btn", period)},
    }
    order = {"sortOrderDtos": [{"sortDirection": "ASC", "field": "id.dataTime"}]}
    response = client.get(
        f"{CWC_API}/new-entry-data/specification/sorted",
        params={"sort-criteria": json.dumps(order), "specification": json.dumps(specification)},
    )
    response.raise_for_status()
    return parse_levels(response.json())


def fetch_limits(client: httpx.Client, cwc_code: str) -> dict[str, float]:
    response = client.get(
        f"{CWC_API}/flood-forecast-static/specification/",
        params={"specification": json.dumps({"where": _condition("stationCode", "eq", cwc_code)})},
    )
    response.raise_for_status()
    row = next(item for item in response.json() if item.get("stationCode") == cwc_code)
    warning, danger, highest = (float(row[key]) for key in ("warningLevel", "dangerLevel", "highestFlowLevel"))
    if not 0 < warning < danger:
        raise ValueError("CWC limits are not in order")
    return {"warning_level_m": warning, "danger_level_m": danger, "highest_flood_level_m": highest}


def summarise_weather(rain: dict, flow: dict, now: datetime) -> dict:
    hours = [
        (datetime.fromisoformat(at).replace(tzinfo=timezone.utc), amount or 0.0)
        for at, amount in zip(rain["hourly"]["time"], rain["hourly"]["precipitation"])
    ]
    day = timedelta(hours=24)
    flows = [value for value in flow["daily"]["river_discharge"] if value is not None]
    return {
        # Each hourly value is the rain that fell in the hour before its time.
        "rain_past_24h_mm": round(sum(mm for at, mm in hours if now - day < at <= now), 1),
        "rain_next_24h_mm": round(sum(mm for at, mm in hours if now < at <= now + day), 1),
        "flow_today_m3s": round(flows[0], 1) if flows else None,
        "flow_peak_m3s": round(max(flows), 1) if flows else None,
        "flow_days": len(flows),
    }


def fetch_weather(client: httpx.Client, latitude: float, longitude: float, now: datetime) -> dict:
    place = {"latitude": latitude, "longitude": longitude}
    rain = client.get(RAIN_API, params={**place, "hourly": "precipitation", "past_days": 2, "forecast_days": 3})
    flow = client.get(FLOW_API, params={**place, "daily": "river_discharge", "forecast_days": 7})
    rain.raise_for_status()
    flow.raise_for_status()
    return summarise_weather(rain.json(), flow.json(), now)


def fetch_station(station: dict, now: datetime) -> dict:
    """Everything from outside for one station. One failing source does not stop the others."""
    result: dict[str, Any] = {"levels": [], "limits": None, "weather": None, "errors": []}
    cwc_code = CWC_CODES[station["station_code"]]
    with httpx.Client(timeout=HTTP_TIMEOUT, headers=HTTP_HEADERS) as client:
        jobs = {
            "levels": lambda: fetch_levels(client, cwc_code, now),
            "limits": lambda: fetch_limits(client, cwc_code),
            "weather": lambda: fetch_weather(client, station["latitude"], station["longitude"], now),
        }
        for name, job in jobs.items():
            try:
                result[name] = job()
            except Exception as exc:  # any malformed answer from outside must not stop the feed
                log.warning("Live feed: %s for %s failed: %r", name, station["station_code"], exc)
                result["errors"].append(name)
    return result


async def store_levels(station: dict, levels: list[tuple[datetime, float]], now: datetime) -> dict | None:
    """Save new or corrected readings, then score the newest one if it changed."""
    admin = get_admin_client()
    warning, highest = station.get("warning_level_m"), station.get("highest_flood_level_m")
    if warning is None or highest is None:
        raise ValueError("The station has no warning limits")
    # A typing error such as 882.9 for 88.29 must not raise an alert.
    usable = [(at, level) for at, level in levels if at <= now and warning - 30 <= level <= highest + 10]
    if len(usable) < len(levels):
        log.warning("Live feed: ignored %d implausible levels at %s", len(levels) - len(usable), station["station_code"])
    if not usable:
        return None

    stored = {
        datetime.fromisoformat(row["observed_at"]): row
        for row in admin.table("hydro_readings").select("*").eq("station_id", str(station["id"]))
        .eq("data_mode", "live").order("observed_at", desc=True).limit(200).execute().data or []
    }
    newest = None
    for index, (at, level) in enumerate(usable):
        rate = None
        if index:
            before, previous = usable[index - 1]
            rate = round((level - previous) / ((at - before).total_seconds() / 3600), 3)
        row = stored.get(at)
        values = {"water_level_m": level, "water_level_rate_m_hr": rate}
        changed = None
        if row is None:
            changed = admin.table("hydro_readings").insert(
                {"station_id": station["id"], "observed_at": at.isoformat(), "data_mode": "live", **values}
            ).select("*").execute().data
        elif row["water_level_m"] != level:
            changed = admin.table("hydro_readings").update(values).eq("id", row["id"]).execute().data
        if at == usable[-1][0]:
            newest = changed[0] if changed else None

    if newest is None:
        return None
    fresh = now - usable[-1][0] <= STALE_AFTER
    result = evaluate_hydro_reading(newest, create_alert=fresh)
    if result.get("alert"):
        await build_impact_assessment(UUID(result["event"]["id"]))
    return result


async def refresh() -> dict:
    """Fetch and store once. Repeated calls within five minutes reuse the last result."""
    async with _lock:
        now = datetime.now(timezone.utc)
        last = _state["checked_at"]
        if last and now - last < MIN_INTERVAL:
            return status()
        admin = get_admin_client()
        for code in CWC_CODES:
            station = first_row(admin.table("hydro_stations").select("*").eq("station_code", code))
            if not station:
                continue
            fetched = await asyncio.to_thread(fetch_station, station, now)
            entry = _state["stations"].setdefault(code, {"weather": None})
            received = _received.get(code)
            covered = received is not None and now - received < RECEIVED_FOR
            entry["errors"] = [name for name in fetched["errors"] if name == "weather" or not covered]
            entry["weather"] = fetched["weather"] or entry["weather"]
            # Keep the last good answer of each kind.
            _fetched[code] = {
                name: fetched[name] or _fetched.get(code, {}).get(name) for name in ("levels", "limits")
            }
            await _store(station, now)
        _state["checked_at"] = now
        return status()


async def receive(code: str, levels: list[tuple[datetime, float]], limits: dict, now: datetime) -> bool:
    """Take levels another computer fetched from CWC, and treat them like our own."""
    if code not in CWC_CODES:
        return False
    async with _lock:
        station = first_row(get_admin_client().table("hydro_stations").select("*").eq("station_code", code))
        if not station:
            return False
        _fetched[code] = {"levels": levels, "limits": limits}
        _received[code] = now
        entry = _state["stations"].setdefault(code, {"weather": None, "errors": []})
        entry["errors"] = [name for name in entry["errors"] if name == "weather"]
        await _store(station, now)
        return True


async def _store(station: dict, now: datetime) -> None:
    fetched = _fetched[station["station_code"]]
    limits = fetched["limits"]
    # Without official limits, a wrong stored one could raise a false alert.
    # A replay is left undisturbed; the reset brings the live levels back.
    if not limits or not fetched["levels"] or replay_running(station["id"]):
        return
    try:
        if any(station.get(key) != value for key, value in limits.items()):
            log.warning("Live feed: limits at %s updated to CWC's %s", station["station_code"], limits)
            get_admin_client().table("hydro_stations").update(limits).eq("id", station["id"]).execute()
            station = {**station, **limits}
        await store_levels(station, fetched["levels"], now)
    except Exception:
        log.exception("Live feed: storing %s failed", station["station_code"])
        _state["stations"][station["station_code"]]["errors"].append("storage")


async def restore() -> None:
    """Put the last fetched levels back after a demo reset, without asking CWC again."""
    async with _lock:
        for code in _fetched:
            station = first_row(get_admin_client().table("hydro_stations").select("*").eq("station_code", code))
            if station:
                await _store(station, datetime.now(timezone.utc))


def status() -> dict:
    settings = get_settings()
    checked = _state["checked_at"]
    return {
        "enabled": settings.live_feed,
        "checked_at": checked.isoformat() if checked else None,
        "stale_after_hours": STALE_AFTER.total_seconds() / 3600,
        "stations": _state["stations"],
    }


async def run_forever() -> None:
    while True:
        try:
            await refresh()
        except Exception:
            log.exception("Live feed: refresh failed")
        await asyncio.sleep(max(get_settings().live_feed_minutes, 5) * 60)
