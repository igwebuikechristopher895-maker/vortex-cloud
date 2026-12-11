# Vortex Cloud resource quotas, storage and domains

This document describes the implemented single-node control-plane path. It does not claim that physical compute or storage capacity has been provisioned.

## 1. Workload CPU and memory limits

Worker provisioning accepts `config.resources`:

```json
{
  "resources": {
    "cpuMillicores": 1000,
    "memoryMiB": 1024
  }
}
```

The worker validates CPU between 100 and 64,000 millicores and memory between 64 and 262,144 MiB. It translates these values into OCI Linux cgroup CPU quota/period and memory limit fields. These are hard ceilings, not reservations. The host must use a compatible containerd/runc version with cgroup support enabled. PID quotas and a full tenant network policy remain separate hardening work.

## 2. Project storage quotas and real uploads

Apply `db/migrations/003_tenant_storage_domains.sql` and `db/migrations/004_storage_objects.sql`. An operator assigns a project's logical storage quota:

```http
PUT /api/operator/projects/{projectId}/storage-quota
Content-Type: application/json

{ "quotaBytes": 10737418240 }
```

An authenticated project member uploads bytes directly:

```http
PUT /api/projects/{projectId}/storage/objects
Content-Type: application/octet-stream
Content-Length: 5
X-File-Name: hello.txt

hello
```

The upload handler:
1. Requires a positive, valid `Content-Length` within `MAX_UPLOAD_BYTES`.
2. Atomically reserves the declared bytes against the project's quota in PostgreSQL before accepting the stream.
3. Streams the request to `STORAGE_ROOT/{projectId}/{objectId}`; it does not buffer the entire file in memory.
4. Confirms the stored byte count matches the declared length and inserts the object metadata.
5. Commits the reservation after the object write succeeds. On failure it removes the partial file/metadata and releases the reservation.

An over-quota upload returns HTTP 403 (`storage_quota_exceeded`); an invalid or oversized upload returns HTTP 413. A project with no configured quota is rejected rather than treated as unlimited.

List object metadata with `GET /api/projects/{projectId}/storage/objects` and read quota usage with `GET /api/projects/{projectId}/storage`. Every operation checks project membership. The upload endpoint is implemented; the repository does not yet expose a tenant-facing object download/delete API.

**Storage boundary:** this implementation stores files on the control-plane node's local persistent disk. PostgreSQL quota accounting is shared metadata, not distributed storage or replication. Back up the object directory and PostgreSQL together. Multi-node object storage, snapshots, independent backups, and capacity monitoring must be added before advertising replicated or 50 TB usable storage.

## 3. Custom domains, DNS automation and HTTPS

Register a domain already owned by the customer:

```http
POST /api/projects/{projectId}/domains
Content-Type: application/json

{ "domain": "app.example.com", "upstream": "http://web.vortex.internal:8080" }
```

The upstream must be an HTTP service on the private Vortex workload network and use the `.vortex.internal` suffix. Public URLs, loopback, and metadata-service addresses are rejected.

### Automatic DNS with Cloudflare

Set these protected Ansible Vault variables:
- `vortex_dns_provider: cloudflare`
- `vortex_cloudflare_api_token`: token scoped to Zone:Read and DNS:Edit for the managed zone
- `vortex_ingress_ipv4` and optionally `vortex_ingress_ipv6`

The control plane creates or updates:
- TXT `_vortex-challenge.app.example.com` with the one-time ownership token
- A `app.example.com` pointing to the configured ingress IPv4 address
- AAAA `app.example.com` when an ingress IPv6 address is configured

The Cloudflare adapter locates the closest accessible parent zone and upserts the requested records. DNS automation is optional; without a configured provider, the API returns the TXT record details for manual DNS setup. This manages DNS records for a domain the customer already owns; it does not purchase or register domain names or change registrar nameservers.

Verify ownership:

```http
POST /api/projects/{projectId}/domains/app.example.com/verify
```

After the TXT proof resolves, Vortex applies the verified route to the dedicated Caddy instance. Caddy obtains and renews TLS certificates through ACME when public DNS points to the ingress and ports 80/443 are reachable. Keep Caddy's admin API bound to loopback. The Caddy manager replaces the active JSON configuration, so use a dedicated Vortex Caddy instance rather than one shared with unrelated sites.

List domains with `GET /api/projects/{projectId}/domains`; remove one with `DELETE /api/projects/{projectId}/domains/{domain}`.

## 4. Infrastructure as Code and continuous deployment

`deploy/ansible/site.yml` provisions Debian/Ubuntu nodes with Node.js 22, PostgreSQL, containerd and Caddy; creates the Vortex service account, database and persistent upload directory; deploys the application; applies database migrations; installs systemd services; and configures automatic service restart. The playbook now restarts the control plane when code/dependencies change and waits for `/api/ready`, which checks both the HTTP service and PostgreSQL connection.

The GitHub Actions workflow:
- Runs syntax checks, the Node test suite, required-asset checks and Ansible syntax validation on pushes and pull requests.
- Runs production provisioning only on a successful push to the main deployment branch when repository variable `VORTEX_DEPLOY_ENABLED=true`.
- Uses SSH host-key verification and encrypted Ansible Vault inputs; it does not store server credentials in Git.

Configure these repository secrets before enabling deployment:
- `VORTEX_SSH_PRIVATE_KEY`
- `VORTEX_SSH_KNOWN_HOSTS` (pre-verified host key; do not disable checking)
- `VORTEX_ANSIBLE_INVENTORY`
- `VORTEX_ANSIBLE_VAULT_FILE` (base64-encoded encrypted Vault YAML)
- `VORTEX_ANSIBLE_VAULT_PASSWORD`

The Vault must contain the required database password, Auth.js secret, Vortex master key, operator email list, public control-plane domain, ACME email and ingress IP. Add OAuth credentials for whichever sign-in providers are enabled. Add Cloudflare variables only if automatic DNS is wanted. Do not enable the deploy variable until a reachable server, DNS, SSH trust and all required secrets are configured.

## 5. Production readiness limits

- A real Debian/Ubuntu host, persistent disk, public IP, firewall access and reliable power/network are still required. Infrastructure-as-Code cannot create physical capacity by itself.
- Worker Agent enrollment is a separate operator action; the worker service is disabled by default in the initial control-plane playbook.
- The current storage backend is single-node local disk. It is not replicated, and its available capacity is the disk actually attached to the provisioned host.
- The 50 TB, 500+ projects and 24/7 availability figures are product targets, not provisioned or tested capacity.
- Initial domain ownership, registrar delegation, OAuth app creation, server enrollment and secret entry require operator action.
