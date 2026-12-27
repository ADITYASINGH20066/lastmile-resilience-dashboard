import asyncio
from datetime import datetime, timedelta, timezone

import pytest

from app.core.config import get_settings
from app.db.supabase import get_admin_client
from app.services import live_feed

LIMITS = {"warning_level_m": 93.46, "danger_level_m": 94.46, "highest_flood_level_m": 96.6}
CODE = "CWC_NANGLAMORAGHAT"


@pytest.fixture
def feed(client, monkeypatch):
    """Live feed on, with CWC's answer under the test's control."""
    monkeypatch.setattr(get_settings(), "live_feed", True)
    monkeypatch.setattr(live_feed, "CWC_CODES", {CODE: "016-UBDDIB"})
    live_feed._state.update(checked_at=None, stations={})
    live_feed._fetched.clear()
    live_feed._received.clear()
    answer = {"levels": [], "limits": LIMITS, "weather": None, "errors": []}
    monkeypatch.setattr(live_feed, "fetch_station", lambda station, now: dict(answer, errors=list(answer["errors"])))

    def run(*levels, last_hours_ago=1, **other):
        now = datetime.now(timezone.utc).replace(microsecond=0)
        start = now - timedelta(hours=last_hours_ago + 5 * (len(levels) - 1))
        answer.update(levels=[(start + timedelta(hours=5 * i), level) for i, level in enumerate(levels)], **other)
        live_feed._state["checked_at"] = None
        return asyncio.run(live_feed.refresh())

    yield run
    live_feed._state.update(checked_at=None, stations={})
    live_feed._fetched.clear()
    live_feed._received.clear()


def shown(client, headers, code=CODE):
    summary = client.get("/api/dashboard/summary", headers=headers).json()
    reading = next(row for row in summary["stations"] if row["station"]["station_code"] == code)["latest_reading"]
    return summary, reading


def live_rows():
    return get_admin_client().table("hydro_readings").select("*").eq("data_mode", "live").order("observed_at").execute().data


def test_cwc_times_are_indian_time_and_blanks_are_skipped():
    row = {"id": {"dataTime": "2026-12-27T08:00:00"}, "dataValue": 88.29}
    blank = {"id": {"dataTime": "2026-12-27T13:00:00"}, "dataValue": None}
    assert live_feed.parse_levels([blank, row]) == [(datetime(2026, 12, 27, 2, 30, tzinfo=timezone.utc), 88.29)]


def test_rain_is_split_around_now():
    now = datetime(2026, 12, 27, 6, 30, tzinfo=timezone.utc)
    rain = {"hourly": {"time": ["2026-12-26T06:00", "2026-12-27T06:00", "2026-12-27T07:00", "2026-12-28T07:00"],
                       "precipitation": [50, 2.5, 4, 50]}}
    result = live_feed.summarise_weather(rain, {"daily": {"river_discharge": [10, 12.34, None]}}, now)
    assert result == {"rain_past_24h_mm": 2.5, "rain_next_24h_mm": 4, "flow_today_m3s": 10, "flow_peak_m3s": 12.3, "flow_days": 2}


def test_live_level_replaces_sample_data_and_is_scored(client, login, feed):
    feed(88.2, 88.3)
    summary, reading = shown(client, login("control_room"))
    assert (reading["data_mode"], reading["water_level_m"], reading["water_level_rate_m_hr"]) == ("live", 88.3, 0.02)
    evaluation = next(row for row in summary["recent_evaluations"] if row["hydro_reading_id"] == reading["id"])
    # The seeded flood must not add persistence to a normal live level.
    assert evaluation["persistence_score"] == 0 and evaluation["risk_level"] == "normal"
    assert summary["active_alerts"] == []
    history = client.get(f"/api/hydro/readings?station_code={CODE}", headers=login("control_room")).json()["items"]
    assert {row["data_mode"] for row in history} == {"live"}


def test_same_readings_are_stored_and_scored_once(client, feed):
    now = datetime.now(timezone.utc)
    levels = [(now - timedelta(hours=6), 88.2), (now - timedelta(hours=1), 88.3)]
    station = get_admin_client().table("hydro_stations").select("*").eq("station_code", CODE).execute().data[0]
    assert asyncio.run(live_feed.store_levels(station, levels, now))
    assert asyncio.run(live_feed.store_levels(station, levels, now)) is None
    assert len(live_rows()) == 2
    # CWC corrects a value it already published.
    levels[1] = (levels[1][0], 88.5)
    assert asyncio.run(live_feed.store_levels(station, levels, now))
    assert [row["water_level_m"] for row in live_rows()] == [88.2, 88.5]


def test_dangerous_live_level_waits_for_a_person(client, login, feed):
    feed(94.0, 95.6, 96.8)
    summary, _ = shown(client, login("control_room"))
    assert [alert["status"] for alert in summary["active_alerts"]] == ["pending_approval"]
    alert = summary["active_alerts"][0]
    assert client.get(f"/api/alerts/{alert['id']}/impact", headers=login("control_room")).json()["items"]


def test_old_or_impossible_levels_raise_nothing(client, login, feed):
    feed(94.0, 95.6, 96.8, last_hours_ago=30)
    assert shown(client, login("control_room"))[0]["active_alerts"] == []
    feed(88.3, 882.9)
    assert 882.9 not in [row["water_level_m"] for row in live_rows()]
    assert shown(client, login("control_room"))[0]["active_alerts"] == []


def test_failure_keeps_the_last_level_and_is_reported(client, login, feed):
    feed(88.2, 88.3)
    feed(limits=None, errors=["levels", "limits"])
    summary, reading = shown(client, login("control_room"))
    assert reading["water_level_m"] == 88.3
    assert summary["live"]["stations"][CODE]["errors"] == ["levels", "limits"]


def test_levels_are_not_scored_without_official_limits(client, feed):
    feed(88.2, 88.3, limits=None, errors=["limits"])
    assert live_rows() == []


def test_wrong_stored_limits_are_corrected(client, login, feed):
    get_admin_client().table("hydro_stations").update({"highest_flood_level_m": 80}).eq("station_code", CODE).execute()
    feed(88.2, 88.3)
    summary, _ = shown(client, login("control_room"))
    station = next(row["station"] for row in summary["stations"] if row["station"]["station_code"] == CODE)
    assert station["highest_flood_level_m"] == 96.6 and summary["active_alerts"] == []


def test_replay_takes_over_until_reset(client, login, feed):
    control = login("control_room")
    feed(88.2, 88.3)
    assert client.post("/api/demo/replay/DESANG", json={}, headers=control).json()["alert"]
    feed(88.2, 88.3, 88.4)
    assert shown(client, control)[1]["data_mode"] == "historical"
    client.post("/api/demo/reset", headers=control)
    summary, reading = shown(client, control)
    assert reading["data_mode"] == "live" and summary["active_alerts"] == []


def test_no_replay_on_a_real_live_system(client, login, feed, monkeypatch):
    from app.services.replay_service import replay_river

    monkeypatch.setattr(get_settings(), "demo_mode", False)
    with pytest.raises(ValueError, match="Replay is off"):
        asyncio.run(replay_river("DESANG", None, 50, 0))


def test_scheduler_endpoint_needs_its_key(client, feed, monkeypatch):
    assert client.post("/api/live/refresh").status_code == 401
    assert client.post("/api/live/refresh", headers={"X-Sensor-Key": "test-only-key"}).status_code == 200
    monkeypatch.setattr(get_settings(), "live_feed", False)
    assert client.post("/api/live/refresh", headers={"X-Sensor-Key": "test-only-key"}).status_code == 409


KEY = {"X-Sensor-Key": "test-only-key"}


def sent(*levels, hours_ago=1, **other):
    now = datetime.now(timezone.utc)
    rows = [{"observed_at": (now - timedelta(hours=hours_ago + 5 * i)).isoformat(), "water_level_m": level}
            for i, level in enumerate(reversed(levels))]
    return {**LIMITS, "levels": rows, **other}


def test_sent_levels_replace_an_unreachable_cwc(client, login, feed):
    feed(limits=None, errors=["levels", "limits"])
    assert client.post(f"/api/live/levels/{CODE}", json=sent(88.2, 88.3), headers=KEY).status_code == 200
    summary, reading = shown(client, login("control_room"))
    assert (reading["data_mode"], reading["water_level_m"]) == ("live", 88.3)
    assert summary["live"]["stations"][CODE]["errors"] == []
    # The server's own failed attempt is no problem while levels keep arriving.
    assert feed(limits=None, errors=["levels", "limits"])["stations"][CODE]["errors"] == []
    live_feed._received[CODE] -= timedelta(hours=2)
    assert feed(limits=None, errors=["levels", "limits"])["stations"][CODE]["errors"] == ["levels", "limits"]
    client.post("/api/demo/reset", headers=login("control_room"))
    assert shown(client, login("control_room"))[1]["water_level_m"] == 88.3


def test_sent_dangerous_level_raises_one_waiting_alert(client, login, feed):
    payload = sent(94.0, 95.6, 96.8)
    for _ in range(2):
        assert client.post(f"/api/live/levels/{CODE}", json=payload, headers=KEY).status_code == 200
    alerts = shown(client, login("control_room"))[0]["active_alerts"]
    assert [alert["status"] for alert in alerts] == ["pending_approval"]


def test_sent_levels_are_checked(client, feed, monkeypatch):
    path = f"/api/live/levels/{CODE}"
    assert client.post(path, json=sent(88.3)).status_code == 401
    assert client.post(path, json=sent(88.3), headers={"X-Sensor-Key": "wrong"}).status_code == 401
    assert client.post("/api/live/levels/OTHER", json=sent(88.3), headers=KEY).status_code == 404
    naive = [{"observed_at": "2026-12-27T08:00:00", "water_level_m": 88.3}]
    for bad in (sent(88.3, danger_level_m=1), sent(88.3, levels=[]), sent(88.3, levels=naive)):
        assert client.post(path, json=bad, headers=KEY).status_code == 422
    monkeypatch.setattr(get_settings(), "live_feed", False)
    assert client.post(path, json=sent(88.3), headers=KEY).status_code == 409
    assert live_rows() == []


@pytest.mark.parametrize("site", ["", "http://example.com", "example.com", "ftp://example.com"])
def test_sender_never_uses_an_unsafe_address(site):
    from scripts.send_levels import check_settings

    with pytest.raises(SystemExit):
        check_settings(site, "key")
    with pytest.raises(SystemExit):
        check_settings("https://example.com", "")
    assert check_settings("https://example.com/", "key") == "https://example.com"
