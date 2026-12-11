import { assertModeSupport } from "./contracts.js";

/** Routes serverless and persistent workloads to different eligible plugin pools. */
export class DualModeScheduler {
  constructor(registry) { this.registry = registry; }

  select({ mode, preferredProviderId } = {}) {
    const candidates = preferredProviderId
      ? [this.registry.get(preferredProviderId)]
      : this.registry.list().map(({ id }) => this.registry.get(id));
    const eligible = candidates.filter((provider) => {
      try { assertModeSupport(provider, mode); return true; } catch { return false; }
    });
    if (!eligible.length) throw new Error(`No registered provider supports workload mode: ${mode}`);
    return eligible[0];
  }

  plan({ mode, projectId, preferredProviderId, domains = [] }) {
    const provider = this.select({ mode, preferredProviderId });
    if (mode === "serverless") {
      if (!domains.length) throw new Error("Serverless projects require a domain for DNS and TLS provisioning");
      return { mode, projectId, providerId: provider.id(), routing: "domain-to-serverless-origin", dns: "provider-plugin", tls: "provider-plugin" };
    }
    return { mode, projectId, providerId: provider.id(), runtime: "persistent-container-or-vps", restartPolicy: "unlimited-with-crash-loop-backoff" };
  }
}
