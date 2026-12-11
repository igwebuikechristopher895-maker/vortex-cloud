import test from "node:test";
import assert from "node:assert/strict";
import { buildOciResourceProfile } from "../src/worker-agent/oci-profile.js";
import { normalizeDomain, validateProxyUpstream } from "../src/proxy/caddy-manager.js";

test("OCI resource profile produces bounded CPU and memory cgroup values", () => {
  const profile = buildOciResourceProfile({ cpuMillicores: 1500, memoryMiB: 1024 });
  assert.equal(profile.cpu.quota, 150000);
  assert.equal(profile.cpu.period, 100000);
  assert.equal(profile.memory.limit, 1024 * 1024 * 1024);
  assert.throws(() => buildOciResourceProfile({ cpuMillicores: 0 }), /invalid_cpu_millicores/);
  assert.throws(() => buildOciResourceProfile({ memoryMiB: 32 }), /invalid_memory_mib/);
});

test("custom domain normalization rejects invalid hostnames", () => {
  assert.equal(normalizeDomain("App.Example.com."), "app.example.com");
  assert.throws(() => normalizeDomain("https://example.com"), /invalid_domain/);
  assert.throws(() => normalizeDomain("example.com/path"), /invalid_domain/);
});

test("reverse proxy upstreams must resolve through the internal Vortex service DNS suffix", () => {
  assert.equal(validateProxyUpstream("http://api.vortex.internal:8080"), "http://api.vortex.internal:8080");
  assert.throws(() => validateProxyUpstream("http://127.0.0.1:3000"), /proxy_upstream_not_allowed/);
  assert.throws(() => validateProxyUpstream("https://api.vortex.internal"), /invalid_proxy_upstream/);
  assert.throws(() => validateProxyUpstream("http://169.254.169.254"), /proxy_upstream_not_allowed/);
});
