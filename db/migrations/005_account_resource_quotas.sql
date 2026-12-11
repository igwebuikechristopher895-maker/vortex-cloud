-- Per-account resource ceilings for owner and customer plans.
-- Owner allocation is created on first authenticated owner profile read.
CREATE TABLE IF NOT EXISTS account_resource_quotas (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  storage_bytes BIGINT NOT NULL CHECK (storage_bytes >= 0),
  memory_mib INTEGER NOT NULL CHECK (memory_mib >= 64),
  cpu_millicores INTEGER NOT NULL CHECK (cpu_millicores >= 100),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
