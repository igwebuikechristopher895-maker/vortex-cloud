import test from "node:test";
import assert from "node:assert/strict";
import { VortexWorkerAgent } from "../src/worker-agent/agent.js";

test("worker agent sends heartbeat, claims a command, executes, and reports it", async () => {
  const requests = [];
  const replies = [
    { host: { id: "host-1" } },
    { command: { id: "cmd-1", workload_id: "work-1", action: "start", payload: {} } },
    { accepted: true }
  ];
  const agent = new VortexWorkerAgent({
    cloudUrl: "https://cloud.example.com",
    token: "vtxw_test",
    runtime: { execute: async () => ({ state: "running" }) },
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), options });
      const data = replies.shift();
      return { ok: true, json: async () => data };
    },
    logger: { info() {}, error() {} }
  });
  await agent.heartbeat();
  assert.equal(await agent.processOne(), true);
  assert.equal(requests.length, 3);
  assert.match(requests[0].url, /heartbeat$/);
  assert.match(requests[1].url, /commands\/next$/);
  assert.match(requests[2].url, /cmd-1\/result$/);
  assert.equal(requests[0].options.headers.authorization, "Bearer vtxw_test");
});

test("worker agent rejects insecure non-local control-plane URLs", () => {
  assert.throws(() => new VortexWorkerAgent({
    cloudUrl: "http://cloud.example.com", token: "token", runtime: { execute: async () => ({}) }
  }), /HTTPS/);
});

test("worker agent reports a failed runtime command without exposing raw error details", async () => {
  const requests = [];
  const replies = [
    { command: { id: "cmd-2", workload_id: "work-2", action: "provision", payload: {} } },
    { accepted: true }
  ];
  const agent = new VortexWorkerAgent({
    cloudUrl: "https://cloud.example.com", token: "token",
    runtime: { execute: async () => { throw new Error("containerd command failed with private details"); } },
    fetchImpl: async (url, options) => {
      requests.push({ url: String(url), body: JSON.parse(options.body || "{}") });
      return { ok: true, json: async () => replies.shift() };
    },
    logger: { error() {} }
  });
  await agent.processOne();
  assert.equal(requests[1].body.success, false);
  assert.match(requests[1].body.errorCode, /^containerd_command_failed/);
  assert.equal(JSON.stringify(requests[1].body).includes("private details"), false);
});
