import express from "express";
import helmet from "helmet";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ExpressAuth } from "@auth/express";
import { getSession } from "@auth/express";
import { authConfig } from "./auth.js";

const app = express();
const port = Number(process.env.PORT || 3000);
const root = path.dirname(fileURLToPath(import.meta.url));

app.set("trust proxy", 1);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "32kb" }));

// Auth.js OAuth endpoints: /auth/signin, /auth/callback/:provider, /auth/signout.
app.use("/auth/*", ExpressAuth(authConfig));

app.use(express.static(path.join(root, "../public")));

async function requireUser(req, res, next) {
  try {
    const session = res.locals.session ?? await getSession(req, authConfig);
    if (!session?.user) {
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
    phase: "authentication-foundation",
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

// Session-protected identity endpoint. OAuth credentials and provider tokens are never returned.
app.get("/api/me", requireUser, (req, res) => {
  const user = res.locals.session.user;
  res.set("Cache-Control", "no-store");
  res.json({
    authenticated: true,
    user: {
      name: user.name ?? null,
      email: user.email ?? null,
      image: user.image ?? null
    }
  });
});

app.listen(port, "0.0.0.0", () => {
  console.log(`☠ VORTEX CLOUD foundation listening on port ${port}`);
});
