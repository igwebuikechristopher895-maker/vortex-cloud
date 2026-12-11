const API = "https://api.github.com";

export class GitHubClient {
  constructor({ token = process.env.GITHUB_TOKEN, appName = "Vortex-Cloud" } = {}) {
    if (!token) throw new Error("GITHUB_TOKEN is not configured");
    this.token = token;
    this.appName = appName;
  }

  async request(path, { method = "GET", body, headers = {} } = {}) {
    const response = await fetch(`${API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": this.appName,
        ...(body ? { "Content-Type": "application/json" } : {}),
        ...headers
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const text = await response.text();
    const data = text ? JSON.parse(text) : null;
    if (!response.ok) {
      const error = new Error(data?.message || `GitHub API returned ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return data;
  }

  async getRepositoryState({ owner, repo, ref }) {
    const [repository, commit] = await Promise.all([
      this.request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`),
      this.request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/commits/${encodeURIComponent(ref)}`)
    ]);
    return {
      repository: { id: repository.id, fullName: repository.full_name, private: repository.private, defaultBranch: repository.default_branch },
      commit: { sha: commit.sha, message: commit.commit?.message, url: commit.html_url }
    };
  }

  async ensureWebhook({ owner, repo, webhookUrl, secret, events = ["push", "workflow_run"] }) {
    const hooks = await this.request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/hooks?per_page=100`);
    const existing = hooks.find((hook) => hook.config?.url === webhookUrl);
    const payload = {
      name: "web",
      active: true,
      events,
      config: { url: webhookUrl, content_type: "json", secret, insecure_ssl: "0" }
    };
    if (existing) {
      return this.request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/hooks/${existing.id}`, { method: "PATCH", body: payload });
    }
    return this.request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/hooks`, { method: "POST", body: payload });
  }

  async triggerDeployment({ owner, repo, workflowId, ref, inputs = {} }) {
    await this.request(`/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/actions/workflows/${encodeURIComponent(workflowId)}/dispatches`, {
      method: "POST",
      body: { ref, inputs }
    });
    return { accepted: true, workflowId, ref };
  }
}

export function verifyGitHubWebhook(rawBody, signatureHeader, secret) {
  if (!Buffer.isBuffer(rawBody) || !signatureHeader || !secret) return false;
  const { createHmac, timingSafeEqual } = awaitlessCrypto();
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(rawBody).digest("hex")}`);
  const supplied = Buffer.from(signatureHeader);
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

function awaitlessCrypto() {
  // Static import-free helper keeps this module synchronous for webhook middleware.
  return cryptoModule;
}
import * as cryptoModule from "node:crypto";
