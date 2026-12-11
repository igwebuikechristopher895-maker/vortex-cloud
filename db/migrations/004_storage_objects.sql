-- Actual file objects tracked against each project's transactional storage quota.
CREATE TABLE IF NOT EXISTS project_storage_objects (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id UUID NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  bytes BIGINT NOT NULL CHECK (bytes > 0),
  content_type VARCHAR(160) NOT NULL,
  original_name VARCHAR(180) NOT NULL,
  storage_key TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS project_storage_objects_project_idx
  ON project_storage_objects(project_id, created_at DESC);
