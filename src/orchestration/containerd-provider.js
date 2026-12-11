import { PROVIDER_CAPABILITIES } from "./contracts.js";

/**
 * containerd adapter. Inject a containerd client implementing the documented
 * methods below; the core does not bind to a vendor-specific Node SDK.
 *
 * client: pullImage, createContainer, createTask, startTask, getTaskStatus,
 * stopTask, deleteTask, deleteContainer. The client must use a protected
 * containerd socket and enforce namespace/resource isolation.
 */
export class ContainerdProvider {
  constructor({ client, namespace = "vortex-cloud", imageResolver, resourceDefaults = {} } = {}) {
    if (!client) throw new TypeError("A containerd client adapter is required");
    this.client = client;
    this.namespace = namespace;
    this.imageResolver = imageResolver || ((source, config) => config.image);
    this.resourceDefaults = resourceDefaults;
  }
  id() { return "containerd"; }
  capabilities() { return [PROVIDER_CAPABILITIES.LONG_RUNNING, PROVIDER_CAPABILITIES.CONTAINERS]; }
  async provision({ deployment, source, secrets, config = {}, signal }) {
    if (deployment.mode !== "persistent") throw new Error("containerd provider supports persistent workloads only");
    const image = await this.imageResolver(source, config);
    if (typeof image !== "string" || !image.includes(":") && !image.includes("@sha256:")) {
      throw new Error("A pinned container image reference is required");
    }
    const name = `vortex-${String(deployment.id).replace(/[^a-z0-9-]/gi, "").slice(0, 48)}`;
    const resources = { ...this.resourceDefaults, ...(config.resources || {}) };
    await this.client.pullImage({ namespace: this.namespace, image, signal });
    const container = await this.client.createContainer({
      namespace: this.namespace, name, image,
      command: config.command, args: config.args, env: secrets,
      resources, labels: { "vortex.project": String(deployment.projectId), "vortex.deployment": String(deployment.id) }
    });
    try {
      const task = await this.client.createTask({ namespace: this.namespace, containerId: container.id });
      await this.client.startTask({ namespace: this.namespace, taskId: task.id });
      return { providerResourceId: task.id, containerId: container.id, status: "running" };
    } catch (error) {
      await this.client.deleteContainer({ namespace: this.namespace, containerId: container.id }).catch(() => {});
      throw error;
    }
  }
  async getStatus({ providerResourceId }) {
    return this.client.getTaskStatus({ namespace: this.namespace, taskId: providerResourceId });
  }
  async stop({ providerResourceId }) {
    return this.client.stopTask({ namespace: this.namespace, taskId: providerResourceId });
  }
  async restart({ providerResourceId }) {
    await this.client.stopTask({ namespace: this.namespace, taskId: providerResourceId });
    return this.client.startTask({ namespace: this.namespace, taskId: providerResourceId });
  }
  async destroy({ providerResourceId, containerId }) {
    await this.client.stopTask({ namespace: this.namespace, taskId: providerResourceId }).catch(() => {});
    await this.client.deleteTask({ namespace: this.namespace, taskId: providerResourceId });
    if (containerId) await this.client.deleteContainer({ namespace: this.namespace, containerId });
    return { status: "destroyed" };
  }
}
