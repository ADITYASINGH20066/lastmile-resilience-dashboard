"""Which stored river readings describe the situation now.

A station can hold live CWC readings and historical ones used for the replay.
They must never be mixed in one trend, latest level or risk score.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from app.core.config import get_settings
from app.db.supabase import get_admin_client


def replay_running(station_id: str) -> bool:
    """In demo mode a replay stays on screen until the demo is reset."""
    if not get_settings().demo_mode:
        return False
    now = datetime.now(timezone.utc).isoformat()
    # A reading that was never replayed has no replayed_at, so lt() skips it.
    return bool(
        get_admin_client().table("hydro_readings").select("id")
        .eq("station_id", str(station_id)).lt("replayed_at", now).limit(1).execute().data
    )


def current_readings(station_id: str, limit: int, columns: str = "*") -> list[dict[str, Any]]:
    """Newest first: live readings when there are any, otherwise what is stored."""

    def query():
        return (
            get_admin_client().table("hydro_readings").select(columns)
            .eq("station_id", str(station_id)).order("observed_at", desc=True).limit(limit)
        )

    if replay_running(station_id):
        return query().eq("data_mode", "historical").execute().data or []
    return query().eq("data_mode", "live").execute().data or query().execute().data or []


def latest_reading(station_id: str | None, columns: str = "*") -> dict[str, Any] | None:
    if not station_id:
        return None
    rows = current_readings(station_id, 1, columns)
    return rows[0] if rows else None
