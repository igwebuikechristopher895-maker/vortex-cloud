/**
 * Provider-neutral contracts for Vortex Cloud.
 * Plugins are injected at startup; the core never imports vendor SDKs.
 */
export const PROVIDER_CAPABILITIES = Object.freeze({
  SERVERLESS: "serverless",
  LONG_RUNNING: "long-running",
  DOMAINS: "domains",
  TLS: "tls",
  CONTAINERS: "containers",
  VPS: "vps"
});

export function assertProvider(provider) {
  for (const method of ["id", "capabilities", "provision", "getStatus", "stop", "restart", "destroy"]) {
    if (typeof provider?.[method] !== (method === "id" || method === "capabilities" ? "function" : "function")) {
      throw new TypeError(`Provider plugin is missing required method: ${method}`);
    }
  }
  return provider;
}

/**
 * ComputeProvider plugin contract:
 * id() -> stable provider id
 * capabilities() -> string[]
 * provision({ deployment, source, secrets, config, signal }) -> { providerResourceId, url?, status }
 * getStatus({ providerResourceId }) -> { status, url?, health? }
 * stop/restart/destroy({ providerResourceId }) -> operation result
 *
 * Optional serverless methods: bindDomain({providerResourceId, domain}),
 * provisionTls({providerResourceId, domain}), unbindDomain(...).
 * Optional persistent-service methods: scale({providerResourceId, replicas}),
 * execHealthCheck(...).
 *
 * A plugin must enforce tenant isolation, resource limits, idempotency, and
 * must never log secret values. Provider credentials are injected out-of-band.
 */
export function assertModeSupport(provider, mode) {
  const required = mode === "serverless"
    ? [PROVIDER_CAPABILITIES.SERVERLESS]
    : [PROVIDER_CAPABILITIES.LONG_RUNNING];
  const capabilities = provider.capabilities();
  if (!required.every((capability) => capabilities.includes(capability))) {
    throw new Error(`Provider ${provider.id()} does not support workload mode ${mode}`);
  }
  if (mode === "serverless" &&
      (!capabilities.includes(PROVIDER_CAPABILITIES.DOMAINS) ||
       !capabilities.includes(PROVIDER_CAPABILITIES.TLS))) {
    throw new Error(`Provider ${provider.id()} must support domains and TLS for serverless routing`);
  }
}

export function assertDeploymentRequest(input) {
  if (!input || !["serverless", "persistent"].includes(input.mode)) {
    throw new TypeError("mode must be serverless or persistent");
  }
  if (!input.projectId || !input.github?.owner || !input.github?.repo || !input.github?.ref) {
    throw new TypeError("projectId and GitHub owner, repo, and ref are required");
  }
  if (input.mode === "serverless" && (!Array.isArray(input.domains) || input.domains.length === 0)) {
    throw new TypeError("serverless deployments require at least one domain");
  }
  return input;
}
