import { ProviderRegistry } from "./provider-registry.js";
import { IntegrationRegistry } from "./integration-registry.js";

/** Unified facade over compute providers and external API integrations. */
export class PluginRegistry {
  constructor(options = {}) {
    this.providers = options.providers || new ProviderRegistry();
    this.integrations = options.integrations || new IntegrationRegistry(options);
  }
  registerCompute(provider) { this.providers.register(provider); return this; }
  registerIntegration(manifest, module) { this.integrations.register(manifest, module); return this; }
  loadTrustedIntegration(options) { return this.integrations.loadTrusted(options); }
  list() {
    return {
      compute: this.providers.list(),
      integrations: this.integrations.list()
    };
  }
}
