"""In-memory stand-in for the Supabase client, used only when DEMO_MODE=true.

It implements the small part of the query builder this project uses, so every
endpoint and the rule engine run unchanged without a Supabase project. Data is
lost on restart. Column names are checked against scripts/schema.sql.
"""

from __future__ import annotations

import copy
import json
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from uuid import NAMESPACE_URL, uuid4, uuid5

SCHEMA_PATH = Path(__file__).resolve().parents[2] / "scripts" / "schema.sql"
DEFAULTS = {"is_active": True, "is_simulated": True, "metadata": {}, "raw_data": {}, "details": {}}


def _now() -> str:
    return datetime.now(timezone.utc).isoformat()


def load_columns() -> dict[str, list[str]]:
    sql = SCHEMA_PATH.read_text(encoding="utf-8")
    tables: dict[str, list[str]] = {}
    for name, body in re.findall(r"create table if not exists (\w+) \((.*?)\n\);", sql, re.S):
        names = [line.split()[0] for line in body.strip().splitlines()]
        tables[name] = [column for column in names if column != "unique"]
    return tables


def _same(left: Any, right: Any) -> bool:
    if left is None or right is None:
        return False
    if isinstance(left, bool) or isinstance(right, bool):
        return left is right
    return str(left) == str(right)


class DemoQuery:
    def __init__(self, client: "DemoClient", table: str):
        if table not in client.columns:
            raise ValueError(f"Unknown table: {table}")
        self._client = client
        self._table = table
        self._action = "select"
        self._payload: Any = None
        self._conflict: list[str] = []
        self._fields: list[str] | None = None
        self._filters: list = []
        self._orders: list[tuple[str, bool]] = []
        self._limit: int | None = None
        self._mode = "many"

    def _column(self, name: str) -> str:
        if name not in self._client.columns[self._table]:
            raise ValueError(f"Unknown column: {self._table}.{name}")
        return name

    def select(self, columns: str = "*") -> "DemoQuery":
        names = [part.strip() for part in columns.split(",")]
        self._fields = None if names == ["*"] else [self._column(name) for name in names]
        return self

    def _write(self, action: str, payload: Any) -> "DemoQuery":
        for row in payload if isinstance(payload, list) else [payload]:
            for name in row:
                self._column(name)
        self._action, self._payload = action, payload
        return self

    def insert(self, payload: Any) -> "DemoQuery":
        return self._write("insert", payload)

    def update(self, payload: dict) -> "DemoQuery":
        return self._write("update", payload)

    def upsert(self, payload: Any, on_conflict: str = "id") -> "DemoQuery":
        self._conflict = on_conflict.split(",")
        return self._write("upsert", payload)

    def eq(self, column: str, value: Any) -> "DemoQuery":
        self._column(column)
        self._filters.append(lambda row: _same(row.get(column), value))
        return self

    def in_(self, column: str, values: Any) -> "DemoQuery":
        self._column(column)
        allowed = list(values)
        self._filters.append(lambda row: any(_same(row.get(column), value) for value in allowed))
        return self

    def lt(self, column: str, value: Any) -> "DemoQuery":
        self._column(column)
        self._filters.append(lambda row: row.get(column) is not None and row[column] < value)
        return self

    def order(self, column: str, desc: bool = False) -> "DemoQuery":
        self._orders.append((self._column(column), desc))
        return self

    def limit(self, count: int) -> "DemoQuery":
        self._limit = count
        return self

    def single(self) -> "DemoQuery":
        self._mode = "single"
        return self

    def maybe_single(self) -> "DemoQuery":
        self._mode = "maybe"
        return self

    def _new_row(self, payload: dict) -> dict:
        row = {}
        for column in self._client.columns[self._table]:
            if column == "id":
                row[column] = str(uuid4())
            elif column in {"created_at", "evaluated_at", "submitted_at", "updated_at"}:
                row[column] = _now()
            else:
                row[column] = copy.deepcopy(DEFAULTS.get(column))
        # JSON round trip: same value types a real API response would have.
        row.update(json.loads(json.dumps(payload, default=str)))
        return row

    def execute(self) -> Any:
        rows = self._client.rows[self._table]
        if self._action in {"insert", "upsert"}:
            payloads = self._payload if isinstance(self._payload, list) else [self._payload]
            result = []
            for payload in payloads:
                existing = None
                if self._action == "upsert":
                    existing = next(
                        (row for row in rows if all(_same(row.get(key), payload.get(key)) for key in self._conflict)),
                        None,
                    )
                if existing is not None:
                    existing.update(json.loads(json.dumps(payload, default=str)))
                    result.append(existing)
                else:
                    row = self._new_row(payload)
                    rows.append(row)
                    result.append(row)
        else:
            result = [row for row in rows if all(check(row) for check in self._filters)]
            if self._action == "update":
                for row in result:
                    row.update(json.loads(json.dumps(self._payload, default=str)))
            # Newest insert first among equal timestamps, as a user would expect.
            for column, desc in reversed(self._orders):
                if desc:
                    result = result[::-1]
                present = [row for row in result if row.get(column) is not None]
                missing = [row for row in result if row.get(column) is None]
                present.sort(key=lambda row: row[column], reverse=desc)
                result = missing + present if desc else present + missing
            if self._limit is not None:
                result = result[: self._limit]

        data = copy.deepcopy(result)
        if self._fields is not None:
            data = [{name: row.get(name) for name in self._fields} for row in data]
        if self._mode == "maybe" and not data:
            return None
        if self._mode != "many":
            if len(data) != 1:
                raise ValueError("Query did not return exactly one row")
            return SimpleNamespace(data=data[0])
        return SimpleNamespace(data=data)


def _id(name: str) -> str:
    return str(uuid5(NAMESPACE_URL, f"sentinel-x-demo/{name}"))


# The warning, danger and highest levels are CWC's, read on 27 December 2026.
# Everything else is illustrative: the readings are made up, and the village
# figures are not census data or surveyed coordinates.
DEMO_BASINS = [
    {
        "code": "DESANG",
        "name": "Desang",
        "station": ("CWC_NANGLAMORAGHAT", "Nanglamoraghat", "Sivasagar", "Assam", 27.0, 94.7, 93.46, 94.46, 96.6),
        "levels": [92.9, 93.0, 93.2, 93.4, 93.6, 93.9, 94.2, 94.6, 95.1, 95.6, 96.1, 96.65],
        "villages": [
            ("JAPISAGIYA", "Japisagiya Gaon", 27.02, 94.68, 2845, 88, False, False),
            ("DEROI_HABI", "Desang Deroi Habi", 27.05, 94.64, 1204, 79, False, True),
            ("RAJAN_BAGAN", "Rajan Bagan", 27.08, 94.6, 955, 71, True, True),
        ],
    },
    {
        "code": "TEESTA",
        "name": "Teesta",
        "station": ("CWC_MELLI", "Melli", "Kalimpong", "West Bengal", 27.09, 88.45, 226.0, 227.0, 228.0),
        "levels": [224.6, 224.8, 225.0, 225.3, 225.6, 225.9, 226.2, 226.5, 226.7, 226.9, 227.1, 227.3],
        "villages": [
            ("MELLI_BAZAR", "Melli Bazar", 27.08, 88.45, 3100, 82, True, True),
            ("TEESTA_BAZAR", "Teesta Bazar", 27.05, 88.43, 2200, 76, False, True),
            ("RAMBI", "Rambi Bazar", 26.98, 88.43, 1650, 70, False, False),
        ],
    },
]

DEMO_USERS = {
    "control_room": ("Demo Control Room Operator", None),
    "disaster_authority": ("Demo Disaster Authority", None),
    "village_authority": ("Demo Village Authority", "JAPISAGIYA"),
    "community_member": ("Demo Community Member", "JAPISAGIYA"),
    "admin": ("Demo System Admin", None),
}


class DemoClient:
    def __init__(self) -> None:
        self.columns = load_columns()
        self.rows: dict[str, list[dict]] = {}
        self.reset()

    def table(self, name: str) -> DemoQuery:
        return DemoQuery(self, name)

    def reset(self) -> None:
        self.rows = {name: [] for name in self.columns}
        start = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0) - timedelta(hours=12)
        for basin in DEMO_BASINS:
            basin_id = _id(basin["code"])
            self.table("basins").insert(
                {"id": basin_id, "basin_code": basin["code"], "basin_name": basin["name"], "river_system": "Brahmaputra"}
            ).execute()
            code, name, district, state, lat, lon, warning, danger, highest = basin["station"]
            station_id = _id(code)
            self.table("hydro_stations").insert(
                {
                    "id": station_id, "basin_id": basin_id, "station_code": code, "station_name": name,
                    "river_name": basin["name"], "district": district, "state": state, "latitude": lat,
                    "longitude": lon, "warning_level_m": warning, "danger_level_m": danger,
                    "highest_flood_level_m": highest,
                }
            ).execute()
            for vcode, vname, vlat, vlon, population, vulnerability, internet, cellular in basin["villages"]:
                self.table("villages").insert(
                    {
                        "id": _id(vcode), "basin_id": basin_id, "village_code": vcode, "village_name": vname,
                        "district": district, "state": state, "latitude": vlat, "longitude": vlon,
                        "population": population, "vulnerability_score": vulnerability,
                        "internet_available": internet, "cellular_available": cellular,
                    }
                ).execute()
            previous = None
            for hour, level in enumerate(basin["levels"]):
                self.table("hydro_readings").insert(
                    {
                        "station_id": station_id, "observed_at": (start + timedelta(hours=hour)).isoformat(),
                        "water_level_m": level,
                        "water_level_rate_m_hr": round(level - previous, 2) if previous is not None else 0.0,
                        "data_mode": "historical",
                    }
                ).execute()
                previous = level
        for role, (full_name, village) in DEMO_USERS.items():
            self.table("user_profiles").insert(
                {
                    "id": demo_user_id(role), "full_name": full_name, "role": role,
                    "village_id": _id(village) if village else None, "is_active": True,
                }
            ).execute()


def demo_user_id(role: str) -> str:
    return _id(f"user/{role}")
