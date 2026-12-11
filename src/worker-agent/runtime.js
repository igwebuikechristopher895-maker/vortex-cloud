import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { buildOciResourceProfile } from "./oci-profile.js";

const text = (value) => typeof value === "string" ? value : "";

export class ContainerdCliRuntime {
  constructor({ address = "/run/containerd/containerd.sock", namespace = "vortex", ctr = "ctr", timeoutMs = 120000, allowedRegistries = [] } = {}) {
    this.address = address;
    this.namespace = namespace;
    this.ctr = ctr;
    this.timeoutMs = timeoutMs;
    this.allowedRegistries = new Set(allowedRegistries.map((item) => item.toLowerCase()));
    if (!this.allowedRegistries.size) throw new Error("VORTEX_ALLOWED_IMAGE_REGISTRIES must contain at least one registry");
    if (!/^[/a-zA-Z0-9_.-]+$/.test(address) || !/^[a-zA-Z0-9_.-]+$/.test(namespace)) throw new Error("Invalid containerd address or namespace");
  }

  #run(args, { timeoutMs = this.timeoutMs } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(this.ctr, ["--address", this.address, "--namespace", this.namespace, ...args], {
        stdio: ["ignore", "pipe", "pipe"], shell: false, env: { PATH: process.env.PATH || "/usr/bin:/bin", HOME: process.env.HOME || "/root" }
      });
      let stdout = "", stderr = "", settled = false;
      const finish = (error, result) => { if (settled) return; settled = true; clearTimeout(timer); error ? reject(error) : resolve(result); };
      const timer = setTimeout(() => { child.kill("SIGKILL"); finish(new Error("containerd_command_timeout")); }, timeoutMs);
      child.stdout.on("data", (chunk) => { stdout = (stdout + chunk).slice(-16384); });
      child.stderr.on("data", (chunk) => { stderr = (stderr + chunk).slice(-16384); });
      child.once("error", () => finish(new Error("containerd_cli_unavailable")));
      child.once("close", (code) => code === 0 ? finish(null, { stdout: stdout.trim(), stderr: stderr.trim() }) : finish(new Error(`containerd_command_failed_${code}: ${stderr.trim().slice(0, 500)}`)));
    });
  }

  #containerId(workloadId) {
    const value = text(workloadId);
    if (!value || value.length > 200) throw new Error("invalid_workload_id");
    return `vtx-${createHash("sha256").update(value).digest("hex").slice(0, 32)}`;
  }

  #validateImage(image) {
    if (typeof image !== "string" || image.length > 512 || !image.includes("@sha256:") || !/@sha256:[a-f0-9]{64}$/i.test(image)) {
      throw new Error("image_must_use_immutable_sha256_digest");
    }
    const first = image.split("/")[0].toLowerCase();
    const registry = first.includes(".") || first.includes(":") || first === "localhost" ? first : "docker.io";
    if (!this.allowedRegistries.has(registry)) throw new Error("image_registry_not_allowed");
    return image;
  }

  async execute(command) {
    if (!command || !["provision", "start", "stop", "restart", "destroy"].includes(command.action)) throw new Error("unsupported_worker_command");
    const workloadId = command.workload_id;
    const id = this.#containerId(workloadId);
    if (command.action === "provision") {
      const payload = command.payload || {};
      const config = payload.config && typeof payload.config === "object" && !Array.isArray(payload.config) ? payload.config : {};
      const image = this.#validateImage(payload.image);
      const profile = buildOciResourceProfile(config.resources || {});
      if (config.env || config.mounts || config.privileged) throw new Error("unsafe_container_options_not_supported");
      const cmd = config.command === undefined ? [] : config.command;
      const args = config.args === undefined ? [] : config.args;
      if ((!Array.isArray(cmd) && typeof cmd !== "string") || !Array.isArray(args)) throw new Error("invalid_command");
      const argv = typeof cmd === "string" ? [cmd, ...args] : [...cmd, ...args];
      if (argv.length > 64 || argv.some((part) => typeof part !== "string" || part.length > 2048 || part.includes("\0"))) throw new Error("invalid_container_arguments");
      await this.#run(["images", "pull", image]);
      const labels = [
        "vortex.managed=true",
        `vortex.workload=${id}`
      ];
      const createArgs = ["containers", "create", "--runtime", "io.containerd.runc.v2", "--cpu-period", String(profile.cpu.period), "--cpu-quota", String(profile.cpu.quota), "--cpu-shares", String(profile.cpu.shares), "--memory-limit", String(profile.memory.limit), "--pids-limit", String(profile.pids.limit)];
      for (const label of labels) createArgs.push("--label", label);
      createArgs.push(image, id, ...argv);
      await this.#run(createArgs);
      await this.#run(["tasks", "start", id]);
      return { state: "running", containerId: id, image, ociProfile: profile };
    }
    if (command.action === "start") {
      await this.#run(["tasks", "start", id]);
      return { state: "running", containerId: id };
    }
    if (command.action === "stop") {
      await this.#run(["tasks", "kill", "--signal", "SIGTERM", id]).catch(() => {});
      await this.#run(["tasks", "delete", "--force", id]).catch(() => {});
      return { state: "stopped", containerId: id };
    }
    if (command.action === "restart") {
      await this.#run(["tasks", "kill", "--signal", "SIGTERM", id]).catch(() => {});
      await this.#run(["tasks", "delete", id]).catch(() => {});
      await this.#run(["tasks", "start", id]);
      return { state: "running", containerId: id };
    }
    await this.#run(["tasks", "kill", "--signal", "SIGKILL", id]).catch(() => {});
    await this.#run(["tasks", "delete", id]).catch(() => {});
    await this.#run(["containers", "delete", id]);
    return { state: "deleted", containerId: id };
  }
}
