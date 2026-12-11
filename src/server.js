import express from "express";
import helmet from "helmet";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ExpressAuth, getSession } from "@auth/express";
import { authConfig } from "./auth.js";
import { pool } from "./db.js";
import { InfrastructureWorkerConnector } from "./orchestration/worker-connector.js";
import { storageQuotaMiddleware, completeProjectStorageReservation } from "./storage/quota.js";
import { storeProjectUpload } from "./storage/upload.js";
import { createDnsProviderFromEnv } from "./dns/provider.js";
import { CaddyProxyManager } from "./proxy/caddy-manager.js";
import { ProjectDomainService } from "./domains/domain-service.js";

const app = express();
const workers = new InfrastructureWorkerConnector({ pool });
const proxy = new CaddyProxyManager({ adminUrl: process.env.CADDY_ADMIN_URL || "http://127.0.0.1:2019", email: process.env.ACME_EMAIL });
const domains = new ProjectDomainService({ pool, proxy, dnsProvider: createDnsProviderFromEnv() });
const port = Number(process.env.PORT || 3000);
const root = path.dirname(fileURLToPath(import.meta.url));
const allowedProjectTypes = new Set([
  "website", "web_application", "api", "backend_service", "bot",
  "ai_application", "database", "education_platform", "other"
]);

app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "32kb" }));

// Auth.js OAuth and session endpoints.
app.use("/auth/*", ExpressAuth(authConfig));
app.use(express.static(path.join(root, "../public")));

async function requireUser(req, res, next) {
  try {
    const session = res.locals.session ?? await getSession(req, authConfig);
    if (!session?.user?.id) {
      return res.status(401).json({ error: "authentication_required", signInUrl: "/login.html" });
    }
    res.locals.session = session;
    return next();
  } catch (error) {
    console.error("Session verification failed:", error);
    return res.status(401).json({ error: "invalid_or_expired_session" });
  }
}


function requireOperator(req, res, next) {
  const configured = (process.env.VORTEX_OPERATOR_EMAILS || "").split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
  const email = String(res.locals.session?.user?.email || "").toLowerCase();
  if (!configured.length || !email || !configured.includes(email)) {
    return res.status(403).json({ error: "operator_access_required" });
  }
  return next();
}

async function requireWorker(req, res, next) {
  try {
    const authorization = req.get("authorization") || "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
    const host = await workers.authenticateHost(token);
    if (!host) return res.status(401).json({ error: "invalid_worker_credentials" });
    req.workerHost = host;
    return next();
  } catch (error) {
    console.error("Worker authentication failed:", error);
    return res.status(503).json({ error: "worker_authentication_unavailable" });
  }
}

// Operator-only host management. The registration token is returned once.
app.post("/api/operator/hosts", requireUser, requireOperator, async (req, res) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!name || name.length > 80) return res.status(400).json({ error: "invalid_host_name" });
  try {
    const result = await workers.registerHost({
      name,
      capabilities: Array.isArray(req.body?.capabilities) ? req.body.capabilities.slice(0, 30) : [],
      labels: req.body?.labels && typeof req.body.labels === "object" ? req.body.labels : {},
      createdBy: res.locals.session.user.id
    });
    res.set("Cache-Control", "no-store");
    return res.status(201).json({ ...result, warning: "Copy this worker token now. It cannot be retrieved again." });
  } catch (error) {
    console.error("Host registration failed:", error);
    return res.status(503).json({ error: "host_registration_failed" });
  }
});

app.get("/api/operator/hosts", requireUser, requireOperator, async (_req, res) => {
  try { return res.json({ hosts: await workers.listHosts() }); }
  catch (error) { console.error("Host listing failed:", error); return res.status(503).json({ error: "host_list_unavailable" }); }
});

app.patch("/api/operator/hosts/:hostId", requireUser, requireOperator, async (req, res) => {
  const status = req.body?.status;
  if (!["disabled", "pending"].includes(status)) return res.status(400).json({ error: "invalid_host_status" });
  try {
    const host = await workers.setHostStatus(req.params.hostId, status);
    return host ? res.json({ host }) : res.status(404).json({ error: "host_not_found" });
  } catch (error) { console.error("Host update failed:", error); return res.status(503).json({ error: "host_update_failed" }); }
});

app.get("/api/operator/hosts/:hostId/workloads", requireUser, requireOperator, async (req, res) => {
  try { return res.json({ workloads: await workers.listWorkloads(req.params.hostId) }); }
  catch (error) { console.error("Workload listing failed:", error); return res.status(503).json({ error: "workload_list_unavailable" }); }
});

app.post("/api/operator/hosts/:hostId/workloads", requireUser, requireOperator, async (req, res) => {
  const { action, workloadId, projectId, name, image, config } = req.body || {};
  if (!["provision", "start", "stop", "restart", "destroy"].includes(action)) return res.status(400).json({ error: "invalid_workload_action" });
  if (action === "provision" && (!name || typeof image !== "string" || !/@sha256:[a-f0-9]{64}$/i.test(image))) {
    return res.status(400).json({ error: "provision_requires_name_and_immutable_sha256_image" });
  }
  if (action !== "provision" && !workloadId) return res.status(400).json({ error: "workload_id_required" });
  try {
    const requested = config?.resources || {};
    if (action === "provision" && projectId) {
      const allocation = await pool.query(
        `SELECT q.cpu_millicores,q.memory_mib
         FROM projects p JOIN account_resource_quotas q ON q.user_id=p.owner_user_id
         WHERE p.id=$1`,
        [projectId]
      );
      if (allocation.rows.length) {
        const cpu = Number(requested.cpuMillicores ?? 1000);
        const memory = Number(requested.memoryMiB ?? 1024);
        if (cpu > Number(allocation.rows[0].cpu_millicores) || memory > Number(allocation.rows[0].memory_mib)) {
          return res.status(403).json({
            error: "account_compute_quota_exceeded",
            maxCpuMillicores: Number(allocation.rows[0].cpu_millicores),
            maxMemoryMiB: Number(allocation.rows[0].memory_mib)
          });
        }
      }
    }
    const result = await workers.enqueueWorkloadAction({
      hostId: req.params.hostId, projectId, name, image, action,
      config: { ...(config || {}), ...(workloadId ? { workloadId } : {}) },
      createdBy: res.locals.session.user.id
    });
    return res.status(202).json(result);
  } catch (error) {
    if (error.message === "Workload not found on selected host") return res.status(404).json({ error: "workload_not_found" });
    console.error("Workload action failed:", error);
    return res.status(503).json({ error: "workload_action_failed" });
  }
});

// Host agents use outbound HTTPS and a host-scoped bearer token; tokens are never exposed to browsers.
app.post("/api/worker/heartbeat", requireWorker, async (req, res) => {
  try {
    const host = await workers.heartbeat(req.workerHost.id, {
      capabilities: req.body?.capabilities,
      labels: req.body?.labels
    });
    return host ? res.json({ host, pollAfterSeconds: 5 }) : res.status(403).json({ error: "host_disabled" });
  } catch (error) { console.error("Worker heartbeat failed:", error); return res.status(503).json({ error: "heartbeat_failed" }); }
});

app.post("/api/worker/commands/next", requireWorker, async (req, res) => {
  try { return res.json({ command: await workers.claimCommand(req.workerHost.id) }); }
  catch (error) { console.error("Worker command claim failed:", error); return res.status(503).json({ error: "command_claim_failed" }); }
});

app.post("/api/worker/commands/:commandId/result", requireWorker, async (req, res) => {
  if (typeof req.body?.success !== "boolean") return res.status(400).json({ error: "success_boolean_required" });
  try {
    return res.json(await workers.reportCommand(req.workerHost.id, req.params.commandId, {
      success: req.body.success,
      result: req.body.result && typeof req.body.result === "object" ? req.body.result : {},
      errorCode: typeof req.body.errorCode === "string" ? req.body.errorCode.slice(0, 80) : undefined
    }));
  } catch (error) {
    if (error.message === "Command not found or lease not owned by this host") return res.status(404).json({ error: "command_not_found_or_not_leased" });
    console.error("Worker result report failed:", error);
    return res.status(503).json({ error: "command_result_failed" });
  }
});


async function requireProjectMember(req, res, next) {
  try {
    const { rows } = await pool.query(
      "SELECT role FROM project_members WHERE project_id=$1 AND user_id=$2",
      [req.params.projectId, res.locals.session.user.id]
    );
    if (!rows.length) return res.status(404).json({ error: "project_not_found" });
    req.projectRole = rows[0].role;
    return next();
  } catch (error) {
    console.error("Project membership check failed:", error);
    return res.status(503).json({ error: "project_access_check_failed" });
  }
}

// Stream uploads to persistent disk only after an atomic quota reservation succeeds.
app.put("/api/projects/:projectId/storage/objects", requireUser, requireProjectMember, async (req, res) => {
  try {
    const object = await storeProjectUpload({ pool, projectId: req.params.projectId, request: req });
    return res.status(201).json({ object });
  } catch (error) {
    if (error.status === 403) return res.status(403).json({ error: "storage_quota_exceeded", ...error.details });
    if (error.status === 413) return res.status(413).json({ error: error.message });
    if (error.message === "storage_quota_not_configured") return res.status(503).json({ error: error.message });
    if (error.message === "upload_length_mismatch") return res.status(400).json({ error: error.message });
    console.error("Project file upload failed:", error);
    return res.status(503).json({ error: "storage_upload_failed" });
  }
});
app.get("/api/projects/:projectId/storage/objects", requireUser, requireProjectMember, async (req, res) => {
  try {
    const { rows } = await pool.query(
      "SELECT id,bytes,content_type,original_name,created_at FROM project_storage_objects WHERE project_id=$1 ORDER BY created_at DESC LIMIT 500",
      [req.params.projectId]
    );
    return res.json({ objects: rows });
  } catch (error) {
    console.error("Storage object list failed:", error);
    return res.status(503).json({ error: "storage_object_list_unavailable" });
  }
});

// Storage quotas are reserved atomically before accepting bytes. Upload handlers
// must release the reservation if the subsequent object write fails.
app.post("/api/projects/:projectId/storage/reservations", requireUser, requireProjectMember,
  storageQuotaMiddleware(pool),
  (req, res) => res.status(201).json({ reservedBytes: req.storageReservationBytes, ...req.storageReservation })
);

app.post("/api/projects/:projectId/storage/reservations/:reservationId/:action", requireUser, requireProjectMember, async (req, res) => {
  if (!["commit", "release"].includes(req.params.action)) return res.status(400).json({ error: "invalid_reservation_action" });
  try {
    const result = await completeProjectStorageReservation(pool, {
      projectId: req.params.projectId, reservationId: req.params.reservationId,
      release: req.params.action === "release"
    });
    return res.json(result);
  } catch (error) {
    if (["storage_reservation_not_found","storage_reservation_already_finalized"].includes(error.message)) {
      return res.status(404).json({ error: error.message });
    }
    console.error("Storage reservation finalization failed:", error);
    return res.status(503).json({ error: "storage_reservation_finalization_failed" });
  }
});

app.put("/api/operator/projects/:projectId/storage-quota", requireUser, requireOperator, async (req, res) => {
  const quotaBytes = req.body?.quotaBytes;
  if (!Number.isSafeInteger(quotaBytes) || quotaBytes < 0) return res.status(400).json({ error: "invalid_quota_bytes" });
  try {
    const { rows } = await pool.query(
      `INSERT INTO project_storage_quotas(project_id,quota_bytes) VALUES($1,$2)
       ON CONFLICT(project_id) DO UPDATE SET quota_bytes=EXCLUDED.quota_bytes,updated_at=NOW()
       RETURNING project_id,quota_bytes`,
      [req.params.projectId, quotaBytes]
    );
    return res.json({ quota: rows[0] });
  } catch (error) {
    console.error("Storage quota update failed:", error);
    return res.status(503).json({ error: "storage_quota_update_failed" });
  }
});

app.get("/api/projects/:projectId/storage", requireUser, requireProjectMember, async (req, res) => {
  try {
    const { rows } = await pool.query(
      `SELECT COALESCE(u.used_bytes,0) AS used_bytes,q.quota_bytes
       FROM project_storage_quotas q LEFT JOIN project_storage_usage u USING(project_id)
       WHERE q.project_id=$1`,
      [req.params.projectId]
    );
    if (!rows.length) return res.status(404).json({ error: "storage_quota_not_configured" });
    return res.json({ usedBytes: Number(rows[0].used_bytes), quotaBytes: Number(rows[0].quota_bytes) });
  } catch (error) {
    console.error("Storage usage lookup failed:", error);
    return res.status(503).json({ error: "storage_usage_unavailable" });
  }
});

// Custom domains require a DNS TXT proof before Caddy receives a route.
// The custom domain's A/AAAA records must point at the Vortex ingress IP.
app.post("/api/projects/:projectId/domains", requireUser, requireProjectMember, async (req, res) => {
  try {
    const result = await domains.add({
      projectId: req.params.projectId, domain: req.body?.domain,
      upstream: req.body?.upstream, createdBy: res.locals.session.user.id
    });
    res.set("Cache-Control", "no-store");
    return res.status(201).json(result);
  } catch (error) {
    if (["invalid_domain","invalid_proxy_upstream","proxy_upstream_not_allowed","domain_already_claimed"].includes(error.message)) {
      return res.status(400).json({ error: error.message });
    }
    console.error("Domain registration failed:", error);
    return res.status(503).json({ error: "domain_registration_failed" });
  }
});

app.post("/api/projects/:projectId/domains/:domain/verify", requireUser, requireProjectMember, async (req, res) => {
  try {
    const result = await domains.verify({ projectId: req.params.projectId, domain: req.params.domain });
    return res.json(result);
  } catch (error) {
    if (["invalid_domain","pending_domain_not_found","domain_verification_record_not_found","domain_verification_failed"].includes(error.message)) {
      return res.status(400).json({ error: error.message });
    }
    console.error("Domain verification or proxy reload failed:", error);
    return res.status(503).json({ error: "domain_activation_failed", message: "Check DNS and reverse proxy availability, then retry verification." });
  }
});

app.get("/api/projects/:projectId/domains", requireUser, requireProjectMember, async (req, res) => {
  try { return res.json({ domains: await domains.list(req.params.projectId) }); }
  catch (error) { console.error("Domain list failed:", error); return res.status(503).json({ error: "domain_list_unavailable" }); }
});

app.delete("/api/projects/:projectId/domains/:domain", requireUser, requireProjectMember, async (req, res) => {
  try {
    const removed = await domains.remove({ projectId: req.params.projectId, domain: req.params.domain });
    return removed ? res.status(204).end() : res.status(404).json({ error: "domain_not_found" });
  } catch (error) {
    console.error("Domain removal failed:", error);
    return res.status(503).json({ error: "domain_removal_failed" });
  }
});

app.get("/api/ready", async (_req, res) => {
  try {
    await pool.query("SELECT 1");
    return res.json({ service: "vortex-cloud-control-plane", status: "ready", database: "connected" });
  } catch (error) {
    console.error("Readiness check failed:", error);
    return res.status(503).json({ service: "vortex-cloud-control-plane", status: "not_ready", database: "unavailable" });
  }
});

app.get("/api/health", (_req, res) => {
  res.json({
    service: "vortex-cloud-control-plane",
    status: "ok",
    phase: "user-registry-and-project-ownership",
    infrastructure: "not_provisioned",
    timestamp: new Date().toISOString()
  });
});

app.get("/api/platform", (_req, res) => {
  res.json({
    name: "VORTEX CLOUD",
    scope: "general-purpose hosting",
    authentication: ["google", "github"],
    supportedProjectTypes: ["websites", "web-applications", "apis", "backend-services", "bots", "ai-applications", "databases", "education-platforms", "other-software"],
    targets: { usableStorageTB: 50, projects: 500, availability: "24/7 objective", monthlyRestartQuota: null },
    capacityStatus: "not_provisioned"
  });
});

// Never expose provider tokens or internal account records. Owner status is
// granted only by the server-side operator allowlist, never by OAuth provider choice.
app.get("/api/me", requireUser, async (_req, res) => {
  const user = res.locals.session.user;
  const operators = (process.env.VORTEX_OPERATOR_EMAILS || "").split(",").map((value) => value.trim().toLowerCase()).filter(Boolean);
  const isOwner = Boolean(user.email && operators.includes(String(user.email).toLowerCase()));
  let allocation = null;
  if (isOwner) {
    const storageBytes = 250_000_000_000;
    const { rows } = await pool.query(
      `INSERT INTO account_resource_quotas(user_id,storage_bytes,memory_mib,cpu_millicores)
       VALUES($1,$2,16384,4000)
       ON CONFLICT(user_id) DO UPDATE SET storage_bytes=EXCLUDED.storage_bytes,
         memory_mib=EXCLUDED.memory_mib,cpu_millicores=EXCLUDED.cpu_millicores
       RETURNING storage_bytes,memory_mib,cpu_millicores`,
      [user.id, storageBytes]
    );
    allocation = {
      storageBytes: Number(rows[0].storage_bytes),
      storageGB: Number(rows[0].storage_bytes) / 1_000_000_000,
      memoryMiB: Number(rows[0].memory_mib),
      memoryGiB: Number(rows[0].memory_mib) / 1024,
      cpuMillicores: Number(rows[0].cpu_millicores),
      vCPU: Number(rows[0].cpu_millicores) / 1000
    };
  }
  res.set("Cache-Control", "no-store");
  res.json({
    authenticated: true,
    role: isOwner ? "owner" : "customer",
    allocation,
    user: { id: user.id, name: user.name ?? null, email: user.email ?? null, image: user.image ?? null }
  });
});

// A user can only see projects they own or have been explicitly added to.
app.get("/api/projects", requireUser, async (_req, res) => {
  try {
    const userId = res.locals.session.user.id;
    const { rows } = await pool.query(
      `SELECT p.id, p.name, p.project_type, p.status, p.created_at, pm.role
       FROM project_members pm
       JOIN projects p ON p.id = pm.project_id
       WHERE pm.user_id = $1
       ORDER BY p.created_at DESC`,
      [userId]
    );
    res.set("Cache-Control", "no-store");
    return res.json({ projects: rows });
  } catch (error) {
    console.error("Project list failed:", error);
    return res.status(503).json({ error: "project_store_unavailable" });
  }
});

// Create a project and its owner membership atomically.
app.post("/api/projects", requireUser, async (req, res) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  const projectType = typeof req.body?.type === "string" ? req.body.type : "";
  if (!name || name.length > 80) {
    return res.status(400).json({ error: "invalid_project_name", message: "Name must be 1–80 characters." });
  }
  if (!allowedProjectTypes.has(projectType)) {
    return res.status(400).json({ error: "invalid_project_type" });
  }

  const client = await pool.connect().catch((error) => {
    console.error("Project database connection failed:", error);
    return null;
  });
  if (!client) return res.status(503).json({ error: "project_store_unavailable" });

  try {
    await client.query("BEGIN");
    const inserted = await client.query(
      "INSERT INTO projects (name, project_type, owner_user_id) VALUES ($1, $2, $3) RETURNING id, name, project_type, status, created_at",
      [name, projectType, res.locals.session.user.id]
    );
    const project = inserted.rows[0];
    await client.query(
      "INSERT INTO project_members (project_id, user_id, role) VALUES ($1, $2, 'owner')",
      [project.id, res.locals.session.user.id]
    );
    // Give owner projects the account's storage ceiling; the upload path also
    // enforces the shared account-wide ceiling across every owned project.
    await client.query(
      `INSERT INTO project_storage_quotas(project_id,quota_bytes)
       SELECT $1,storage_bytes FROM account_resource_quotas WHERE user_id=$2
       ON CONFLICT(project_id) DO NOTHING`,
      [project.id, res.locals.session.user.id]
    );
    await client.query(
      "INSERT INTO audit_events (actor_user_id, event_type, resource_type, resource_id, metadata) VALUES ($1, 'project.created', 'project', $2, jsonb_build_object('project_type', $3))",
      [res.locals.session.user.id, project.id, projectType]
    );
    await client.query("COMMIT");
    return res.status(201).json({ project: { ...project, role: "owner" } });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    console.error("Project creation failed:", error);
    return res.status(503).json({ error: "project_creation_failed" });
  } finally {
    client.release();
  }
});

app.listen(port, "0.0.0.0", () => {
  console.log(`☠ VORTEX CLOUD foundation listening on port ${port}`);
});
