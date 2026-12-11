# Vortex Cloud authentication and accounts

Vortex Cloud uses Auth.js with Google and GitHub OAuth. PostgreSQL stores the platform user registry, linked OAuth accounts, and database-backed sessions. Supabase is not required.

## OAuth providers
Create Google and GitHub OAuth applications and register:
- Local Google callback: `http://localhost:3000/auth/callback/google`
- Local GitHub callback: `http://localhost:3000/auth/callback/github`
- Production callbacks: `https://YOUR-DOMAIN/auth/callback/google` and `https://YOUR-DOMAIN/auth/callback/github`

GitHub OAuth Apps generally support one callback URL per app; use separate development and production apps when needed.

## Environment
Set `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, `AUTH_GITHUB_ID`, `AUTH_GITHUB_SECRET`, and `DATABASE_URL`. Generate the Auth.js secret with `npx auth secret`. Set `AUTH_TRUST_HOST=true` only behind a trusted reverse proxy. Never commit `.env` or expose OAuth secrets.

## Database setup
1. Install dependencies with `npm install`.
2. Create a PostgreSQL database and a least-privilege application role.
3. Apply the SQL migration in `db/migrations/001_identity_and_projects.sql` using a database migration role.
4. Start the app with `npm start`.

The migration creates the tables required by Auth.js PostgreSQL adapter plus project ownership, memberships, and audit events. The application database role should not own the database or have superuser privileges. Grant only the required table and sequence permissions after migration. Back up the database and test restores before public launch.

## API
- `GET /api/me`: authenticated user's safe profile.
- `GET /api/projects`: projects where the signed-in user has a membership.
- `POST /api/projects`: create a project and owner membership in one transaction. JSON body: `{"name":"My site","type":"website"}`.

Allowed project types: `website`, `web_application`, `api`, `backend_service`, `bot`, `ai_application`, `database`, `education_platform`, `other`.

Every project is associated with its owner user ID. Membership roles are constrained to owner, admin, developer, and viewer. The API does not yet execute or deploy project workloads.

## Security and limitations
- Auth.js uses database-backed sessions with a seven-day maximum age; session revocation is therefore possible by deleting the session in the database.
- OAuth provider tokens are stored by the adapter and must be protected by database access controls, encrypted disks/backups, and secret-management practices.
- Project queries are scoped to the authenticated user's memberships.
- The schema supports project collaborators, but invitation/role-management endpoints are not implemented yet.
- Admin privileges must be assigned explicitly; never infer platform-admin status from an email address.
- The database must be provisioned and the migration applied before sign-in or project APIs can operate. No production database or OAuth credentials are created by committing these files.
