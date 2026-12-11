import express from "express";
import helmet from "helmet";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ExpressAuth, getSession } from "@auth/express";
import { authConfig } from "./auth.js";
import { pool } from "./db.js";

const app = express();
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
