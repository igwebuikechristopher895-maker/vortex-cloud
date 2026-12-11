# Cloudflare Free deployment

Vortex Cloud uses Cloudflare Workers + D1 + static assets. Customer compute is edge application hosting, not a Linux VPS or Docker host.

## Free-plan boundaries
- Published Workers Free limits: 100,000 requests/day, 10 ms CPU per invocation, 128 MB memory per invocation, and 100 Worker scripts per account.
- Vortex reserves 20 scripts for platform services and caps customer projects at 80.
- Customer apps are separate JavaScript ES-module Workers with HTTP fetch handlers.
- Not provided: Docker/containerd, arbitrary Linux processes, persistent daemons, guaranteed 24/7 CPU, or the former 16 GB RAM / 4 vCPU / 250 GB disk targets.
- Free usage quotas are shared and can be reached. Do not sell guaranteed capacity on this tier.

## One-time setup (works from a phone)
1. Sign in at https://dash.cloudflare.com/ and open Workers & Pages.
2. Create a D1 database named vortex-cloud.
3. Copy its database ID into d1_databases[0].database_id in wrangler.jsonc.
4. Run db/cloudflare-schema.sql in the D1 console.
5. Create a Cloudflare API token scoped to this account with Workers Scripts: Write and D1: Edit permissions. Add GitHub Actions secrets CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_D1_DATABASE_ID.
6. In GitHub repository Settings > Secrets and variables > Actions > Variables, set CLOUDFLARE_DEPLOY_ENABLED to true.
7. Pushes to main will then run the Cloudflare deployment workflow. You can also open GitHub Actions and manually run Deploy Vortex Cloud to Cloudflare Free.
8. After the first deployment, open the new Worker in Cloudflare > Settings > Variables and Secrets. Add CF_API_TOKEN (secret), CF_ACCOUNT_ID (variable), CF_WORKERS_SUBDOMAIN (variable), GITHUB_CLIENT_ID (secret) and GITHUB_CLIENT_SECRET (secret). CF_API_TOKEN is the Cloudflare API token used by Vortex to deploy customer Worker scripts.
9. Create a GitHub OAuth App. Its callback URL must be https://YOUR-WORKER-DOMAIN/auth/callback. Copy its client ID and secret into the Worker settings above.
10. Redeploy the Worker after adding or changing its variables and secrets if Cloudflare does not apply the settings immediately.

## Customer deployment
Each customer project is an ES module with a default fetch handler. Example:

    export default {
      async fetch(request, env, ctx) {
        return new Response("Hello from Vortex Cloud");
      }
    };

The customer console uploads each project as a separate Worker through Cloudflare's Worker Scripts API. The URL is returned only after Cloudflare confirms deployment.

## Security and launch checklist
- Customer source runs in a separate Worker script, not in the Vortex control-plane Worker.
- Session tokens are random, stored only as SHA-256 hashes in D1, and issued in Secure, HttpOnly, SameSite=Lax cookies.
- The Cloudflare API token remains server-side and is never sent to browsers.
- Before accepting public customer workloads, add abuse controls, rate limits, source review, resource metering, terms, incident response, and load/security tests.
- Never give customers the Cloudflare API token or account credentials.
