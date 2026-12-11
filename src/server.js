import express from "express";
import helmet from "helmet";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = express();
const port = Number(process.env.PORT || 3000);
const root = path.dirname(fileURLToPath(import.meta.url));

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "32kb" }));
app.use(express.static(path.join(root, "../public")));

app.get("/api/health", (_req, res) => {
  res.json({
    service: "vortex-cloud-control-plane",
    status: "ok",
    phase: "foundation",
    infrastructure: "not_provisioned",
    timestamp: new Date().toISOString()
  });
});

app.get("/api/platform", (_req, res) => {
  res.json({
    name: "VORTEX CLOUD",
    scope: "general-purpose hosting",
    supportedProjectTypes: ["websites", "web-applications", "apis", "backend-services", "bots", "ai-applications", "databases", "education-platforms", "other-software"],
    targets: { usableStorageTB: 50, projects: 500, availability: "24/7 objective", monthlyRestartQuota: null },
    capacityStatus: "not_provisioned"
  });
});

app.listen(port, "0.0.0.0", () => {
  console.log(`☠ VORTEX CLOUD foundation listening on port ${port}`);
});
