from fastapi import APIRouter, Depends, HTTPException, Query

from app.auth.dependencies import OPERATIONAL_ROLES, require_roles
from app.db.supabase import first_row, get_admin_client
from app.services.readings import current_readings

router = APIRouter(prefix="/hydro", tags=["Hydrology"])


@router.get("/readings")
async def readings(
    station_code: str = Query(...),
    limit: int = Query(default=50, ge=1, le=500),
    user: dict = Depends(require_roles(*OPERATIONAL_ROLES)),
):
    del user
    admin = get_admin_client()
    station = first_row(admin.table("hydro_stations").select("*").eq("station_code", station_code))
    if not station:
        raise HTTPException(404, "Station not found")
    return {"station": station, "items": current_readings(station["id"], limit)}
