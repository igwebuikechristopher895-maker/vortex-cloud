# Vortex Cloud architecture

## Control plane
Authentication, authorization, API, project metadata, scheduler, policy engine and audit trail. The control plane must never execute customer code directly.

## Compute plane
Owned worker machines run isolated workloads. A narrowly scoped worker agent accepts authenticated, signed jobs. Workloads run non-root with CPU, memory, disk and network limits.

## Storage plane
Persistent storage is independent of ephemeral containers. Track raw capacity, usable capacity after redundancy, backup capacity, replication factor, recovery point objective and recovery time objective. A replica in the same failure domain is not a backup.

## Core services
- vortex-api
- vortex-auth
- vortex-projects
- vortex-scheduler
- vortex-worker-agent
- vortex-storage
- vortex-recovery
- vortex-observability
- vortex-console

## Workload lifecycle
1. User submits a lifecycle request.
2. API authenticates and authorizes it.
3. Scheduler checks capacity and policy.
4. An idempotent signed job is queued.
5. Worker agent performs the narrowly scoped operation.
6. Worker reports observed state and logs.
7. Reconciler compares desired and observed state.

## Restart policy
No monthly restart quota. Implement authorization, idempotency, audit events, bounded concurrency and exponential backoff for repeated crashes. Avoid restart storms that starve other projects.

## Availability
A 24/7 objective requires redundant compute, storage, power, network paths, monitoring and tested recovery. Multiple nodes alone do not guarantee high availability.

## Initial technology evaluation
Ubuntu Server, K3s, containerd, PostgreSQL, an S3-compatible object-storage layer, Prometheus and Grafana are candidate open-source components. They are software and do not supply physical resources.
