from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator


ReportType = Literal[
    "flood",
    "landslide",
    "water_rise",
    "avalanche",
    "damaged_infrastructure",
    "blocked_route",
    "unusual_sound",
    "other",
]

Severity = Literal["low", "moderate", "high", "critical"]

HazardType = Literal[
    "flood",
    "flash_flood",
    "glof",
    "landslide",
    "avalanche",
    "earthquake",
    "rainfall",
    "unknown",
    "other",
]


class SensorReadingCreate(BaseModel):
    sensor_code: str = Field(min_length=2, max_length=100)
    sensor_type: Literal[
        "water_level",
        "rainfall",
        "seismic",
        "vibration",
        "camera",
        "temperature",
        "humidity",
        "multi_sensor",
        "other",
    ]
    numeric_value: float
    unit: str = Field(min_length=1, max_length=50)
    station_id: UUID | None = None
    battery_percentage: float | None = Field(default=None, ge=0, le=100)
    latitude: float | None = None
    longitude: float | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class CommunityReportCreate(BaseModel):
    station_id: UUID
    village_id: UUID | None = None
    report_type: ReportType
    severity: Severity
    description: str | None = Field(default=None, max_length=2000)
    latitude: float | None = None
    longitude: float | None = None
    multimedia_url: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)

    @field_validator("description")
    @classmethod
    def clean_description(cls, value: str | None) -> str | None:
        return value.strip() if value else None


class ApprovalCreate(BaseModel):
    comments: str | None = Field(default=None, max_length=1000)


class DecisionCreate(BaseModel):
    """Dismissing an alert or ending a warning always needs a reason."""

    comments: str = Field(max_length=1000)

    @field_validator("comments")
    @classmethod
    def require_reason(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("Give a reason for the audit trail")
        return value.strip()


class ReplayRequest(BaseModel):
    station_code: str | None = None
    limit: int = Field(default=20, ge=1, le=100)
    delay_seconds: float = Field(default=0, ge=0, le=10)
