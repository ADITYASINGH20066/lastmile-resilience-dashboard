from __future__ import annotations

from datetime import datetime, timezone
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException

from app.auth.dependencies import assigned_village, get_current_user, require_roles
from app.db.supabase import first_row, get_admin_client
from app.schemas import CommunityReportCreate
from app.services.rule_engine import evaluate_community_report

router = APIRouter(prefix="/community", tags=["Community"])


@router.get("/options")
async def report_options(user: dict = Depends(get_current_user)):
    del user
    return {
        "rivers": [
            {"code": "TEESTA", "name": "Teesta"},
            {"code": "DESANG", "name": "Desang"},
        ],
        "report_types": [
            {"value": "flood", "label": "Flood / water entering area"},
            {"value": "water_rise", "label": "River water rising rapidly"},
            {"value": "landslide", "label": "Landslide"},
            {"value": "avalanche", "label": "Avalanche"},
            {
                "value": "damaged_infrastructure",
                "label": "Damaged road / bridge / infrastructure",
            },
            {"value": "blocked_route", "label": "Road / route blocked"},
            {"value": "unusual_sound", "label": "Unusual sound / vibration"},
            {"value": "other", "label": "Other observation"},
        ],
        "severity_levels": [
            {"value": "low", "label": "Low"},
            {"value": "moderate", "label": "Moderate"},
            {"value": "high", "label": "High"},
            {"value": "critical", "label": "Critical"},
        ],
    }


@router.post("/reports")
async def create_report(
    payload: CommunityReportCreate,
    user: dict = Depends(
        require_roles(
            "community_member",
            "village_authority",
            "control_room",
            "admin",
        )
    ),
):
    admin = get_admin_client()

    if user["role"] in {"village_authority", "community_member"}:
        village_id = assigned_village(user)
        if payload.village_id and str(payload.village_id) != village_id:
            raise HTTPException(403, "You can submit reports only for your assigned village")
    elif payload.village_id:
        village_id = str(payload.village_id)
    else:
        raise HTTPException(400, "village_id is required for this report")

    village = first_row(
        admin.table("villages").select("id,basin_id,latitude,longitude").eq("id", village_id)
    )
    if not village:
        raise HTTPException(404, "Village not found")

    station = first_row(
        admin.table("hydro_stations").select("id,basin_id").eq("id", str(payload.station_id))
    )
    if not station:
        raise HTTPException(404, "Selected station not found")
    if str(station["basin_id"]) != str(village["basin_id"]):
        raise HTTPException(400, "Station does not belong to the village's basin")

    now = datetime.now(timezone.utc).isoformat()

    report_code = (
        f"CR-{datetime.now(timezone.utc).strftime('%Y%m%d%H%M%S')}-"
        f"{uuid4().hex[:8].upper()}"
    )

    report_response = (
        admin.table("community_reports")
        .insert(
            {
                "report_code": report_code,
                "village_id": village_id,
                "station_id": str(payload.station_id),
                "submitted_at": now,
                "latitude": payload.latitude if payload.latitude is not None else village.get("latitude"),
                "longitude": payload.longitude if payload.longitude is not None else village.get("longitude"),
                "report_type": payload.report_type,
                "description": payload.description,
                "severity": payload.severity,
                "multimedia_url": payload.multimedia_url,
                "reporter_user_id": user["id"],
                "verification_status": "pending",
                "trust_score": None,
                "metadata": payload.metadata,
            }
        )
        .select("*")
        .execute()
    )

    if not report_response.data:
        raise ValueError("Failed to create community report")

    row = report_response.data[0]

    evaluation = evaluate_community_report(row)

    return {
        "report": row,
        "evaluation": evaluation,
    }


@router.post("/reports/{report_id}/verify")
async def verify_report(
    report_id: UUID,
    user: dict = Depends(require_roles("village_authority", "control_room", "admin")),
):
    """Confirm a report. Only verified reports count towards the risk score."""
    admin = get_admin_client()
    report = first_row(admin.table("community_reports").select("*").eq("id", str(report_id)))
    if not report or (
        user["role"] == "village_authority" and str(report.get("village_id")) != assigned_village(user)
    ):
        raise HTTPException(404, "Report not found")

    metadata = {
        **(report.get("metadata") or {}),
        "verified_by": user["id"],
        "verified_at": datetime.now(timezone.utc).isoformat(),
    }
    rows = (
        admin.table("community_reports")
        .update({"verification_status": "verified", "metadata": metadata})
        .eq("id", str(report_id))
        .eq("verification_status", "pending")
        .select("*")
        .execute()
        .data
    )
    if not rows:
        raise HTTPException(409, "This report has already been reviewed")

    evaluation = evaluate_community_report(rows[0]) if rows[0].get("station_id") else None
    return {"report": rows[0], "evaluation": evaluation}


@router.get("/reports/recent")
async def recent_reports(
    limit: int = 20,
    user: dict = Depends(
        require_roles(
            "control_room",
            "disaster_authority",
            "admin",
        )
    ),
):
    del user

    rows = (
        get_admin_client()
        .table("community_reports")
        .select(
            "id,report_code,village_id,station_id,submitted_at,"
            "latitude,longitude,report_type,description,severity,"
            "multimedia_url,verification_status,trust_score,metadata"
        )
        .order("submitted_at", desc=True)
        .limit(min(limit, 100))
        .execute()
        .data
        or []
    )

    return {"items": rows}
