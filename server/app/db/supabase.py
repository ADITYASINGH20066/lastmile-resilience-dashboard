from functools import lru_cache
from typing import Any

from supabase import Client, create_client

from app.core.config import get_settings
from app.db.demo import DemoClient


@lru_cache
def get_admin_client() -> Client | DemoClient:
    settings = get_settings()
    if settings.demo_mode:
        return DemoClient()
    return create_client(settings.supabase_url, settings.supabase_service_role_key)


@lru_cache
def get_public_client() -> Client:
    settings = get_settings()
    return create_client(settings.supabase_url, settings.supabase_anon_key)


def new_auth_client() -> Client:
    """A fresh client per sign-in: supabase-py stores the session on the client,
    so a shared one would leak one user's session into another's request."""
    settings = get_settings()
    return create_client(settings.supabase_url, settings.supabase_anon_key)


def first_row(query: Any) -> dict | None:
    """First matching row or None. single()/maybe_single() raise or return a
    bare None when nothing matches, which turned "not found" into HTTP 500."""
    rows = query.limit(1).execute().data or []
    return rows[0] if rows else None
