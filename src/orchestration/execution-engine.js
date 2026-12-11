import { assertDeploymentRequest, assertModeSupport } from "./contracts.js";
import { decryptSecretBundle } from "./secrets.js";

export class ExecutionEngine {
  constructor({ providers, plugins, github, repositoryStore, deploymentStore, audit }) {
    this.plugins = plugins;
    this.providers = providers || plugins?.providers;
    if (!this.providers) throw new TypeError("A compute provider registry is required");
    this.github = github;
    this.repositoryStore = repositoryStore;
    this.deploymentStore = deploymentStore;
    this.audit = audit;
  }

  async invokeIntegration(request) {
    if (!this.plugins?.integrations) throw new Error("External API integrations are not configured");
    return this.plugins.integrations.invoke(request);
  }

  async deploy(request) {
    assertDeploymentRequest(request);
    const provider = this.providers.get(request.providerId);
    assertModeSupport(provider, request.mode);
    const source = await this.github.getRepositoryState({
      owner: request.github.owner, repo: request.github.repo, ref: request.github.ref
    });
    const secrets = request.encryptedSecrets ? decryptSecretBundle(request.encryptedSecrets) : {};
    const deployment = await this.deploymentStore.create({
      projectId: request.projectId,
      mode: request.mode,
      providerId: provider.id(),
      repository: source.repository.fullName,
      commitSha: source.commit.sha,
      status: "queued"
    });

    try {
      await this.deploymentStore.update(deployment.id, { status: "provisioning" });
      if (request.github.workflowId) {
        // Never send runtime secret values as workflow inputs.
        await this.github.triggerDeployment({
          owner: request.github.owner,
          repo: request.github.repo,
          workflowId: request.github.workflowId,
          ref: request.github.ref,
          inputs: { deployment_mode: request.mode, project_id: request.projectId }
        });
      }
      const result = await provider.provision({
        deployment: { ...deployment, mode: request.mode },
        source: { ...source, ref: request.github.ref, workflowId: request.github.workflowId },
        secrets,
        config: request.config || {}
      });
      if (request.mode === "serverless") {
        for (const domain of request.domains) {
          await provider.bindDomain({ providerResourceId: result.providerResourceId, domain });
          await provider.provisionTls({ providerResourceId: result.providerResourceId, domain });
        }
      }
      const completed = await this.deploymentStore.update(deployment.id, {
        status: result.status === "queued" ? "queued" : "running",
        providerResourceId: result.providerResourceId,
        providerMetadata: result.containerId ? { containerId: result.containerId } : undefined,
        url: result.url || null
      });
      await this.audit?.({ type: "deployment.succeeded", deploymentId: deployment.id, projectId: request.projectId });
      return completed;
    } catch (error) {
      await this.deploymentStore.update(deployment.id, { status: "failed", errorCode: "PROVISION_FAILED" });
      await this.audit?.({ type: "deployment.failed", deploymentId: deployment.id, projectId: request.projectId });
      throw error;
    }
  }

  async lifecycle({ providerId, resourceId, action, metadata = {} }) {
    const provider = this.providers.get(providerId);
    if (!["stop", "restart", "destroy"].includes(action)) throw new Error("Unsupported lifecycle action");
    return provider[action]({ providerResourceId: resourceId, ...metadata });
  }
}
