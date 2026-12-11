# ☠ VORTEX CLOUD

**General-purpose cloud hosting platform.** Host websites, web apps, APIs, backend services, bots, AI applications, databases, educational platforms, and other software—not just bots.

## Vision
- 50 TB usable storage target, expandable.
- 500+ projects target, subject to measured workload capacity.
- 24/7 availability objective.
- No monthly start/stop/restart quota.
- Persistent project data and automatic recovery.
- Independently operated infrastructure.

These are engineering targets, not provisioned resources. Actual capacity requires physical machines, disks, power, cooling, and network connectivity.

## Architecture
- **Vortex Core:** identity, API, project metadata, policy and audit.
- **Vortex Compute:** schedules isolated project workloads.
- **Vortex Storage:** persistent volumes, object storage, snapshots and backups.
- **Vortex Recovery:** health checks, reconciliation and safe restart policies.
- **Vortex Console:** dark black/crimson control panel.

## Development status
Foundation stage. No customer workload execution is enabled yet.

## Principles
- General-purpose workload support.
- Self-hostable; no Railway, Render or Supabase dependency for hosting.
- Honest resource accounting; never advertise unprovisioned capacity.
- Tenant isolation, encrypted secrets, audit trails and tested backups.
- No monthly restart quota; crash-loop backoff and fair scheduling protect the infrastructure.

## Roadmap
1. Secure control-plane API and dashboard.
2. Authentication, roles, project metadata and audit events.
3. Worker agent and isolated workload runtime.
4. Persistent storage and backup/restore.
5. Multi-node scheduling, monitoring and recovery.
6. Security/load testing and staged Vortex Bot migration.


## Authentication
Auth.js Express is configured for Google and GitHub OAuth. See [docs/AUTHENTICATION.md](docs/AUTHENTICATION.md) for setup, callback URLs, and required environment variables. OAuth login is not active until provider credentials and AUTH_SECRET are configured on the server.


## Accounts and projects
The next foundation uses PostgreSQL with Auth.js database sessions and a user/project ownership registry. Apply [the identity and projects migration](db/migrations/001_identity_and_projects.sql), configure `DATABASE_URL`, and see [the account setup guide](docs/AUTHENTICATION.md). Project APIs are metadata-only; workload execution is not enabled.
