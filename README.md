# VORTEX CLOUD

Vortex Cloud is adapted to **Cloudflare Workers Free** as an edge-application hosting platform.

## Included
- Public website and edge API on Cloudflare Workers.
- D1 database for customer identities, sessions and project metadata.
- GitHub OAuth sign-in.
- Customer console to create projects and deploy JavaScript ES-module HTTP handlers as separate Cloudflare Workers.
- Per-project URL returned after Cloudflare confirms deployment.

## Honest compute boundary
Workers Free currently publishes 100,000 requests/day, 10 ms CPU per invocation and 128 MB memory per invocation. Cloudflare documents a 100 Worker-script account limit. Vortex reserves 20 script slots for platform services and caps customer projects at 80. Limits are shared and can be reached.

This is serverless edge compute, not a general-purpose VPS. It does not provide Docker images, containerd, arbitrary Linux processes, persistent background daemons, 16 GB RAM, 4 vCPU, 250 GB disk or guaranteed 24/7 CPU. Former storage and project goals are not provisioned capacity and must not be marketed as such.

## Setup
Follow docs/CLOUDFLARE_FREE_DEPLOYMENT.md. Create the D1 database, apply db/cloudflare-schema.sql, configure Worker secrets and deploy with Wrangler.

The original Express/PostgreSQL/containerd backend remains in src/server.js and src/worker-agent/ for possible future self-hosted use; it is not the Cloudflare entrypoint.
