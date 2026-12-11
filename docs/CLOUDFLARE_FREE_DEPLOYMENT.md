# Cloudflare Free deployment

Vortex Cloud is adapted for Cloudflare Workers + D1 + static assets. Customer compute is edge application hosting, not a Linux VPS or Docker host.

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
5. Create a Cloudflare API token scoped to this account with Workers Scripts: Write and D1: Edit permissions. Use it as the GitHub Actions secret CLOUDFLARE_API_TOKEN and the account ID as CLOUDFLARE_ACCOUNT_ID. Save the D1 ID as CLOUDFLARE_D1_DATABASE_ID.
6. Add Worker secret CF_API_TOKEN and variable CF_ACCOUNT_ID.
7. Enable workers.dev and set CF_WORKERS_SUBDOMAIN to the subdomain shown by Cloudflare.
8. Create a GitHub OAuth App. Its callback URL must be https://YOUR-WORKER-DOMAIN/auth/callback.
9. Add GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET as Worker secrets.
10. In GitHub repository Settings, add the three secrets above and set the repository Actions variable CLOUDFLARE_DEPLOY_ENABLED to true. The Cloudflare deployment workflow will then apply the D1 schema and deploy the website/API on pushes to main. For a manual run, open Actions and run Deploy Vortex Cloud to Cloudflare Free.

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
