import test from "node:test";
import assert from "node:assert/strict";
import { CloudflareDnsProvider, DnsProviderRegistry } from "../src/dns/provider.js";

test("DNS registry rejects missing providers", () => {
  const registry = new DnsProviderRegistry();
  assert.throws(() => registry.get("missing"), /dns_provider_not_configured/);
  assert.equal(registry.register("mock", { ensureRecord: async () => ({ ok: true }) }), registry);
});

test("Cloudflare provider creates a TXT record in the closest managed parent zone", async () => {
  const calls = [];
  const fetchImpl = async (url, options = {}) => {
    calls.push({ url: String(url), options });
    if (String(url).includes("/zones?name=app.example.com")) return { ok: true, json: async () => ({ success: true, result: [] }) };
    if (String(url).includes("/zones?name=example.com")) return { ok: true, json: async () => ({ success: true, result: [{ id: "zone-1" }] }) };
    if (String(url).includes("/dns_records?")) return { ok: true, json: async () => ({ success: true, result: [] }) };
    if (String(url).endsWith("/dns_records")) return { ok: true, json: async () => ({ success: true, result: { id: "record-1" } }) };
    throw new Error("unexpected_test_request");
  };
  const provider = new CloudflareDnsProvider({ apiToken: "test-token", fetchImpl });
  const result = await provider.ensureRecord({ domain: "app.example.com", type: "TXT", name: "_vortex-challenge.app.example.com", content: "vortex=abc" });
  assert.equal(result.action, "created");
  assert.equal(result.id, "record-1");
  assert.ok(calls.some((call) => call.url.includes("name=example.com")));
});
