# Vortex Cloud resource quotas, storage and domains

## 1. Container CPU and memory profiles

Worker provisioning accepts `config.resources`:
```json
{
  "resources": {
    "cpuMillicores": 1000,
    "memoryMiB": 1024
  }
}
```
The agent validates CPU between 100 and 64,000 millicores and memory between 64 and 262,144 MiB. It translates those values into OCI Linux cgroup CPU quota/period and memory limit fields using containerd's `ctr containers create` options. These are hard CPU quota and memory ceilings, not reservations. The host must run a compatible containerd/runc version with cgroup support enabled. Confirm the limits on each host with cgroup inspection before using it for production. This initial CLI adapter does not enforce PID quotas.

## 2. Multi-tenant storage quotas

Apply `db/migrations/003_tenant_storage_domains.sql`. An operator sets a project's quota:
```http
PUT /api/operator/projects/{projectId}/storage-quota
Content-Type: application/json

{ "quotaBytes": 10737418240 }
```
Authenticated project members reserve capacity before an upload:
```http
POST /api/projects/{projectId}/storage/reservations
Content-Type: application/json

{ "bytes": 1048576 }
```
The reservation is atomic per project. If it exceeds the quota the API returns HTTP 403 with `storage_quota_exceeded`. After the object write succeeds, call `POST /api/projects/{projectId}/storage/reservations/{reservationId}/commit`. If the write fails, call the same path ending in `/release`. Each reservation can be finalized once. The quota middleware is reusable by future upload routes; the current repository does not yet include an object-storage upload implementation, so this API reserves accounting capacity rather than storing file bytes.

## 3. Custom domains, reverse proxy and TLS

Run a dedicated Caddy instance on the public ingress host. It must own TCP 80 and 443, have persistent `/data` and `/config`, and keep its admin API bound to loopback only. Configure `CADDY_ADMIN_URL=http://127.0.0.1:2019` and `ACME_EMAIL` in the control-plane environment. Do not point this manager at a Caddy instance with unrelated routes: each reload replaces that dedicated instance's active JSON configuration.

Register a domain:
```http
POST /api/projects/{projectId}/domains
Content-Type: application/json

{ "domain": "app.example.com", "upstream": "http://web.vortex.internal:8080" }
```
The response includes a TXT record name `_vortex-challenge.app.example.com` and a one-time value. Add it to public DNS, and point the domain's A/AAAA record at the Vortex ingress IP. Verify:
```http
POST /api/projects/{projectId}/domains/app.example.com/verify
```
On successful TXT verification, Vortex loads the host route into Caddy. Caddy obtains and renews the certificate through ACME automatically when public DNS resolves to this host and ports 80/443 are reachable. The backend upstream must be an internal DNS name ending in `.vortex.internal`; this avoids accepting arbitrary public URLs or loopback/metadata addresses as proxy targets. Use a private container network and internal DNS to make workload services resolvable.

List and remove domains with the project domain GET and DELETE endpoints. Project membership is checked for every domain operation.

## Operational boundaries

- DNS provider APIs are not integrated: customers must create the TXT and A/AAAA records. Automated DNS-record creation requires a DNS provider plugin and credentials.
- TLS provisioning is automatic through Caddy/ACME after DNS points to the ingress and ownership is proven; it cannot issue a certificate for a domain that does not resolve publicly to the proxy.
- Storage quota enforcement currently covers reservation accounting. An object store and upload pipeline must call reserve before writing, commit on success, and release on failure.
- No database migration or service deployment is performed automatically by committing these files. Apply migration 003 and configure the Caddy service separately.
