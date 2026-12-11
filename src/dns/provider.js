export class DnsProviderRegistry {
  constructor() { this.providers = new Map(); }
  register(name, provider) {
    if (!/^[a-z][a-z0-9-]{1,31}$/.test(name) || !provider || typeof provider.ensureRecord !== "function") throw new TypeError("invalid_dns_provider");
    this.providers.set(name, provider);
    return this;
  }
  get(name) {
    const provider = this.providers.get(name);
    if (!provider) throw new Error("dns_provider_not_configured");
    return provider;
  }
}

export class CloudflareDnsProvider {
  constructor({ apiToken, fetchImpl = fetch }) {
    if (!apiToken) throw new TypeError("cloudflare_dns_api_token_required");
    this.token = apiToken;
    this.fetch = fetchImpl;
    this.base = "https://api.cloudflare.com/client/v4";
  }
  async #request(path, options = {}) {
    const response = await this.fetch(`${this.base}${path}`, {
      ...options,
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json", ...(options.headers || {}) },
      signal: AbortSignal.timeout(15000)
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || body.success === false) throw new Error(`dns_provider_request_failed_${response.status}`);
    return body.result;
  }
  async #zone(domain) {
    const labels = domain.split(".");
    for (let index = 0; index < labels.length - 1; index++) {
      const candidate = labels.slice(index).join(".");
      const result = await this.#request(`/zones?name=${encodeURIComponent(candidate)}&status=active`);
      if (result?.length) return result[0].id;
    }
    throw new Error("cloudflare_zone_not_found_or_not_accessible");
  }
  async ensureRecord({ domain, type, name, content, proxied = false, ttl = 1 }) {
    if (!["TXT","A","AAAA"].includes(type)) throw new Error("unsupported_dns_record_type");
    const zoneId = await this.#zone(domain);
    const query = new URLSearchParams({ type, name });
    const existing = await this.#request(`/zones/${zoneId}/dns_records?${query}`);
    const record = { type, name, content, ttl, ...(type === "TXT" ? {} : { proxied }) };
    if (existing?.length) {
      const result = await this.#request(`/zones/${zoneId}/dns_records/${existing[0].id}`, { method: "PUT", body: JSON.stringify(record) });
      return { id: result.id, type, name, action: "updated" };
    }
    const result = await this.#request(`/zones/${zoneId}/dns_records`, { method: "POST", body: JSON.stringify(record) });
    return { id: result.id, type, name, action: "created" };
  }
}

export function createDnsProviderFromEnv(env = process.env) {
  const registry = new DnsProviderRegistry();
  if (env.DNS_PROVIDER === "cloudflare") {
    registry.register("cloudflare", new CloudflareDnsProvider({ apiToken: env.CLOUDFLARE_API_TOKEN }));
  }
  if (!env.DNS_PROVIDER) return null;
  return registry.get(env.DNS_PROVIDER);
}
