import { isIP } from "node:net";

const METHODS = new Set(["GET", "POST"]);
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 1_000_000;

function assertId(value, label) {
  if (typeof value !== "string" || !/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(value)) {
    throw new TypeError(`${label} must be a 2-64 character identifier`);
  }
}
function isPrivateHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) return true;
  const version = isIP(host);
  if (version === 4) {
    const octets = host.split(".").map(Number);
    return octets[0] === 10 || octets[0] === 127 || octets[0] === 0 ||
      (octets[0] === 169 && octets[1] === 254) ||
      (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168);
  }
  if (version === 6) return host === "::1" || host === "::" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:");
  return false;
}
function validateEndpoint(endpoint) {
  if (!endpoint || typeof endpoint !== "object") throw new TypeError("Endpoint definition is required");
  const method = String(endpoint.method || "GET").toUpperCase();
  if (!METHODS.has(method)) throw new Error("Only GET and POST API endpoints are supported");
  const url = new URL(endpoint.url);
  if (url.protocol !== "https:" || url.username || url.password || isPrivateHost(url.hostname)) {
    throw new Error("API endpoints must use public HTTPS hosts without embedded credentials");
  }
  const hosts = (endpoint.allowedHosts || [url.hostname]).map((host) => String(host).toLowerCase());
  if (!hosts.includes(url.hostname.toLowerCase())) throw new Error("Endpoint host is not in its allowlist");
  return { ...endpoint, method, url: url.toString(), allowedHosts: hosts };
}

/**
 * Registry for explicitly registered API modules. Loading code is an operator action:
 * pass a trusted loader that resolves a pinned, reviewed module. Requests cannot import code.
 */
export class IntegrationRegistry {
  #modules = new Map();
  constructor({ secretResolver = async () => undefined, fetchImpl = globalThis.fetch } = {}) {
    if (typeof fetchImpl !== "function") throw new TypeError("A Fetch-compatible implementation is required");
    this.secretResolver = secretResolver;
    this.fetchImpl = fetchImpl;
  }
  register({ id, version, endpoints }, module) {
    assertId(id, "module id");
    if (this.#modules.has(id)) throw new Error(`Integration already registered: ${id}`);
    if (!version || !Array.isArray(endpoints) || !endpoints.length || typeof module?.invoke !== "function") {
      throw new TypeError("A version, endpoint list, and module.invoke function are required");
    }
    const definitions = new Map();
    for (const raw of endpoints) {
      assertId(raw.name, "endpoint name");
      if (definitions.has(raw.name)) throw new Error(`Duplicate endpoint: ${raw.name}`);
      definitions.set(raw.name, validateEndpoint(raw));
    }
    this.#modules.set(id, { id, version, definitions, module });
    return this;
  }
  async loadTrusted({ manifest, loader }) {
    if (typeof loader !== "function") throw new TypeError("Trusted module loader is required");
    const module = await loader();
    return this.register(manifest, module);
  }
  unregister(id) { return this.#modules.delete(id); }
  list() {
    return [...this.#modules.values()].map(({ id, version, definitions }) => ({
      id, version, endpoints: [...definitions.values()].map(({ name, method, url }) => ({ name, method, url }))
    }));
  }
  async invoke({ moduleId, endpointName, input = {}, secrets = {} }) {
    const entry = this.#modules.get(moduleId);
    if (!entry) throw new Error(`Unknown API integration: ${moduleId}`);
    const endpoint = entry.definitions.get(endpointName);
    if (!endpoint) throw new Error(`Unknown API endpoint: ${moduleId}/${endpointName}`);
    return entry.module.invoke({
      input,
      endpoint: { name: endpoint.name, method: endpoint.method, url: endpoint.url },
      fetchJson: (options = {}) => this.#fetchJson(endpoint, options, secrets)
    });
  }
  async #fetchJson(endpoint, { query, body, headers = {} } = {}, secrets) {
    const url = new URL(endpoint.url);
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    if (!endpoint.allowedHosts.includes(url.hostname.toLowerCase()) || url.protocol !== "https:" || isPrivateHost(url.hostname)) {
      throw new Error("Blocked API destination");
    }
    const controller = new AbortController();
    const timeout = Math.min(Math.max(Number(endpoint.timeoutMs) || DEFAULT_TIMEOUT_MS, 100), 30_000);
    const timer = setTimeout(() => controller.abort(), timeout);
    try {
      const secret = endpoint.secretRef ? await this.secretResolver(endpoint.secretRef, secrets) : undefined;
      const response = await this.fetchImpl(url, {
        method: endpoint.method,
        redirect: "error",
        signal: controller.signal,
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
          ...(secret ? { authorization: `Bearer ${secret}` } : {}),
          ...headers
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) })
      });
      if (!response.ok) throw new Error(`External API returned HTTP ${response.status}`);
      const declared = Number(response.headers.get("content-length") || 0);
      const limit = Math.min(Number(endpoint.maxResponseBytes) || MAX_RESPONSE_BYTES, MAX_RESPONSE_BYTES);
      if (declared > limit) throw new Error("External API response exceeds size limit");
      const text = await response.text();
      if (Buffer.byteLength(text) > limit) throw new Error("External API response exceeds size limit");
      return JSON.parse(text);
    } finally {
      clearTimeout(timer);
    }
  }
}
