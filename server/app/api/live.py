import secrets

from fastapi import APIRouter, Header, HTTPException

from app.core.config import get_settings
from app.services import live_feed

router = APIRouter(prefix="/live", tags=["Live feed"])


@router.post("/refresh")
async def refresh(x_sensor_key: str | None = Header(default=None)):
    """For an outside scheduler, on hosts that put the server to sleep."""
    settings = get_settings()
    if not settings.live_feed:
        raise HTTPException(409, "The live feed is off. Set LIVE_FEED=true to use it")
    if not settings.sensor_ingest_key:
        raise HTTPException(503, "Set SENSOR_INGEST_KEY to use this endpoint")
    if not secrets.compare_digest((x_sensor_key or "").encode(), settings.sensor_ingest_key.encode()):
        raise HTTPException(401, "Invalid key")
    return await live_feed.refresh()
