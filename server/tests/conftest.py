import os

os.environ["DEMO_MODE"] = "true"
os.environ["SENSOR_INGEST_KEY"] = "test-only-key"
os.environ["LIVE_FEED"] = "false"

import pytest
from fastapi.testclient import TestClient

from app.db.supabase import get_admin_client
from app.main import app


@pytest.fixture
def client():
    get_admin_client().reset()
    return TestClient(app)


@pytest.fixture
def login(client):
    def _login(role: str) -> dict:
        token = client.post("/api/auth/demo", json={"role": role}).json()["access_token"]
        return {"Authorization": f"Bearer {token}"}

    return _login
