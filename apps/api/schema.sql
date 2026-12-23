-- TrafficVision AI -- PostgreSQL schema (equivalent of app/db/models.py).
-- The API creates tables via SQLAlchemy create_all on startup; this file is
-- the reference DDL for provisioning PostgreSQL directly.
-- Apply: psql "$DATABASE_URL" -f apps/api/schema.sql

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS users (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email         VARCHAR(320) NOT NULL UNIQUE,
    name          VARCHAR(200) NOT NULL DEFAULT '',
    password_hash VARCHAR(255) NOT NULL,
    role          VARCHAR(20)  NOT NULL DEFAULT 'USER' CHECK (role IN ('USER', 'ADMIN')),
    created_at    TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_users_email ON users (email);

CREATE TABLE IF NOT EXISTS projects (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name        VARCHAR(200) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_projects_user_id ON projects (user_id);

CREATE TABLE IF NOT EXISTS video_sources (
    id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    filename         VARCHAR(500) NOT NULL DEFAULT '',
    storage_key      VARCHAR(500) NOT NULL UNIQUE,
    size_bytes       BIGINT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
    content_type     VARCHAR(150) NOT NULL DEFAULT '',
    duration_seconds DOUBLE PRECISION,
    width            INTEGER,
    height           INTEGER,
    fps              DOUBLE PRECISION,
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_video_sources_user_id ON video_sources (user_id);

CREATE TABLE IF NOT EXISTS analyses (
    id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id              UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    project_id           UUID REFERENCES projects(id) ON DELETE SET NULL,
    name                 VARCHAR(300) NOT NULL DEFAULT 'Untitled analysis',
    mode                 VARCHAR(30) NOT NULL DEFAULT 'traffic'
                         CHECK (mode IN ('traffic','people','safety','environmental','custom')),
    source_type          VARCHAR(20) NOT NULL DEFAULT 'demo'
                         CHECK (source_type IN ('upload','url','camera','demo')),
    video_id             UUID REFERENCES video_sources(id) ON DELETE SET NULL,
    source_url           TEXT,
    model                VARCHAR(50) NOT NULL DEFAULT 'demo',
    model_mode           VARCHAR(100),
    status               VARCHAR(20) NOT NULL DEFAULT 'QUEUED'
                         CHECK (status IN ('QUEUED','PROCESSING','COMPLETED','FAILED','CANCELLED')),
    confidence_threshold DOUBLE PRECISION NOT NULL DEFAULT 0.5
                         CHECK (confidence_threshold >= 0 AND confidence_threshold <= 1),
    inference_fps        DOUBLE PRECISION NOT NULL DEFAULT 5 CHECK (inference_fps > 0),
    face_blur_enabled    BOOLEAN NOT NULL DEFAULT TRUE,
    ai_insights_enabled  BOOLEAN NOT NULL DEFAULT TRUE,
    zones                JSONB NOT NULL DEFAULT '[]'::jsonb,
    summary              JSONB,
    error                TEXT,
    created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
    started_at           TIMESTAMPTZ,
    completed_at         TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ix_analyses_user_id ON analyses (user_id);
CREATE INDEX IF NOT EXISTS ix_analyses_status ON analyses (status);

CREATE TABLE IF NOT EXISTS detections (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    analysis_id UUID NOT NULL REFERENCES analyses(id) ON DELETE CASCADE,
    frame_index INTEGER NOT NULL DEFAULT 0,
    timestamp   DOUBLE PRECISION NOT NULL DEFAULT 0,
    class_name  VARCHAR(100) NOT NULL,
    confidence  DOUBLE PRECISION NOT NULL DEFAULT 0 CHECK (confidence >= 0 AND confidence <= 1),
    bbox        JSONB NOT NULL DEFAULT '{}'::jsonb,
    track_id    INTEGER
);
CREATE INDEX IF NOT EXISTS ix_detections_analysis_id ON detections (analysis_id);
CREATE INDEX IF NOT EXISTS ix_detections_class_name ON detections (class_name);

CREATE TABLE IF NOT EXISTS tracked_objects (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    analysis_id UUID NOT NULL REFERENCES analyses(id) ON DELETE CASCADE,
    track_id    INTEGER NOT NULL,
    class_name  VARCHAR(100) NOT NULL DEFAULT '',
    first_seen  DOUBLE PRECISION NOT NULL DEFAULT 0,
    last_seen   DOUBLE PRECISION NOT NULL DEFAULT 0,
    frame_count INTEGER NOT NULL DEFAULT 0,
    UNIQUE (analysis_id, track_id, class_name)
);
CREATE INDEX IF NOT EXISTS ix_tracked_objects_analysis_id ON tracked_objects (analysis_id);

CREATE TABLE IF NOT EXISTS zones (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name       VARCHAR(200) NOT NULL,
    type       VARCHAR(20) NOT NULL DEFAULT 'rectangle'
               CHECK (type IN ('rectangle','polygon','line')),
    points     JSONB NOT NULL DEFAULT '[]'::jsonb,
    color      VARCHAR(30) NOT NULL DEFAULT '#22c55e',
    rules      JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_zones_user_id ON zones (user_id);

CREATE TABLE IF NOT EXISTS zone_events (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    analysis_id UUID REFERENCES analyses(id) ON DELETE CASCADE,
    zone_id     UUID,
    zone_name   VARCHAR(200) NOT NULL DEFAULT '',
    event_type  VARCHAR(100) NOT NULL DEFAULT '',
    timestamp   DOUBLE PRECISION NOT NULL DEFAULT 0,
    details     JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_zone_events_analysis_id ON zone_events (analysis_id);

CREATE TABLE IF NOT EXISTS alerts (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    analysis_id UUID REFERENCES analyses(id) ON DELETE CASCADE,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type        VARCHAR(100) NOT NULL DEFAULT 'alert',
    severity    VARCHAR(20) NOT NULL DEFAULT 'medium',
    timestamp   DOUBLE PRECISION NOT NULL DEFAULT 0,
    zone        VARCHAR(200),
    message     TEXT NOT NULL DEFAULT '',
    reason      TEXT,
    detected    DOUBLE PRECISION,
    threshold   DOUBLE PRECISION,
    confidence  DOUBLE PRECISION,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_alerts_analysis_id ON alerts (analysis_id);
CREATE INDEX IF NOT EXISTS ix_alerts_user_id ON alerts (user_id);
CREATE INDEX IF NOT EXISTS ix_alerts_severity ON alerts (severity);

CREATE TABLE IF NOT EXISTS analysis_metrics (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    analysis_id UUID NOT NULL REFERENCES analyses(id) ON DELETE CASCADE,
    timestamp   DOUBLE PRECISION NOT NULL DEFAULT 0,
    metrics     JSONB NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS ix_analysis_metrics_analysis_id ON analysis_metrics (analysis_id);

CREATE TABLE IF NOT EXISTS reports (
    id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    analysis_id UUID NOT NULL REFERENCES analyses(id) ON DELETE CASCADE,
    format      VARCHAR(10) NOT NULL CHECK (format IN ('json','csv','pdf')),
    storage_key VARCHAR(500) NOT NULL DEFAULT '',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_reports_analysis_id ON reports (analysis_id);

CREATE TABLE IF NOT EXISTS api_keys (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name         VARCHAR(200) NOT NULL DEFAULT 'default',
    key_hash     VARCHAR(64) NOT NULL UNIQUE,
    prefix       VARCHAR(20) NOT NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ix_api_keys_user_id ON api_keys (user_id);
CREATE INDEX IF NOT EXISTS ix_api_keys_key_hash ON api_keys (key_hash);

CREATE TABLE IF NOT EXISTS audit_logs (
    id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    UUID,
    action     VARCHAR(100) NOT NULL,
    details    JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_audit_logs_user_id ON audit_logs (user_id);
