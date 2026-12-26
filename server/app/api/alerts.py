from __future__ import annotations

from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException

from app.auth.dependencies import OPERATIONAL_ROLES, require_roles
from app.db.supabase import first_row, get_admin_client
from app.schemas import ApprovalCreate, DecisionCreate
from app.services.alert_service import approve_alert, close_alert, dismiss_alert
from app.services.impact_engine import build_impact_assessment

router = APIRouter(prefix="/alerts", tags=["Alerts"])


@router.get("/active")
async def active_alerts(user: dict = Depends(require_roles(*OPERATIONAL_ROLES))):
    del user
    rows = (
        get_admin_client()
        .table("alerts")
        .select("*")
        .in_("status", ["pending_approval", "approved", "dispatching", "active"])
        .order("created_at", desc=True)
        .limit(100)
        .execute()
        .data
        or []
    )
    return {"items": rows}


@router.get("/{alert_id}")
async def get_alert(alert_id: UUID, user: dict = Depends(require_roles(*OPERATIONAL_ROLES))):
    del user
    admin = get_admin_client()
    alert = first_row(admin.table("alerts").select("*").eq("id", str(alert_id)))
    if not alert:
        raise HTTPException(404, "Alert not found")
    targets = admin.table("alert_targets").select("*").eq("alert_id", str(alert_id)).execute().data or []
    deliveries = admin.table("alert_deliveries").select("*").eq("alert_id", str(alert_id)).order("created_at", desc=True).execute().data or []
    return {"alert": alert, "targets": targets, "deliveries": deliveries}


@router.get("/{alert_id}/impact")
async def get_impact(alert_id: UUID, user: dict = Depends(require_roles(*OPERATIONAL_ROLES))):
    del user
    admin = get_admin_client()
    alert = first_row(admin.table("alerts").select("event_id").eq("id", str(alert_id)))
    if not alert or not alert.get("event_id"):
        raise HTTPException(404, "Alert or event not found")
    items = (
        admin.table("impact_assessments")
        .select("event_id,village_id,risk_score,risk_level,time_to_impact_minutes,hazard_path_distance_km,downstream_order,population_at_risk,calculation_method,model_version")
        .eq("event_id", str(alert["event_id"]))
        .order("downstream_order")
        .execute()
        .data
        or []
    )
    return {"event_id": alert["event_id"], "items": items}


@router.post("/{alert_id}/impact")
async def build_impact(alert_id: UUID, user: dict = Depends(require_roles(*OPERATIONAL_ROLES))):
    del user
    alert = first_row(get_admin_client().table("alerts").select("event_id").eq("id", str(alert_id)))
    if not alert or not alert.get("event_id"):
        raise HTTPException(404, "Alert or event not found")
    items = await build_impact_assessment(UUID(alert["event_id"]))
    return {"items": items}


@router.post("/{alert_id}/approve")
async def approve(alert_id: UUID, payload: ApprovalCreate, user: dict = Depends(require_roles(*OPERATIONAL_ROLES))):
    try:
        return await approve_alert(alert_id, user, payload.comments)
    except PermissionError as exc:
        raise HTTPException(403, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


def _decision(action, alert_id: UUID, user: dict, comments: str) -> dict:
    try:
        return action(alert_id, user, comments)
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(409, str(exc)) from exc


@router.post("/{alert_id}/dismiss")
def dismiss(alert_id: UUID, payload: DecisionCreate, user: dict = Depends(require_roles(*OPERATIONAL_ROLES))):
    return _decision(dismiss_alert, alert_id, user, payload.comments)


@router.post("/{alert_id}/close")
def close(alert_id: UUID, payload: DecisionCreate, user: dict = Depends(require_roles(*OPERATIONAL_ROLES))):
    return _decision(close_alert, alert_id, user, payload.comments)
