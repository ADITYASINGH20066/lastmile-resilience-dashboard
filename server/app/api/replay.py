from fastapi import APIRouter, Depends, HTTPException

from app.auth.dependencies import require_roles
from app.core.config import get_settings
from app.db.supabase import get_admin_client
from app.schemas import ReplayRequest
from app.services import live_feed
from app.services.replay_service import replay_river

router = APIRouter(prefix="/demo", tags=["Demo"])


@router.post("/replay/{river_code}")
async def replay(
    river_code: str,
    payload: ReplayRequest,
    user: dict = Depends(require_roles("control_room", "admin")),
):
    del user
    try:
        return await replay_river(
            river_code=river_code,
            station_code=payload.station_code,
            limit=payload.limit,
            delay_seconds=payload.delay_seconds,
        )
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc


@router.post("/reset")
async def reset(user: dict = Depends(require_roles("control_room", "admin"))):
    """Restore the seeded demo data. Not available against a real database."""
    del user
    if not get_settings().demo_mode:
        raise HTTPException(404, "Not found")
    get_admin_client().reset()
    if get_settings().live_feed:
        await live_feed.restore()
    return {"status": "reset"}
