from __future__ import annotations

import secrets

from fastapi import Depends, Header, HTTPException, status

from app.core.config import get_settings
from app.db.demo import demo_user_id
from app.db.supabase import first_row, get_admin_client, get_public_client

# Roles that work across a whole basin rather than one village.
OPERATIONAL_ROLES = ("control_room", "disaster_authority", "admin")

# Demo mode only: random access token -> role. Cleared on restart.
_demo_tokens: dict[str, str] = {}


def create_demo_token(role: str) -> str:
    token = secrets.token_urlsafe(32)
    _demo_tokens[token] = role
    return token


def _identify(token: str) -> tuple[str, str | None]:
    if get_settings().demo_mode:
        return demo_user_id(_demo_tokens[token]), None
    user = get_public_client().auth.get_user(token).user
    return str(user.id), getattr(user, "email", None)


# Plain "def": FastAPI runs it in a thread, so the blocking Supabase calls
# do not stall other requests.
def get_current_user(authorization: str | None = Header(default=None)) -> dict:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Bearer access token required",
        )

    token = authorization.split(" ", 1)[1].strip()
    try:
        user_id, email = _identify(token)
    except Exception as exc:
        raise HTTPException(status_code=401, detail="Invalid or expired access token") from exc

    try:
        profile = first_row(
            get_admin_client()
            .table("user_profiles")
            .select("id,full_name,role,village_id,is_active")
            .eq("id", user_id)
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail="Unable to load user profile") from exc

    if not profile or not profile.get("is_active", True):
        raise HTTPException(status_code=403, detail="User profile is not active or does not exist")

    return {
        "id": user_id,
        "email": email,
        "full_name": profile.get("full_name"),
        "role": profile.get("role"),
        "village_id": profile.get("village_id"),
    }


def require_roles(*allowed_roles: str):
    def dependency(user: dict = Depends(get_current_user)) -> dict:
        if user.get("role") not in allowed_roles:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Required role: one of {', '.join(allowed_roles)}",
            )
        return user

    return dependency


def assigned_village(user: dict) -> str:
    """The village a local user belongs to. Always from the profile, never the client."""
    if not user.get("village_id"):
        raise HTTPException(status_code=403, detail="Your account is not assigned to a village yet")
    return str(user["village_id"])
