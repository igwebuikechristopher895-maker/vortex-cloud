# Vortex Cloud plugin development

## Compute plugins

A compute plugin implements the contract in `src/orchestration/contracts.js` and is registered with `ProviderRegistry.register(plugin)`. The containerd implementation is `ContainerdProvider`; it accepts an injected adapter so the control plane stays independent of a particular Node SDK. The adapter must connect to a protected containerd socket and implement image pull, container/task creation, start, status, stop, and deletion operations.

Example:

```js
import { ProviderRegistry } from "../src/orchestration/provider-registry.js";
import { ContainerdProvider } from "../src/orchestration/containerd-provider.js";

const providers = new ProviderRegistry();
providers.register(new ContainerdProvider({ client: containerdAdapter }));
```

A container image must be pinned by tag or digest. Production deployments should require immutable digests, apply CPU/memory/PID/storage limits, use per-tenant namespaces or equivalent isolation, and never expose the containerd socket to tenant workloads.

## External API integration modules

API integrations use `IntegrationRegistry`, separate from compute providers. A module exports an `invoke(context)` function and declares named endpoints in a manifest. Endpoint destinations must be public HTTPS hosts and are checked against a host allowlist. Requests have bounded timeouts and response sizes; redirects are rejected. Only GET and POST are supported by the built-in fetch helper.

```js
const manifest = {
  id: "weather-data",
  version: "1.0.0",
  endpoints: [{
    name: "current",
    method: "GET",
    url: "https://api.example.com/v1/current",
    allowedHosts: ["api.example.com"],
    secretRef: "weather-api-token",
    timeoutMs: 8000
  }]
};

const weatherModule = {
  async invoke({ input, fetchJson }) {
    return fetchJson({ query: { city: input.city } });
  }
};

integrations.register(manifest, weatherModule);
```

For modules stored outside the application, an operator-controlled loader may load a reviewed, pinned artifact:

```js
await integrations.loadTrusted({
  manifest,
  loader: () => import("./reviewed-modules/weather-data.js")
});
```

Never import code directly from a user-supplied URL, execute uploaded source with `eval`/dynamic function construction, or let tenant requests register modules. Require review, version pinning, tenant authorization, and audit records before enabling a module. Store API credentials in a secret manager and resolve them by reference; do not commit secrets to GitHub or return them to module callers.

## Safety and content handling

The plugin system is an integration boundary, not a way to bypass platform rules. Modules may retrieve data from authorized APIs, but data must still pass applicable safety, privacy, copyright, and platform-policy checks before being displayed or acted on. Apply per-tenant scopes, data minimization, rate limits, output validation, and redaction. The registry does not disable or suppress content safeguards.


## Physical compute host enrollment

Apply `db/migrations/002_infrastructure_workers.sql`. Set `VORTEX_OPERATOR_EMAILS` to a comma-separated allowlist of operator account emails. Operators authenticate with their normal Vortex Cloud session and use:
- `POST /api/operator/hosts` to enroll a host (the bearer token is shown once).
- `GET /api/operator/hosts` and `PATCH /api/operator/hosts/:hostId` to inspect or disable/re-enable a host.
- `POST /api/operator/hosts/:hostId/workloads` to queue provision/start/stop/restart/destroy operations.
- `GET /api/operator/hosts/:hostId/workloads` to inspect runtime state.

The host agent initiates outbound HTTPS requests using its host-scoped bearer token:
- `POST /api/worker/heartbeat`
- `POST /api/worker/commands/next`
- `POST /api/worker/commands/:commandId/result`

Tokens are stored as SHA-256 hashes and returned only once. Commands are leased transactionally from PostgreSQL. Run the host agent as a separate, unprivileged service with access to the local containerd socket; do not expose containerd's socket over the network or mount it into tenant containers. Enforce host firewalling, TLS, resource quotas, image provenance, per-tenant isolation, and secret injection from a host-side secret store. The current worker API queues commands; an actual host agent that translates commands into containerd operations must be installed on each physical machine before workloads can run.

To route the execution engine through an enrolled physical host, instantiate the worker-backed provider and register it with the same plugin registry:

```js
import { PluginRegistry } from "../src/orchestration/plugin-registry.js";
import { InfrastructureWorkerConnector } from "../src/orchestration/worker-connector.js";
import { InfrastructureWorkerProvider } from "../src/orchestration/infrastructure-worker-provider.js";

const connector = new InfrastructureWorkerConnector({ pool });
const plugins = new PluginRegistry();
plugins.registerCompute(new InfrastructureWorkerProvider({ connector, hostId }));
const engine = new ExecutionEngine({ plugins, github, deploymentStore, audit });
```

Provisioning returns a queued deployment while the host agent claims and executes the durable command. The execution engine must preserve that queued state until the worker reports its observed runtime state.


## Physical Worker Agent

The host-side service lives in `src/worker-agent/`. See [`WORKER_AGENT.md`](./WORKER_AGENT.md) for Linux installation, systemd configuration, environment variables, supported operations, and security limitations. Run it with `npm run start:worker`. The agent polls over outbound HTTPS and invokes the local `ctr` binary without a shell. Its first adapter requires immutable SHA-256 image digests and a configured registry allowlist; unsupported resource, mount, environment, and privileged settings fail closed.
