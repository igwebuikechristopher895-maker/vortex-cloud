import { PROVIDER_CAPABILITIES } from "./contracts.js";

/** Routes persistent workloads to an enrolled physical host through the durable command queue. */
export class InfrastructureWorkerProvider {
  constructor({ connector, hostId }) {
    if (!connector || !hostId) throw new TypeError("Worker connector and hostId are required");
    this.connector = connector;
    this.hostId = hostId;
  }
  id() { return `worker:${this.hostId}`; }
  capabilities() { return [PROVIDER_CAPABILITIES.LONG_RUNNING, PROVIDER_CAPABILITIES.CONTAINERS]; }
  async provision({ deployment, config = {} }) {
    const image = config.image;
    if (typeof image !== "string" || (!image.includes(":") && !image.includes("@sha256:"))) {
      throw new Error("Worker workloads require a pinned container image");
    }
    const result = await this.connector.enqueueWorkloadAction({
      hostId: this.hostId,
      projectId: deployment.projectId,
      name: config.name || `deployment-${deployment.id}`,
      image,
      action: "provision",
      config: { command: config.command, args: config.args, resources: config.resources },
      createdBy: deployment.createdBy
    });
    return { providerResourceId: result.workload.id, status: "queued", workloadId: result.workload.id, commandId: result.command.id };
  }
  async getStatus({ providerResourceId }) {
    const workloads = await this.connector.listWorkloads(this.hostId);
    const workload = workloads.find((item) => item.id === providerResourceId);
    if (!workload) throw new Error("Worker workload not found");
    return { status: workload.observed_state, desiredState: workload.desired_state, metadata: workload.runtime_metadata };
  }
  async #queue(action, providerResourceId) {
    const result = await this.connector.enqueueWorkloadAction({
      hostId: this.hostId, action, config: { workloadId: providerResourceId }
    });
    return { status: "queued", commandId: result.command.id, workloadId: providerResourceId };
  }
  stop({ providerResourceId }) { return this.#queue("stop", providerResourceId); }
  restart({ providerResourceId }) { return this.#queue("restart", providerResourceId); }
  destroy({ providerResourceId }) { return this.#queue("destroy", providerResourceId); }
}
