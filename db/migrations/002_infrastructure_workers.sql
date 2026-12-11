-- Physical infrastructure workers and durable containerd command queue.
CREATE TABLE IF NOT EXISTS infrastructure_hosts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(80) NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','online','offline','disabled')),
  capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
  labels JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_heartbeat_at TIMESTAMPTZ,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS infrastructure_workloads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  host_id UUID NOT NULL REFERENCES infrastructure_hosts(id) ON DELETE CASCADE,
  project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
  name VARCHAR(120) NOT NULL,
  image TEXT NOT NULL,
  desired_state TEXT NOT NULL DEFAULT 'running' CHECK (desired_state IN ('running','stopped','deleted')),
  observed_state TEXT NOT NULL DEFAULT 'queued' CHECK (observed_state IN ('queued','pulling','creating','running','stopped','failed','deleted')),
  config JSONB NOT NULL DEFAULT '{}'::jsonb,
  runtime_metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  last_error TEXT,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS infrastructure_commands (
  id BIGSERIAL PRIMARY KEY,
  host_id UUID NOT NULL REFERENCES infrastructure_hosts(id) ON DELETE CASCADE,
  workload_id UUID NOT NULL REFERENCES infrastructure_workloads(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('provision','start','stop','restart','destroy')),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','leased','succeeded','failed')),
  lease_until TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0,
  result JSONB,
  error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS infra_hosts_status_idx ON infrastructure_hosts(status);
CREATE INDEX IF NOT EXISTS infra_commands_claim_idx ON infrastructure_commands(host_id,status,created_at);
CREATE INDEX IF NOT EXISTS infra_workloads_host_idx ON infrastructure_workloads(host_id,updated_at DESC);
