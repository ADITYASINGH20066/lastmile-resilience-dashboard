from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from app.auth.dependencies import assigned_village, require_roles
from app.db.supabase import get_admin_client
from app.services.alert_service import recently_ended_warning

router = APIRouter(prefix="/community-member", tags=["Community Member"])
PUBLIC_ALERT_STATUSES = ["approved", "dispatching", "active"]


def _one(table: str, filters: dict, columns: str) -> dict | None:
    query = get_admin_client().table(table).select(columns)
    for key, value in filters.items():
        query = query.eq(key, str(value))
    rows = query.limit(1).execute().data or []
    return rows[0] if rows else None


def _village(village_id: UUID | str) -> dict:
    row = _one(
        "villages",
        {"id": village_id},
        "id,village_code,village_name,district,state,latitude,longitude,population,vulnerability_score,internet_available,cellular_available,basin_id",
    )
    if not row:
        raise HTTPException(404, "Village not found")
    return row


def _station(basin_id: UUID | str) -> dict | None:
    rows = (
        get_admin_client()
        .table("hydro_stations")
        .select("id,station_code,station_name,river_name,district,state,latitude,longitude,warning_level_m,danger_level_m,highest_flood_level_m")
        .eq("basin_id", str(basin_id))
        .order("station_name")
        .limit(1)
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def _latest_reading(station_id: str | None) -> dict | None:
    if not station_id:
        return None
    rows = (
        get_admin_client()
        .table("hydro_readings")
        .select("id,station_id,observed_at,water_level_m,water_level_rate_m_hr,data_mode")
        .eq("station_id", station_id)
        .order("observed_at", desc=True)
        .limit(1)
        .execute()
        .data
        or []
    )
    return rows[0] if rows else None


def _deliveries(village_id: str, alert_id: str) -> list[dict]:
    rows = (
        get_admin_client()
        .table("alert_deliveries")
        .select("id,alert_id,village_id,channel,delivery_status,sent_at,delivered_at,acknowledged_at,is_simulated,metadata,created_at")
        .eq("village_id", village_id)
        .eq("alert_id", alert_id)
        .order("created_at", desc=True)
        .execute()
        .data
        or []
    )
    # Offline channels are dispatched together; lead with the relay, which carries
    # the message text, rather than whichever siren record happens to sort first.
    return sorted(rows, key=lambda row: row["channel"] != "lora")


def _acknowledged_at(deliveries: list[dict], user_id: str) -> str | None:
    for row in deliveries:
        at = ((row.get("metadata") or {}).get("acknowledged_by") or {}).get(user_id)
        if at:
            return at
    return None


@router.get("/summary")
async def summary(user: dict = Depends(require_roles("community_member"))):
    """Read model for the signed-in user's own village."""
    village_id = assigned_village(user)
    admin = get_admin_client()
    village = _village(village_id)
    basin = _one("basins", {"id": village["basin_id"]}, "id,basin_code,basin_name,river_system")
    if not basin:
        raise HTTPException(404, "Village basin not found")

    station = _station(village["basin_id"])
    reading = _latest_reading(str(station["id"]) if station else None)

    public_alert = None
    impact = None

    targets = (
        admin.table("alert_targets")
        .select("alert_id,risk_score,time_to_impact_minutes,target_priority,target_status,created_at")
        .eq("village_id", str(village_id))
        .order("created_at", desc=True)
        .limit(20)
        .execute()
        .data
        or []
    )

    alert_ids = [row["alert_id"] for row in targets if row.get("alert_id")]
    if alert_ids:
        alerts = (
            admin.table("alerts")
            .select("*")
            .in_("id", alert_ids)
            .in_("status", PUBLIC_ALERT_STATUSES)
            .order("created_at", desc=True)
            .limit(20)
            .execute()
            .data
            or []
        )
        if alerts:
            public_alert = alerts[0]
            target = next((row for row in targets if str(row.get("alert_id")) == str(public_alert["id"])), None)
            if public_alert.get("event_id"):
                impacts = (
                    admin.table("impact_assessments")
                    .select("event_id,village_id,risk_score,risk_level,time_to_impact_minutes,hazard_path_distance_km,downstream_order,population_at_risk")
                    .eq("event_id", str(public_alert["event_id"]))
                    .eq("village_id", str(village_id))
                    .limit(1)
                    .execute()
                    .data
                    or []
                )
                impact = impacts[0] if impacts else None
            if target and impact is None:
                impact = {
                    "village_id": str(village_id),
                    "risk_score": target.get("risk_score"),
                    "risk_level": None,
                    "time_to_impact_minutes": target.get("time_to_impact_minutes"),
                    "downstream_order": None,
                    "population_at_risk": village.get("population"),
                }

    latest_delivery = None
    acknowledged_at = None
    if public_alert:
        deliveries = _deliveries(village_id, str(public_alert["id"]))
        latest_delivery = deliveries[0] if deliveries else None
        acknowledged_at = _acknowledged_at(deliveries, user["id"])

    village_public = {key: value for key, value in village.items() if key != "basin_id"}
    return {
        "village": village_public,
        "basin": basin,
        "station": station,
        "latest_reading": reading,
        "current_alert": public_alert,
        "ended_warning": None if public_alert else recently_ended_warning(alert_ids),
        "impact": impact,
        "latest_delivery": latest_delivery,
        "acknowledged_at": acknowledged_at,
    }


@router.post("/alerts/{alert_id}/acknowledge")
async def acknowledge(alert_id: UUID, user: dict = Depends(require_roles("community_member"))):
    """Record that this person saw the warning delivered to their village."""
    admin = get_admin_client()
    alert = _one("alerts", {"id": alert_id}, "id,status")
    deliveries = _deliveries(assigned_village(user), str(alert_id))
    if not alert or alert["status"] not in PUBLIC_ALERT_STATUSES or not deliveries:
        raise HTTPException(404, "No public warning to acknowledge for your village")

    existing = _acknowledged_at(deliveries, user["id"])
    if existing:
        return {"acknowledged_at": existing}

    now = datetime.now(timezone.utc).isoformat()
    delivery = deliveries[0]
    metadata = dict(delivery.get("metadata") or {})
    metadata["acknowledged_by"] = {**(metadata.get("acknowledged_by") or {}), user["id"]: now}
    admin.table("alert_deliveries").update(
        {"acknowledged_at": delivery.get("acknowledged_at") or now, "metadata": metadata}
    ).eq("id", str(delivery["id"])).execute()
    return {"acknowledged_at": now}
