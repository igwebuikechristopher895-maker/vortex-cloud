import { setTimeout as sleep } from "node:timers/promises";

const bounded = (value, min, max, fallback) => Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Number(value))) : fallback;

export class VortexWorkerAgent {
  constructor({ cloudUrl, token, runtime, pollMs = 5000, heartbeatMs = 20000, fetchImpl = fetch, logger = console }) {
    if (!cloudUrl || !token || !runtime) throw new TypeError("cloudUrl, token, and runtime are required");
    const url = new URL(cloudUrl);
    if (url.protocol !== "https:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") throw new Error("Vortex Cloud URL must use HTTPS");
    this.baseUrl = url.toString().replace(/\/$/, "");
    this.token = token;
    this.runtime = runtime;
    this.pollMs = bounded(pollMs, 1000, 60000, 5000);
    this.heartbeatMs = bounded(heartbeatMs, 5000, 120000, 20000);
    this.fetch = fetchImpl;
    this.logger = logger;
    this.stopping = false;
    this.lastHeartbeat = 0;
  }

  stop() { this.stopping = true; }

  async #request(path, body) {
    const response = await this.fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(15000),
      redirect: "error"
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(data.error || `cloud_http_${response.status}`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  async heartbeat() {
    const data = await this.#request("/api/worker/heartbeat", {
      capabilities: ["containerd", "persistent-workloads", "sha256-image-pinning"],
      labels: { agent: "vortex-worker", protocol: "1" }
    });
    this.lastHeartbeat = Date.now();
    return data;
  }

  async processOne() {
    const { command } = await this.#request("/api/worker/commands/next");
    if (!command) return false;
    try {
      const result = await this.runtime.execute(command);
      await this.#request(`/api/worker/commands/${encodeURIComponent(command.id)}/result`, { success: true, result });
    } catch (error) {
      const errorCode = String(error?.message || "worker_execution_failed").replace(/[^a-zA-Z0-9_.:-]/g, "_").slice(0, 80);
      await this.#request(`/api/worker/commands/${encodeURIComponent(command.id)}/result`, {
        success: false, errorCode, result: { state: "failed" }
      });
      this.logger.error?.("Workload command failed", { commandId: command.id, errorCode });
    }
    return true;
  }

  async run() {
    this.logger.info?.("Vortex Worker Agent starting");
    let backoffMs = 1000;
    while (!this.stopping) {
      try {
        if (Date.now() - this.lastHeartbeat >= this.heartbeatMs) await this.heartbeat();
        const hadCommand = await this.processOne();
        backoffMs = 1000;
        if (!hadCommand) await sleep(this.pollMs);
      } catch (error) {
        this.logger.error?.("Vortex Cloud connection/runtime error", { message: error.message, status: error.status });
        if (error.status === 401 || error.status === 403) throw new Error("worker_authentication_rejected; disable agent and rotate host credentials");
        await sleep(backoffMs);
        backoffMs = Math.min(30000, backoffMs * 2);
      }
    }
    this.logger.info?.("Vortex Worker Agent stopped");
  }
}
