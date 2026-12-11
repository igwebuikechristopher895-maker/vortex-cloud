# Security baseline

Before accepting public customer workloads:
- Require administrator MFA and secure authentication.
- Enforce role-based access and per-project authorization.
- Encrypt secrets; never commit credentials or session files.
- Use TLS, firewall rules, rate limits and request validation.
- Run workloads as non-root with least privilege.
- Apply CPU, memory, disk, process and network limits.
- Use seccomp/AppArmor or equivalent isolation.
- Never expose arbitrary host shell execution through the API.
- Authenticate workers and sign worker instructions.
- Keep immutable or append-only audit events for sensitive operations.
- Encrypt backups and test restoration.
- Patch operating systems and runtime components.
- Separate management and tenant workload networks.
