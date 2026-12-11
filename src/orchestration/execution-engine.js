import { assertDeploymentRequest, assertModeSupport } from "./contracts.js";
import { decryptSecretBundle } from "./secrets.js";

export class ExecutionEngine {
  constructor({ providers, github, repositoryStore, deploymentStore, audit }) {
    this.providers = providers;
    this.github = github;
    this.repositoryStore = repositoryStore;
    this.deploymentStore = deploymentStore;
    this.audit = audit;
  }

  async deploy(request) {
    assertDeploymentRequest(request);
    const provider = this.providers.get(request.providerId);
    assertModeSupport(provider, request.mode);

    // GitHub is the source of truth: resolve the exact commit before deployment.
    const source = await this.github.getRepositoryState({
      owner: request.github.owner, repo: request.github.repo, ref: request.github.ref
    });
    const secrets = request.encryptedSecrets
      ? decryptSecretBundle(request.encryptedSecrets)
      : {};

    if (request.github.workflowId) {\n      await this.github.triggerDeployment({\n        owner: request.github.owner,\n        repo: request.github.repo,\n        workflowId: request.github.workflowId,\n        ref: request.github.ref,\n        inputs: { deployment_mode: request.mode, project_id: request.projectId }\n      });\n    }\n\n    const deployment = await this.deploymentStore.create({
      projectId: request.projectId,
      mode: request.mode,
      providerId: provider.id(),
      repository: source.repository.fullName,
      commitSha: source.commit.sha,
      status: "queued"
    });

    try {
      await this.deploymentStore.update(deployment.id, { status: "provisioning" });\n    if (request.github.workflowId) {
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
        status: "running",
        providerResourceId: result.providerResourceId,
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

  async lifecycle({ providerId, resourceId, action }) {
    const provider = this.providers.get(providerId);
    if (!["stop", "restart", "destroy"].includes(action)) throw new Error("Unsupported lifecycle action");
    return provider[action]({ providerResourceId: resourceId });
  }
}
