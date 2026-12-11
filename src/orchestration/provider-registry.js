import { assertProvider } from "./contracts.js";

export class ProviderRegistry {
  #providers = new Map();

  register(provider) {
    assertProvider(provider);
    if (this.#providers.has(provider.id())) throw new Error(`Provider already registered: ${provider.id()}`);
    this.#providers.set(provider.id(), provider);
    return this;
  }

  get(id) {
    const provider = this.#providers.get(id);
    if (!provider) throw new Error(`Unknown compute provider: ${id}`);
    return provider;
  }

  list() {
    return [...this.#providers.values()].map((provider) => ({
      id: provider.id(),
      capabilities: provider.capabilities()
    }));
  }
}
