import secrets
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, Header, HTTPException
from pydantic import AwareDatetime, BaseModel, Field, FiniteFloat, model_validator

from app.core.config import get_settings
from app.services import live_feed


def require_key(x_sensor_key: str | None = Header(default=None)) -> None:
    settings = get_settings()
    if not settings.live_feed:
        raise HTTPException(409, "The live feed is off. Set LIVE_FEED=true to use it")
    if not settings.sensor_ingest_key:
        raise HTTPException(503, "Set SENSOR_INGEST_KEY to use this endpoint")
    if not secrets.compare_digest((x_sensor_key or "").encode(), settings.sensor_ingest_key.encode()):
        raise HTTPException(401, "Invalid key")


router = APIRouter(prefix="/live", tags=["Live feed"], dependencies=[Depends(require_key)])


class Level(BaseModel):
    observed_at: AwareDatetime
    water_level_m: FiniteFloat


class StationLevels(BaseModel):
    warning_level_m: FiniteFloat = Field(gt=0)
    danger_level_m: FiniteFloat
    highest_flood_level_m: FiniteFloat
    levels: list[Level] = Field(min_length=1, max_length=200)

    @model_validator(mode="after")
    def limits_in_order(self) -> "StationLevels":
        if not self.warning_level_m < self.danger_level_m:
            raise ValueError("The danger level must be above the warning level")
        return self


@router.post("/refresh")
async def refresh():
    """For an outside scheduler, on hosts that put the server to sleep."""
    return await live_feed.refresh()


@router.post("/levels/{station_code}")
async def receive_levels(station_code: str, payload: StationLevels):
    """CWC levels from scripts/send_levels.py, for servers CWC does not answer."""
    levels = sorted({
        row.observed_at.astimezone(timezone.utc): row.water_level_m for row in payload.levels
    }.items())
    limits = payload.model_dump(exclude={"levels"})
    if not await live_feed.receive(station_code, levels, limits, datetime.now(timezone.utc)):
        raise HTTPException(404, "Station not found")
    return {"status": "received", "levels": len(levels)}
