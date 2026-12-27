import asyncio
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse

from app.api import (
    admin, alerts, audit, auth, community, community_member, connectivity, dashboard, health,
    hydro, inbound, live, replay, rivers, sensors, village_authority, village_delivery,
)
from app.core.config import get_settings
from app.services import live_feed

settings = get_settings()


@asynccontextmanager
async def lifespan(_: FastAPI):
    task = asyncio.create_task(live_feed.run_forever()) if settings.live_feed else None
    yield
    if task:
        task.cancel()

app = FastAPI(
    title="SENTINEL-X API",
    version="0.1.0",
    lifespan=lifespan,
    description="Prototype backend for two-river rule-based hazard scoring and resilient alert workflow.",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origin_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(health.router, prefix="/api")
app.include_router(admin.router, prefix="/api")
app.include_router(auth.router, prefix="/api")
app.include_router(rivers.router, prefix="/api")
app.include_router(hydro.router, prefix="/api")
app.include_router(sensors.router, prefix="/api")
app.include_router(community.router, prefix="/api")
app.include_router(alerts.router, prefix="/api")
app.include_router(replay.router, prefix="/api")
app.include_router(live.router, prefix="/api")
app.include_router(dashboard.router, prefix="/api")
app.include_router(village_authority.router, prefix="/api")
app.include_router(community_member.router, prefix="/api")
app.include_router(inbound.router, prefix="/api")
app.include_router(village_delivery.router, prefix="/api")
app.include_router(connectivity.router, prefix="/api")
app.include_router(audit.router, prefix="/api")


DIST = Path(__file__).resolve().parents[2] / "dist"


@app.get("/{path:path}", include_in_schema=False)
def frontend(path: str):
    """Serve the built dashboard, so one service hosts both the UI and the API."""
    if path == "api" or path.startswith("api/"):
        raise HTTPException(404, "Not found")
    if not DIST.is_dir():
        return {"service": "SENTINEL-X", "status": "running", "docs": "/docs"}
    file = (DIST / path).resolve()
    if file.is_relative_to(DIST) and file.is_file():
        return FileResponse(file)
    return FileResponse(DIST / "index.html", headers={"Cache-Control": "no-cache"})
