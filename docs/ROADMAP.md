# Roadmap

## Phase 0 — Foundation
Define product scope, repository structure, architecture and security baseline.

## Phase 1 — Control-plane MVP
Authentication, owner roles, project metadata API, audit events and responsive dark/crimson console. No public workload execution yet.

## Phase 2 — Private single-node lab
Install and harden an owned test machine. Deploy worker agent and container runtime. Test isolated sample workloads and lifecycle operations.

## Phase 3 — Persistent storage
Provision real disks. Implement volumes, object storage, snapshots and independent backups. Test restore and disk-failure scenarios.

## Phase 4 — Multi-node platform
Add scheduler, node health, capacity accounting, redundancy and maintenance workflows.

## Phase 5 — General-purpose beta
Security review, load testing, tenant-isolation tests, capacity-based limits and customer documentation.

## Phase 6 — Vortex Bot migration
Back up production code and sessions, restore into staging, verify pairing and reconnect behavior, then cut over only after tests and rollback preparation.
