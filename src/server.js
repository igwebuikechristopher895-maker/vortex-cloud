import express from "express";
import helmet from "helmet";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ExpressAuth, getSession } from "@auth/express";
import { authConfig } from "./auth.js";
import { pool } from "./db.js";
import { InfrastructureWorkerConnector } from "./orchestration/worker-connector.js";

const app = express();
const workers = new InfrastructureWorkerConnector({ pool });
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
  if (action === "provision" && (!name || !image || !String(image).includes(":") && !String(image).includes("@sha256:"))) {
    return res.status(400).json({ error: "provision_requires_name_and_pinned_image" });
  }
  if (action !== "provision" && !workloadId) return res.status(400).json({ error: "workload_id_required" });
  try {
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

// Never expose provider tokens or internal account records.
app.get("/api/me", requireUser, async (_req, res) => {
  const user = res.locals.session.user;
  res.set("Cache-Control", "no-store");
  res.json({
    authenticated: true,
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
