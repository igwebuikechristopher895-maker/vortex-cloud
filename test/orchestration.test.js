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
