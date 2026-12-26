from __future__ import annotations

from datetime import datetime, timedelta, timezone
from uuid import UUID

from app.db.supabase import first_row, get_admin_client
from app.services.impact_engine import build_impact_assessment


async def approve_alert(
    alert_id: UUID,
    user: dict,
    comments: str | None = None,
) -> dict:
    admin = get_admin_client()

    # Find the alert.
    alert_rows = (
        admin.table("alerts")
        .select("*")
        .eq("id", str(alert_id))
        .limit(1)
        .execute()
        .data
        or []
    )

    if not alert_rows:
        raise ValueError("Alert not found")

    alert = alert_rows[0]

    # Only draft/pending alerts may be approved.
    if alert["status"] not in {
        "draft",
        "pending_approval",
    }:
        raise ValueError(
            f"Alert cannot be approved from status "
            f"'{alert['status']}'"
        )

    # The API already restricts approval to:
    # control_room / disaster_authority / admin.
    if user.get("role") not in {
        "control_room",
        "disaster_authority",
        "admin",
    }:
        raise PermissionError(
            "Only authorized control-room/disaster roles "
            "can approve alert dispatch"
        )

    now = datetime.now(timezone.utc).isoformat()

    # Mark the alert as approved.
    updated_response = (
        admin.table("alerts")
        .update(
            {
                "status": "approved",
                "approved_by": user["id"],
                "approved_at": now,
            }
        )
        .eq("id", str(alert_id))
        # Claim it atomically, so two approvers cannot dispatch the alert twice.
        .in_("status", ["draft", "pending_approval"])
        .select("*")
        .execute()
    )

    if not updated_response.data:
        raise ValueError(
            "This alert was already approved by someone else"
        )

    updated_alert = updated_response.data[0]

    # Record the approval action.
    admin.table("alert_approvals").insert(
        {
            "alert_id": str(alert_id),
            "user_id": user["id"],
            "action": "approved",
            "comments": comments,
        }
    ).execute()

    # Make sure impact assessments exist.
    await ensure_impact_assessment(
        alert["event_id"]
    )

    # Create targets and perform simulated dispatch.
    await create_targets_and_dispatch(
        str(alert_id)
    )

    # Return the latest alert state from the database.
    refreshed_rows = (
        admin.table("alerts")
        .select("*")
        .eq("id", str(alert_id))
        .limit(1)
        .execute()
        .data
        or []
    )

    if refreshed_rows:
        return refreshed_rows[0]

    return updated_alert


def _decide(alert_id: UUID, user: dict, allowed: list[str], action: str, comments: str) -> dict:
    """Move an alert out of one of the allowed statuses and record who did it."""
    admin = get_admin_client()
    alert = first_row(admin.table("alerts").select("*").eq("id", str(alert_id)))
    if not alert:
        raise LookupError("Alert not found")

    now = datetime.now(timezone.utc).isoformat()
    updated = (
        admin.table("alerts")
        .update({
            "status": action,
            "cap_payload": {**(alert.get("cap_payload") or {}), f"{action}_at": now},
        })
        .eq("id", str(alert_id))
        # Checked by the database, so two people cannot decide differently.
        .in_("status", allowed)
        .execute()
        .data
    )
    if not updated:
        raise ValueError(f"This alert is already {alert['status'].replace('_', ' ')}")

    admin.table("alert_approvals").insert(
        {"alert_id": str(alert_id), "user_id": user["id"], "action": action, "comments": comments}
    ).execute()
    return updated[0]


def dismiss_alert(alert_id: UUID, user: dict, reason: str) -> dict:
    """Turn down a waiting alert. Nothing is sent to any village."""
    return _decide(alert_id, user, ["draft", "pending_approval"], "dismissed", reason)


def close_alert(alert_id: UUID, user: dict, reason: str) -> dict:
    """End a warning that was sent. A later dangerous reading starts a new event."""
    alert = _decide(alert_id, user, ["approved", "dispatching", "active"], "closed", reason)
    if alert.get("event_id"):
        get_admin_client().table("events").update({"status": "closed"}).eq("id", alert["event_id"]).execute()
    return alert


def recently_ended_warning(alert_ids: list[str]) -> dict | None:
    """The last warning ended within a day, so villages are told it is over."""
    if not alert_ids:
        return None
    rows = (
        get_admin_client()
        .table("alerts")
        .select("id,title,cap_payload")
        .in_("id", alert_ids)
        .eq("status", "closed")
        .execute()
        .data
        or []
    )
    ended = [(str((row.get("cap_payload") or {}).get("closed_at") or ""), row) for row in rows]
    if not ended:
        return None
    ended_at, row = max(ended, key=lambda item: item[0])
    if ended_at < (datetime.now(timezone.utc) - timedelta(days=1)).isoformat():
        return None
    return {"title": row["title"], "ended_at": ended_at}


async def ensure_impact_assessment(
    event_id: str,
) -> list[dict]:
    admin = get_admin_client()

    existing = (
        admin.table("impact_assessments")
        .select("*")
        .eq("event_id", event_id)
        .execute()
        .data
        or []
    )

    if existing:
        return existing

    # Use the same impact engine used by the rest
    # of the prototype.
    return await build_impact_assessment(
        UUID(event_id)
    )


async def create_targets_and_dispatch(
    alert_id: str,
) -> dict:
    admin = get_admin_client()

    alert_rows = (
        admin.table("alerts")
        .select("*")
        .eq("id", alert_id)
        .limit(1)
        .execute()
        .data
        or []
    )

    if not alert_rows:
        raise ValueError("Alert not found")

    alert = alert_rows[0]
    event_id = alert["event_id"]

    # Get existing impact assessments.
    impacts = (
        admin.table("impact_assessments")
        .select("*")
        .eq("event_id", event_id)
        .order(
            "time_to_impact_minutes",
            desc=False,
        )
        .execute()
        .data
        or []
    )

    # If none exist, build them now.
    if not impacts:
        impacts = await ensure_impact_assessment(
            event_id
        )

    target_rows = []

    for impact in impacts:
        target_rows.append(
            {
                "alert_id": alert_id,
                "village_id": impact["village_id"],
                "risk_score": impact.get("risk_score"),
                "time_to_impact_minutes": impact.get(
                    "time_to_impact_minutes"
                ),
                "target_priority": alert.get(
                    "priority",
                    "P2",
                ),
                "target_status": "pending",
            }
        )

    # Avoid creating duplicate targets.
    if target_rows:
        admin.table("alert_targets").upsert(
            target_rows,
            on_conflict="alert_id,village_id",
        ).execute()

    await dispatch_to_targets(alert_id)

    return {
        "targets_created": len(target_rows),
    }


async def dispatch_to_targets(
    alert_id: str,
) -> None:
    admin = get_admin_client()

    alert_rows = (
        admin.table("alerts")
        .select("*")
        .eq("id", alert_id)
        .limit(1)
        .execute()
        .data
        or []
    )

    if not alert_rows:
        raise ValueError("Alert not found")

    targets = (
        admin.table("alert_targets")
        .select("*")
        .eq("alert_id", alert_id)
        .execute()
        .data
        or []
    )

    # Communication remains simulated in the current prototype.
    for target in targets:
        village_rows = (
            admin.table("villages")
            .select(
                "id,village_name,"
                "internet_available,"
                "cellular_available"
            )
            .eq(
                "id",
                target["village_id"],
            )
            .limit(1)
            .execute()
            .data
            or []
        )

        village = (
            village_rows[0]
            if village_rows
            else {}
        )

        internet_available = (
            village.get("internet_available")
            is True
        )

        cellular_available = (
            village.get("cellular_available")
            is True
        )

        if internet_available:
            channels = ["app_push"]

        elif cellular_available:
            channels = ["sms", "call"]

        else:
            channels = [
                "lora",
                "siren",
                "strobe",
                "voice_pa",
            ]

        delivery_rows = []

        now = datetime.now(
            timezone.utc
        ).isoformat()

        for channel in channels:
            delivery_rows.append(
                {
                    "alert_id": alert_id,
                    "village_id": target[
                        "village_id"
                    ],
                    "node_id": None,
                    "channel": channel,
                    "delivery_status": "delivered",
                    "attempt_number": 1,
                    "sent_at": now,
                    "delivered_at": now,
                    "acknowledged_at": None,
                    "failure_reason": None,
                    "is_simulated": True,
                    "metadata": {
                        "demo": True,
                        "note": (
                            "Simulated dispatch; "
                            "replace with real channel "
                            "provider later"
                        ),
                    },
                }
            )

        if delivery_rows:
            admin.table(
                "alert_deliveries"
            ).insert(
                delivery_rows
            ).execute()

        admin.table(
            "alert_targets"
        ).update(
            {
                "target_status": "reached"
            }
        ).eq(
            "id",
            target["id"],
        ).execute()

    # Once simulated dispatch has completed,
    # move the alert to active.
    admin.table("alerts").update(
        {
            "status": "active"
        }
    ).eq(
        "id",
        alert_id,
    # A warning ended during dispatch must stay ended.
    ).in_(
        "status",
        ["approved", "dispatching"],
    ).execute()
