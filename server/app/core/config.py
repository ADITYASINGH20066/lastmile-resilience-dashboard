from functools import lru_cache

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # Demo mode uses an in-memory database and one-click role sign-in.
    # Never enable it on a deployment that is meant to hold real data.
    demo_mode: bool = False

    supabase_url: str = ""
    supabase_anon_key: str = ""
    supabase_service_role_key: str = ""
    sensor_ingest_key: str = ""
    # Fetch real river levels from CWC while the server runs.
    live_feed: bool = False
    live_feed_minutes: int = 20
    # Only for scripts/send_levels.py: the site that receives the levels.
    live_site_url: str = ""
    cors_origins: str = "http://localhost:5173,http://localhost:3000"

    model_config = SettingsConfigDict(env_file=".env", case_sensitive=False, extra="ignore")

    @model_validator(mode="after")
    def require_supabase(self) -> "Settings":
        if not self.demo_mode and not (
            self.supabase_url and self.supabase_anon_key and self.supabase_service_role_key
        ):
            raise ValueError(
                "Set SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY, "
                "or set DEMO_MODE=true to run with in-memory demo data"
            )
        return self

    @property
    def cors_origin_list(self) -> list[str]:
        return [x.strip() for x in self.cors_origins.split(",") if x.strip()]


@lru_cache
def get_settings() -> Settings:
    return Settings()
