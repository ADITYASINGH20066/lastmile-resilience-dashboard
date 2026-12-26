from __future__ import annotations

from fastapi import APIRouter, Depends, Query

from app.auth.dependencies import OPERATIONAL_ROLES, require_roles
from app.db.supabase import get_admin_client

router = APIRouter(prefix="/audit", tags=["Audit"])


@router.get("")
def audit_trail(
    limit: int = Query(default=100, ge=1, le=200),
    user: dict = Depends(require_roles(*OPERATIONAL_ROLES)),
):
    """Decision trail assembled from stored records; nothing is inferred from UI state."""
    del user
    admin = get_admin_client()

    def latest(table: str, column: str) -> list[dict]:
        return admin.table(table).select("*").order(column, desc=True).limit(limit).execute().data or []

    alerts = latest("alerts", "created_at")
    approvals = latest("alert_approvals", "created_at")
    deliveries = latest("alert_deliveries", "created_at")
    reports = latest("community_reports", "submitted_at")
    evaluations = (
        admin.table("rule_evaluations")
        .select("id,total_score,risk_level,alert_recommended,evaluated_at")
        .order("evaluated_at", desc=True)
        .limit(limit)
        .execute()
        .data
        or []
    )

    people = {
        str(row["id"]): row
        for row in admin.table("user_profiles").select("id,full_name,role").execute().data or []
    }
    villages = {
        str(row["id"]): row["village_name"]
        for row in admin.table("villages").select("id,village_name").execute().data or []
    }
    alert_codes = {str(row["id"]): row.get("alert_code") for row in alerts}

    def person(user_id: str | None) -> str:
        row = people.get(str(user_id)) if user_id else None
        return (row or {}).get("full_name") or (row or {}).get("role") or "Unknown user"

    items: list[dict] = []

    def add(kind: str, row: dict, at: str | None, actor: str, title: str, detail: str) -> None:
        if at:
            items.append({"id": f"{kind}-{row['id']}", "kind": kind, "at": at, "actor": actor, "title": title, "detail": detail})

    for row in evaluations:
        outcome = "alert recommended" if row.get("alert_recommended") else "no alert recommended"
        add("evaluation", row, row.get("evaluated_at"), "Rule engine",
            f"Risk scored {row.get('total_score')}/100", f"{row.get('risk_level')} · {outcome}")
    for row in alerts:
        add("alert", row, row.get("created_at"), "Rule engine",
            f"Alert {row.get('alert_code')} created", f"{row.get('priority')} · {row.get('title')}")
    for row in approvals:
        code = alert_codes.get(str(row.get("alert_id"))) or row.get("alert_id")
        add("approval", row, row.get("created_at"), person(row.get("user_id")),
            f"Alert {code} {row.get('action')}", row.get("comments") or "No comment recorded")
    for row in deliveries:
        village = villages.get(str(row.get("village_id")), "Unknown village")
        note = "simulated" if row.get("is_simulated") else "provider record"
        add("delivery", row, row.get("created_at"), "Dispatch service",
            f"{row.get('channel')} to {village}", f"{row.get('delivery_status')} · {note}")
        acknowledgements = (row.get("metadata") or {}).get("acknowledged_by") or {}
        for user_id, at in acknowledgements.items():
            add("acknowledgement", {"id": f"{row['id']}-{user_id}"}, at, person(user_id),
                f"Warning acknowledged in {village}", str(row.get("channel")))
    for row in reports:
        village = villages.get(str(row.get("village_id")), "Unknown village")
        add("report", row, row.get("submitted_at"), person(row.get("reporter_user_id")),
            f"Community report from {village}",
            f"{row.get('report_type')} · {row.get('severity')} · {row.get('verification_status')}")

    items.sort(key=lambda item: item["at"], reverse=True)
    return {"items": items[:limit]}
