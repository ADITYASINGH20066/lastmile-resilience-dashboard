-- SENTINEL-X database schema.
-- Run in the SQL Editor of a new Supabase project. Existing tables keep their
-- columns and rows, but this does turn on row level security for them.
-- The local demo database (app/db/demo.py) reads its column list from this file.

create table if not exists basins (
    id uuid primary key default gen_random_uuid(),
    basin_code text not null unique,
    basin_name text not null,
    river_system text,
    created_at timestamptz not null default now()
);

create table if not exists villages (
    id uuid primary key default gen_random_uuid(),
    basin_id uuid not null references basins(id) on delete cascade,
    village_code text not null unique,
    village_name text not null,
    district text,
    state text,
    latitude double precision,
    longitude double precision,
    population integer,
    vulnerability_score double precision,
    internet_available boolean,
    cellular_available boolean,
    created_at timestamptz not null default now()
);

create table if not exists user_profiles (
    id uuid primary key references auth.users(id) on delete cascade,
    full_name text,
    role text not null check (role in ('admin','control_room','disaster_authority','village_authority','community_member','observer')),
    village_id uuid references villages(id) on delete set null,
    is_active boolean not null default true,
    created_at timestamptz not null default now()
);

create table if not exists hydro_stations (
    id uuid primary key default gen_random_uuid(),
    basin_id uuid not null references basins(id) on delete cascade,
    source_id uuid,
    station_code text not null unique,
    station_name text not null,
    river_name text,
    district text,
    state text,
    latitude double precision,
    longitude double precision,
    warning_level_m double precision,
    danger_level_m double precision,
    highest_flood_level_m double precision,
    created_at timestamptz not null default now()
);

create table if not exists hydro_readings (
    id uuid primary key default gen_random_uuid(),
    station_id uuid not null references hydro_stations(id) on delete cascade,
    observed_at timestamptz not null,
    water_level_m double precision,
    water_level_rate_m_hr double precision,
    data_mode text not null default 'historical',
    replayed_at timestamptz,
    created_at timestamptz not null default now()
);

create table if not exists sensor_devices (
    id uuid primary key default gen_random_uuid(),
    sensor_code text not null unique,
    sensor_type text not null,
    unit text,
    is_simulated boolean not null default true,
    is_active boolean not null default true,
    metadata jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create table if not exists sensor_readings (
    id uuid primary key default gen_random_uuid(),
    sensor_id uuid not null references sensor_devices(id) on delete cascade,
    observed_at timestamptz not null default now(),
    numeric_value double precision,
    unit text,
    battery_percentage double precision,
    latitude double precision,
    longitude double precision,
    quality_score double precision,
    raw_data jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create table if not exists community_reports (
    id uuid primary key default gen_random_uuid(),
    report_code text not null unique,
    village_id uuid references villages(id) on delete set null,
    station_id uuid references hydro_stations(id) on delete set null,
    reporter_user_id uuid references auth.users(id) on delete set null,
    submitted_at timestamptz not null default now(),
    latitude double precision,
    longitude double precision,
    report_type text not null,
    description text,
    severity text not null,
    multimedia_url text,
    verification_status text not null default 'pending',
    trust_score double precision,
    metadata jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create table if not exists events (
    id uuid primary key default gen_random_uuid(),
    event_code text not null unique,
    hazard_type text not null,
    title text not null,
    description text,
    latitude double precision,
    longitude double precision,
    basin_id uuid references basins(id) on delete set null,
    first_observed_at timestamptz,
    last_observed_at timestamptz,
    confidence_score double precision,
    confidence_level text,
    status text not null default 'active',
    created_at timestamptz not null default now(),
    updated_at timestamptz default now()
);

create table if not exists event_observations (
    id uuid primary key default gen_random_uuid(),
    event_id uuid not null references events(id) on delete cascade,
    source_id uuid,
    feed_ingestion_id uuid,
    observation_type text not null,
    is_supporting_evidence boolean not null default true,
    created_at timestamptz not null default now()
);

create table if not exists rule_evaluations (
    id uuid primary key default gen_random_uuid(),
    hydro_reading_id uuid references hydro_readings(id) on delete cascade,
    sensor_reading_id uuid references sensor_readings(id) on delete set null,
    community_report_id uuid references community_reports(id) on delete set null,
    event_id uuid references events(id) on delete set null,
    engine_version text,
    level_score double precision,
    rate_score double precision,
    sensor_score double precision,
    community_score double precision,
    persistence_score double precision,
    total_score double precision not null,
    risk_level text not null,
    alert_recommended boolean not null default false,
    alert_priority text,
    reasons jsonb not null default '[]'::jsonb,
    input_snapshot jsonb not null default '{}'::jsonb,
    evaluated_at timestamptz not null default now()
);

create table if not exists impact_assessments (
    id uuid primary key default gen_random_uuid(),
    event_id uuid not null references events(id) on delete cascade,
    village_id uuid not null references villages(id) on delete cascade,
    risk_score double precision,
    risk_level text,
    time_to_impact_minutes double precision,
    hazard_path_distance_km double precision,
    downstream_order integer,
    population_at_risk integer,
    calculation_method text,
    model_version text,
    details jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now(),
    unique (event_id, village_id)
);

create table if not exists alerts (
    id uuid primary key default gen_random_uuid(),
    alert_code text not null unique,
    event_id uuid references events(id) on delete cascade,
    cap_identifier text,
    message_type text,
    scope text,
    hazard_type text,
    title text not null,
    description text,
    instruction text,
    priority text,
    urgency text,
    severity text,
    certainty text,
    status text not null default 'pending_approval',
    approved_by uuid references auth.users(id) on delete set null,
    approved_at timestamptz,
    cap_payload jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create table if not exists alert_approvals (
    id uuid primary key default gen_random_uuid(),
    alert_id uuid not null references alerts(id) on delete cascade,
    user_id uuid references auth.users(id) on delete set null,
    action text not null,
    comments text,
    created_at timestamptz not null default now()
);

create table if not exists alert_targets (
    id uuid primary key default gen_random_uuid(),
    alert_id uuid not null references alerts(id) on delete cascade,
    village_id uuid not null references villages(id) on delete cascade,
    risk_score double precision,
    time_to_impact_minutes double precision,
    target_priority text,
    target_status text not null default 'pending',
    created_at timestamptz not null default now(),
    unique (alert_id, village_id)
);

create table if not exists alert_deliveries (
    id uuid primary key default gen_random_uuid(),
    alert_id uuid not null references alerts(id) on delete cascade,
    village_id uuid references villages(id) on delete cascade,
    node_id uuid,
    channel text not null,
    delivery_status text not null default 'pending',
    attempt_number integer not null default 1,
    sent_at timestamptz,
    delivered_at timestamptz,
    acknowledged_at timestamptz,
    failure_reason text,
    is_simulated boolean not null default true,
    metadata jsonb not null default '{}'::jsonb,
    created_at timestamptz not null default now()
);

create index if not exists idx_hydro_readings_station_time on hydro_readings (station_id, observed_at desc);
create index if not exists idx_rule_evaluations_time on rule_evaluations (evaluated_at desc);
create index if not exists idx_community_reports_station_time on community_reports (station_id, submitted_at desc);
create index if not exists idx_community_reports_reporter on community_reports (reporter_user_id);
create index if not exists idx_alert_deliveries_village_time on alert_deliveries (village_id, created_at desc);

-- The API uses the service-role key, which bypasses row level security. With no
-- policies, the public anon key can read nothing. The Android app needs the
-- read-only policies in android/SUPABASE_READ_SETUP.md.
alter table basins enable row level security;
alter table villages enable row level security;
alter table user_profiles enable row level security;
alter table hydro_stations enable row level security;
alter table hydro_readings enable row level security;
alter table sensor_devices enable row level security;
alter table sensor_readings enable row level security;
alter table community_reports enable row level security;
alter table events enable row level security;
alter table event_observations enable row level security;
alter table rule_evaluations enable row level security;
alter table impact_assessments enable row level security;
alter table alerts enable row level security;
alter table alert_approvals enable row level security;
alter table alert_targets enable row level security;
alter table alert_deliveries enable row level security;
