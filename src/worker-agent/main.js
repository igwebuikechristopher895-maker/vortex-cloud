import { VortexWorkerAgent } from "./agent.js";
import { ContainerdCliRuntime } from "./runtime.js";

const required = (name) => {
  const value = process.env[name];
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
};
const registries = required("VORTEX_ALLOWED_IMAGE_REGISTRIES").split(",").map((item) => item.trim()).filter(Boolean);
const runtime = new ContainerdCliRuntime({
  address: process.env.CONTAINERD_ADDRESS || "/run/containerd/containerd.sock",
  namespace: process.env.CONTAINERD_NAMESPACE || "vortex",
  ctr: process.env.CTR_BIN || "ctr",
  allowedRegistries: registries
});
const agent = new VortexWorkerAgent({
  cloudUrl: required("VORTEX_CLOUD_URL"),
  token: required("VORTEX_WORKER_TOKEN"),
  runtime,
  pollMs: process.env.VORTEX_POLL_MS,
  heartbeatMs: process.env.VORTEX_HEARTBEAT_MS
});

let stopping = false;
const shutdown = () => {
  if (stopping) return;
  stopping = true;
  agent.stop();
};
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
agent.run().catch((error) => {
  console.error("Vortex Worker Agent fatal:", error.message);
  process.exitCode = 1;
});
