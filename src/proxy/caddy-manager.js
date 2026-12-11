import { isIP } from "node:net";

const domainPattern = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const privateIpv4 = (ip) => {
  const p = ip.split(".").map(Number);
  return p.length === 4 && (p[0] === 10 || p[0] === 127 || (p[0] === 192 && p[1] === 168) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31));
};

export function normalizeDomain(value) {
  const domain = String(value || "").trim().toLowerCase().replace(/\.$/, "");
  if (!domainPattern.test(domain) || domain.includes("..")) throw new Error("invalid_domain");
  return domain;
}

export function validateProxyUpstream(value, allowedSuffix = ".vortex.internal") {
  const url = new URL(value);
  if (url.protocol !== "http:" || url.username || url.password || url.search || url.hash) throw new Error("invalid_proxy_upstream");
  const host = url.hostname.toLowerCase();
  const allowed = host.endsWith(allowedSuffix) || (isIP(host) === 4 && privateIpv4(host));
  if (!allowed || host === "169.254.169.254" || host === "0.0.0.0") throw new Error("proxy_upstream_not_allowed");
  if (!Number.isInteger(Number(url.port || 80)) || Number(url.port || 80) < 1 || Number(url.port || 80) > 65535) throw new Error("invalid_proxy_port");
  return url.origin;
}

export class CaddyProxyManager {
  constructor({ adminUrl = "http://127.0.0.1:2019", email, fetchImpl = fetch }) {
    this.adminUrl = adminUrl.replace(/\/$/, "");
    this.email = email;
    this.fetch = fetchImpl;
  }

  async apply(routes) {
    const domains = routes.map((route) => ({
      domain: normalizeDomain(route.domain),
      upstream: validateProxyUpstream(route.upstream)
    }));
    const unique = new Set(domains.map((r) => r.domain));
    if (unique.size !== domains.length) throw new Error("duplicate_proxy_domain");
    const caddyRoutes = domains.map(({ domain, upstream }) => ({
      match: [{ host: [domain] }],
      handle: [{ handler: "reverse_proxy", upstreams: [{ dial: upstream.replace(/^http:\/\//, "") }] }],
      terminal: true
    }));
    const config = {
      admin: { listen: "127.0.0.1:2019" },
      apps: {
        http: { servers: { vortex: { listen: [":80", ":443"], routes: caddyRoutes } } },
        tls: { automation: { policies: [{ subjects: domains.map((r) => r.domain), issuers: [{ module: "acme", ...(this.email ? { email: this.email } : {}) }] }] } }
      }
    };
    const response = await this.fetch(`${this.adminUrl}/load`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(config),
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) throw new Error(`caddy_config_reload_failed_${response.status}`);
    return { domains: domains.map((r) => r.domain), tls: "automatic-acme" };
  }
}
