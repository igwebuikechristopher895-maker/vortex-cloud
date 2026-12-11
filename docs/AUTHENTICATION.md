# Vortex Cloud authentication

Vortex Cloud uses Auth.js with its Express integration. Authentication is handled by Vortex Cloud's own application; Supabase is not required.

## Providers
- Google OAuth
- GitHub OAuth

## Install
```bash
npm install
```

## Required environment variables
Copy `.env.example` to `.env` and set:
- `AUTH_SECRET`: generate a unique secret with `npx auth secret`.
- `AUTH_GOOGLE_ID` and `AUTH_GOOGLE_SECRET`.
- `AUTH_GITHUB_ID` and `AUTH_GITHUB_SECRET`.
- `AUTH_TRUST_HOST=true` only when running behind a trusted reverse proxy that sets correct forwarded headers.

Never commit `.env` or paste OAuth client secrets into chat.

## OAuth callback URLs
For local development:
- Google: `http://localhost:3000/auth/callback/google`
- GitHub: `http://localhost:3000/auth/callback/github`

For production, replace localhost with the final HTTPS Vortex Cloud domain:
- `https://YOUR-DOMAIN/auth/callback/google`
- `https://YOUR-DOMAIN/auth/callback/github`

Register these exact callback URLs in the corresponding Google and GitHub OAuth application settings. GitHub OAuth Apps generally support one callback URL per app; create separate development and production OAuth apps if necessary.

## Sign-in flow
1. User opens `/login.html`.
2. Browser requests the Auth.js CSRF token.
3. User chooses Google or GitHub.
4. Auth.js performs OAuth and sets its protected session cookie.
5. `GET /api/me` validates the session server-side and returns only safe profile fields.

## Current scope and limitations
- JWT-backed Auth.js sessions are enabled with a seven-day maximum age.
- `GET /api/me` is protected by server-side session validation.
- This is the authentication foundation, not yet a complete user-account database. Persistent user records, project ownership foreign keys, role management, account deletion, and database-backed session revocation must be added before public launch.
- Do not treat a provider email as an administrator role. Admin roles must be assigned and stored explicitly by the platform owner.
- OAuth login will not work until real provider client IDs/secrets and a valid AUTH_SECRET are configured in the server environment.
