import test from "node:test";
import assert from "node:assert/strict";
import { encryptSecretBundle, decryptSecretBundle, encodeDeploymentConfig } from "../src/orchestration/secrets.js";
import { verifyWebhook, parsePushEvent } from "../src/orchestration/webhook.js";
import { ProviderRegistry } from "../src/orchestration/provider-registry.js";
import { DualModeScheduler } from "../src/orchestration/scheduler.js";

const key = Buffer.alloc(32, 7);
test("secret envelope encrypts and authenticates values", () => {
  const encrypted = encryptSecretBundle({ API_KEY: "do-not-log" }, key);
  assert.equal(decryptSecretBundle(encrypted, key).API_KEY, "do-not-log");
  assert.throws(() => decryptSecretBundle(encrypted, Buffer.alloc(32, 8)));
});
test("config encoding is transport encoding only", () => {
  assert.equal(Buffer.from(encodeDeploymentConfig({ mode: "serverless" }), "base64").toString(), '{"mode":"serverless"}');
});
test("GitHub webhook signature is verified", async () => {
  const { createHmac } = await import("node:crypto");
  const body = Buffer.from('{"ref":"refs/heads/main"}');
  const secret = "test-secret";
  const signature = "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
  assert.equal(verifyWebhook(body, signature, secret), true);
  assert.equal(verifyWebhook(body, signature, "wrong"), false);
});
test("push webhook ignores deleted or malformed events", () => {
  assert.equal(parsePushEvent({ deleted: true }), null);
  assert.deepEqual(parsePushEvent({ repository: { full_name: "acme/site" }, after: "abc", ref: "refs/heads/main" }), {
    repository: "acme/site", ref: "refs/heads/main", commitSha: "abc"
  });
});
test("dual mode scheduler selects serverless and persistent providers", () => {
  const registry = new ProviderRegistry();
  const make = (id, caps) => ({
    id: () => id, capabilities: () => caps,
    provision: async () => ({}), getStatus: async () => ({}),
    stop: async () => ({}), restart: async () => ({}), destroy: async () => ({})
  });
  registry.register(make("functions", ["serverless", "domains", "tls"]));
  registry.register(make("containers", ["long-running", "containers"]));
  const scheduler = new DualModeScheduler(registry);
  assert.equal(scheduler.plan({ mode: "serverless", projectId: "p1", domains: ["example.com"] }).providerId, "functions");
  assert.equal(scheduler.plan({ mode: "persistent", projectId: "p2" }).providerId, "containers");
  assert.throws(() => scheduler.plan({ mode: "serverless", projectId: "p3" }));
});

import { IntegrationRegistry } from "../src/orchestration/integration-registry.js";
import { PluginRegistry } from "../src/orchestration/plugin-registry.js";
import { ContainerdProvider } from "../src/orchestration/containerd-provider.js";

test("integration registry invokes declared HTTPS endpoints through bounded fetch helper", async () => {
  let requested;
  const integrations = new IntegrationRegistry({
    fetchImpl: async (url, options) => {
      requested = { url: String(url), options };
      return { ok: true, headers: { get: () => "15" }, text: async () => '{"items":[1,2]}' };
    }
  });
  integrations.register({
    id: "sample-api", version: "1.0.0",
    endpoints: [{ name: "items", method: "GET", url: "https://api.example.com/items", allowedHosts: ["api.example.com"] }]
  }, { invoke: ({ fetchJson }) => fetchJson({ query: { page: 2 } }) });
  assert.deepEqual(await integrations.invoke({ moduleId: "sample-api", endpointName: "items" }), { items: [1, 2] });
  assert.match(requested.url, /page=2/);
  assert.equal(requested.options.redirect, "error");
  assert.throws(() => integrations.register({
    id: "unsafe-api", version: "1", endpoints: [{ name: "local", url: "http://127.0.0.1" }]
  }, { invoke: async () => null }), /public HTTPS/);
});

test("unified plugin registry registers containerd compute provider and API integrations", () => {
  const client = {};
  const plugins = new PluginRegistry();
  plugins.registerCompute(new ContainerdProvider({ client }));
  plugins.registerIntegration({
    id: "catalog-api", version: "1.0.0",
    endpoints: [{ name: "catalog", url: "https://catalog.example.com/api" }]
  }, { invoke: async () => ({ ok: true }) });
  assert.equal(plugins.providers.get("containerd").id(), "containerd");
  assert.deepEqual(plugins.list().integrations.map((item) => item.id), ["catalog-api"]);
});

test("containerd provider provisions a persistent task using injected adapter", async () => {
  const calls = [];
  const client = Object.fromEntries(["pullImage", "createContainer", "createTask", "startTask"].map((name) => [
    name, async (args) => { calls.push(name); return name === "createContainer" ? { id: "ctr-1" } : name === "createTask" ? { id: "task-1" } : {}; }
  ]));
  const provider = new ContainerdProvider({ client });
  const result = await provider.provision({
    deployment: { id: "dep-1", projectId: "proj-1", mode: "persistent" },
    source: {}, secrets: { TOKEN: "runtime-only" }, config: { image: "registry.example.com/bot:v1" }
  });
  assert.equal(result.providerResourceId, "task-1");
  assert.deepEqual(calls, ["pullImage", "createContainer", "createTask", "startTask"]);
});

import { createWorkerToken, verifyWorkerToken } from "../src/orchestration/worker-connector.js";
import { createHash } from "node:crypto";

test("physical worker credentials are random, prefixed, and hash-verifiable", () => {
  const token = createWorkerToken();
  const hash = createHash("sha256").update(token).digest("hex");
  assert.match(token, /^vtxw_[A-Za-z0-9_-]+$/);
  assert.equal(verifyWorkerToken(token, hash), true);
  assert.equal(verifyWorkerToken(token + "x", hash), false);
  assert.equal(verifyWorkerToken("invalid", hash), false);
});
