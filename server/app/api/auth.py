from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from app.auth.dependencies import create_demo_token, get_current_user
from app.core.config import get_settings
from app.db.supabase import new_auth_client

router = APIRouter(prefix="/auth", tags=["Auth"])


class LoginRequest(BaseModel):
    email: str = Field(min_length=3, max_length=320)
    password: str = Field(min_length=1, max_length=1024)


class RefreshRequest(BaseModel):
    refresh_token: str = Field(min_length=1, max_length=4096)


class DemoLoginRequest(BaseModel):
    role: Literal["control_room", "disaster_authority", "village_authority", "community_member", "admin"]


def _session(response: Any) -> dict:
    if not response.session:
        raise HTTPException(401, "Sign-in did not return a session")
    return {
        "access_token": response.session.access_token,
        "refresh_token": response.session.refresh_token,
    }


def _reject(exc: Exception, message: str) -> HTTPException:
    # Supabase auth errors carry a 4xx status; anything else is an outage.
    if 400 <= int(getattr(exc, "status", None) or 0) < 500:
        return HTTPException(401, message)
    return HTTPException(503, "The sign-in service is unavailable. Try again shortly.")


@router.get("/config")
def config():
    return {"demo_mode": get_settings().demo_mode}


@router.post("/login")
def login(payload: LoginRequest):
    if get_settings().demo_mode:
        raise HTTPException(400, "This server runs in demo mode; choose a demo role instead")
    try:
        response = new_auth_client().auth.sign_in_with_password(
            {"email": payload.email.strip(), "password": payload.password}
        )
    except Exception as exc:
        raise _reject(exc, "Incorrect email or password") from exc
    return _session(response)


@router.post("/refresh")
def refresh(payload: RefreshRequest):
    if get_settings().demo_mode:
        raise HTTPException(401, "Demo sessions cannot be refreshed")
    try:
        response = new_auth_client().auth.refresh_session(payload.refresh_token)
    except Exception as exc:
        raise _reject(exc, "Session expired; sign in again") from exc
    return _session(response)


@router.post("/demo")
def demo_login(payload: DemoLoginRequest):
    if not get_settings().demo_mode:
        raise HTTPException(404, "Not found")
    return {"access_token": create_demo_token(payload.role), "refresh_token": None}


@router.get("/me")
def me(user: dict = Depends(get_current_user)):
    return user
