# Product requirements

## Scope
Vortex Cloud is a general-purpose hosting platform for:
- Static and dynamic websites
- Web applications and APIs
- Node.js, Python and other supported runtimes
- Bots and long-running workers
- AI applications and agents
- Databases and data services
- Educational platforms and other software projects

## Customer features
- Create, start, stop, restart and delete projects.
- View deployment status, logs and health.
- Manage environment variables and encrypted secrets.
- Upload and manage persistent files.
- Set CPU, memory and storage requests within available capacity.
- Create backups and restore supported data.
- View actual resource usage.

## Owner features
- Manage users, projects, roles and policies.
- Register, drain and inspect worker nodes.
- Manage storage pools and backup policies.
- Monitor fleet health, capacity and incidents.
- Review security and audit events.

## Platform policies
- No monthly restart counter.
- Lifecycle requests are authorized, idempotent and audited.
- Repeated crash loops use exponential backoff and alerts.
- Fair scheduling prevents one project exhausting the fleet.
- Capacity is finite and must be measured and shown honestly.

## Non-functional requirements
- Strong tenant isolation.
- TLS and encrypted secret storage.
- Persistent state independent of worker lifetime.
- Tested backup and restore procedures.
- Metrics/logs for CPU, RAM, disk, network and application health.
- Safe upgrades, rollback and disaster recovery.
