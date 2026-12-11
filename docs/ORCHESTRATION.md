# Vortex Cloud orchestration architecture

## Design principles
The control plane is provider-agnostic. User APIs express desired workload state; plugins translate that intent into infrastructure operations. Vendor SDKs must stay inside plugins. The core owns policy, tenancy, desired state, scheduling, audit, and reconciliation.

## Dual-mode workload model
- **Serverless:** request-driven web apps/functions. A provider plugin must implement serverless capability, domain binding, and TLS provisioning. The plugin owns DNS record creation/verification and certificate lifecycle; the control plane records domain intent and readiness.
- **Persistent:** bots, workers, APIs, and services that must remain running. A plugin can back workloads with containers or VPS instances. It implements start/provision, status, stop, restart, destroy, health checks, and optional scaling. Restart requests have no monthly quota; crash-loop backoff and fair-use resource policy prevent restart storms.

## Plugin contract
See `src/orchestration/contracts.js`. Each compute plugin implements:
- `id()`, `capabilities()`
- `provision({deployment, source, secrets, config, signal})`
- `getStatus({providerResourceId})`
- `stop({providerResourceId})`
- `restart({providerResourceId})`
- `destroy({providerResourceId})`

Serverless providers additionally implement `bindDomain` and `provisionTls`. A persistent provider advertises `long-running` and may expose `scale` and health-check operations. Credentials are injected at runtime, never stored in plugin source.

## Dynamic plugin registry
`src/orchestration/plugin-registry.js` composes the compute `ProviderRegistry` and the external `IntegrationRegistry`. Register the containerd adapter with `plugins.registerCompute(new ContainerdProvider({ client }))`; register API modules with `plugins.registerIntegration(manifest, module)`. An operator may load a reviewed, pinned module with `loadTrustedIntegration`. Tenant requests cannot load arbitrary code. See `docs/PLUGIN_DEVELOPMENT.md` for contracts and examples.

External API endpoints are declared with a module manifest and invoked by module/endpoint ID. The built-in fetch helper restricts requests to public HTTPS hosts on an explicit allowlist, rejects redirects, permits GET/POST, and bounds request time and response size. Production deployments must also enforce outbound network policy at the host/container layer to defend against DNS rebinding and cloud metadata access. Apply per-tenant authorization, quotas, output validation, and audit logging.

## GitHub as source of truth
`GitHubClient` resolves repository metadata and an exact commit SHA, manages repository webhooks idempotently, and dispatches GitHub Actions workflows. Configure a narrowly scoped GitHub token as `GITHUB_TOKEN`. Prefer a GitHub App installation token in production, with only Contents:read, Metadata:read, Actions:write, and Webhooks:write permissions as needed. The webhook endpoint must be exposed over HTTPS and validate `X-Hub-Signature-256` against the raw request body.

GitHub remains the source of truth for application source and workflow definitions. Runtime secrets are never written to Git repositories in plaintext.

## Secrets and encoding
`secrets.js` encrypts secret bundles with AES-256-GCM and authenticated associated data. Store only the ciphertext envelope in the control-plane database or, if required, commit only the ciphertext file. Keep `VORTEX_MASTER_KEY` in a separate secret manager or protected host environment, never in GitHub, the database, logs, or deployment artifacts. Rotate keys by decrypting and re-encrypting bundles under a controlled migration. Base64 is encoding, not encryption; it must never be used to protect secrets.

The execution engine decrypts secrets only in memory immediately before passing them to a trusted provider plugin over a protected channel. Plugins must redact secrets from logs and avoid writing them to build output. For GitHub Actions, use GitHub Actions Secrets or OIDC-based short-lived credentials rather than putting plaintext secrets in workflow inputs or repository files.

## Deployment cycle
1. Authenticate and authorize project membership.
2. Validate workload mode and resource policy.
3. Resolve the requested GitHub ref to an immutable commit SHA.
4. Create an idempotent deployment record.
5. Dispatch the repository workflow (when configured) and/or pass the pinned source to the selected compute plugin.
6. For serverless mode, provision the origin, bind domains, create DNS records, and provision/verify TLS.
7. For persistent mode, provision container/VPS runtime and apply health checks/restart policy.
8. Reconcile observed provider status with desired state and record an audit event.

## Containerd compute adapter
`src/orchestration/containerd-provider.js` implements persistent workloads through an injected containerd client adapter. It pulls a configured image, creates a container and task, starts the task, and exposes status/stop/restart/destroy operations. No containerd daemon or adapter is provisioned by this repository. Keep the containerd socket private to the host control plane; never mount it into tenant containers. Enforce CPU, memory, PID, disk, network, and tenant isolation limits in the adapter/runtime.

## Important boundary
This repository currently defines the interfaces and core adapters, not a production-ready cloud. No compute provider, hypervisor, DNS, or certificate authority is provisioned by these interfaces alone. A real provider plugin must be implemented, reviewed, registered, and tested against its conformance suite before customer workloads are enabled.
