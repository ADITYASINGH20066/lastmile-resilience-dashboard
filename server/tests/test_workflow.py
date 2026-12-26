from uuid import uuid4

import pytest
from pydantic import ValidationError

from app.core.config import Settings
from app.db.supabase import get_admin_client
from app.services.rule_engine import _create_pending_alert


def replay(client, headers, river="DESANG"):
    response = client.post(f"/api/demo/replay/{river}", json={}, headers=headers)
    assert response.status_code == 200, response.text
    return response.json()


def table(name):
    return get_admin_client().table(name).select("*").execute().data


PROTECTED = [
    "/api/auth/me", "/api/dashboard/summary", "/api/rivers", "/api/rivers/DESANG/stations",
    "/api/rivers/DESANG/villages", "/api/hydro/readings?station_code=CWC_MELLI", "/api/alerts/active",
    "/api/inbound/summary?river_code=DESANG", "/api/village-delivery/summary?river_code=DESANG",
    "/api/connectivity/summary?river_code=DESANG", "/api/admin/summary", "/api/audit",
    "/api/village-authority/summary", "/api/community-member/summary", "/api/community/options",
    "/api/community/reports/recent",
]


@pytest.mark.parametrize("path", PROTECTED)
def test_reads_need_a_session(client, path):
    assert client.get(path).status_code == 401
    assert client.get(path, headers={"Authorization": "Bearer nope"}).status_code == 401


@pytest.mark.parametrize("role", ["village_authority", "community_member"])
def test_local_roles_cannot_see_operations(client, login, role):
    headers = login(role)
    for path in PROTECTED:
        if any(part in path for part in ("dashboard", "alerts", "inbound", "delivery", "connectivity", "admin", "audit", "hydro", "recent")):
            assert client.get(path, headers=headers).status_code == 403, path
    assert client.post("/api/demo/replay/DESANG", json={}, headers=headers).status_code == 403


@pytest.mark.parametrize("river", ["DESANG", "TEESTA"])
def test_operational_pages_load(client, login, river):
    headers = login("control_room")
    replay(client, headers, river)
    for path in ("inbound", "village-delivery", "connectivity"):
        response = client.get(f"/api/{path}/summary?river_code={river}", headers=headers)
        assert response.status_code == 200, response.text
        assert not response.json().get("source_errors")
    admin = client.get("/api/admin/summary", headers=login("admin")).json()
    assert admin["source_errors"] == []


def test_full_warning_chain(client, login):
    control, authority = login("control_room"), login("disaster_authority")
    village, citizen = login("village_authority"), login("community_member")

    alert = replay(client, control)["alert"]
    assert alert["status"] == "pending_approval"
    # Before approval the public sees nothing and nothing is dispatched.
    assert client.get("/api/community-member/summary", headers=citizen).json()["current_alert"] is None
    assert table("alert_deliveries") == []

    url = f"/api/alerts/{alert['id']}/approve"
    assert client.post(url, json={}, headers=citizen).status_code == 403
    assert client.post(url, json={}, headers=village).status_code == 403
    approved = client.post(url, json={"comments": "Confirmed by phone"}, headers=authority)
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "active"
    delivered = len(table("alert_deliveries"))
    assert client.post(url, json={}, headers=control).status_code == 400
    assert len(table("alert_deliveries")) == delivered

    # An acknowledgement exists only once a person gives it.
    assert all(row["acknowledged_at"] is None for row in table("alert_deliveries"))
    seen = client.get("/api/community-member/summary", headers=citizen).json()
    assert seen["current_alert"]["id"] == alert["id"]
    assert seen["acknowledged_at"] is None
    ack = f"/api/community-member/alerts/{alert['id']}/acknowledge"
    first = client.post(ack, headers=citizen).json()["acknowledged_at"]
    assert client.post(ack, headers=citizen).json()["acknowledged_at"] == first
    assert client.get("/api/community-member/summary", headers=citizen).json()["acknowledged_at"] == first

    local = client.get("/api/village-authority/summary", headers=village).json()
    assert local["alert_target"]["target_status"] == "reached"

    trail = client.get("/api/audit", headers=control).json()["items"]
    assert {"evaluation", "alert", "approval", "delivery", "acknowledgement"} <= {item["kind"] for item in trail}
    approval = next(item for item in trail if item["kind"] == "approval")
    assert approval["actor"] == "Demo Disaster Authority"
    assert approval["detail"] == "Confirmed by phone"


def test_report_is_scoped_and_counts_only_when_verified(client, login):
    citizen, village = login("community_member"), login("village_authority")
    summary = client.get("/api/community-member/summary", headers=citizen).json()
    body = {"station_id": summary["station"]["id"], "report_type": "water_rise", "severity": "high"}

    others = client.get("/api/rivers/TEESTA/villages", headers=citizen).json()["items"]
    assert client.post("/api/community/reports", json={**body, "village_id": others[0]["id"]}, headers=citizen).status_code == 403

    created = client.post("/api/community/reports", json=body, headers=citizen)
    assert created.status_code == 200, created.text
    assert created.json()["evaluation"]["evaluation"]["community_score"] == 0
    report = created.json()["report"]
    assert report["village_id"] == summary["village"]["id"]

    verify = f"/api/community/reports/{report['id']}/verify"
    assert client.post(verify, headers=citizen).status_code == 403
    verified = client.post(verify, headers=village)
    assert verified.json()["evaluation"]["evaluation"]["community_score"] == 5
    assert client.post(verify, headers=village).status_code == 409


def test_village_authority_cannot_verify_another_village(client, login):
    control = login("control_room")
    river = client.get("/api/rivers/TEESTA/stations", headers=control).json()["items"][0]
    other = client.get("/api/rivers/TEESTA/villages", headers=control).json()["items"][0]
    report = client.post(
        "/api/community/reports",
        json={"station_id": river["id"], "village_id": other["id"], "report_type": "flood", "severity": "high"},
        headers=control,
    ).json()["report"]
    assert client.post(f"/api/community/reports/{report['id']}/verify", headers=login("village_authority")).status_code == 404


def test_sensor_ingestion_needs_the_key(client):
    body = {"sensor_code": "ESP32-1", "sensor_type": "water_level", "numeric_value": 95, "unit": "m"}
    assert client.post("/api/sensors/readings", json=body).status_code == 401
    assert client.post("/api/sensors/readings", json=body, headers={"X-Sensor-Key": "test-only-key"}).status_code == 200


def test_missing_records_are_404(client, login):
    headers = login("control_room")
    for path in (f"/api/alerts/{uuid4()}", f"/api/alerts/{uuid4()}/impact", "/api/rivers/NILE/villages",
                 "/api/hydro/readings?station_code=NOPE", "/api/nope"):
        assert client.get(path, headers=headers).status_code == 404, path


def test_server_refuses_to_start_unconfigured():
    with pytest.raises(ValidationError):
        Settings(_env_file=None, demo_mode=False, supabase_url="")


def test_waiting_alert_follows_rising_risk_only(client, login):
    headers = login("control_room")
    alert = replay(client, headers)["alert"]
    latest = max(table("rule_evaluations"), key=lambda row: row["total_score"])

    # The alert is created at the first score over the threshold; the replay then
    # rises to critical and the approver must see that.
    stored = table("alerts")
    assert len(stored) == 1 and stored[0]["id"] == alert["id"]
    assert latest["alert_priority"] == "P0"
    assert (stored[0]["priority"], stored[0]["severity"]) == ("P0", "Extreme")
    assert f"{latest['total_score']:.1f}/100" in stored[0]["description"]

    event = table("events")[0]
    station = {"station_code": "X", "station_name": "Lower", "river_name": "Desang"}
    lower = {"id": str(uuid4()), "total_score": 72.0}
    assert _create_pending_alert(event, station, lower, "P1")["priority"] == "P0"

    # What was approved and sent stays as it was.
    client.post(f"/api/alerts/{alert['id']}/approve", json={}, headers=headers)
    before = table("alerts")[0]
    higher = {"id": str(uuid4()), "total_score": 99.0}
    _create_pending_alert(event, station, higher, "P0")
    assert table("alerts") == [before]
