import Google from "@auth/express/providers/google";
import GitHub from "@auth/express/providers/github";
import { PostgresAdapter } from "@auth/pg-adapter";
import { pool } from "./db.js";

// Auth.js persists users, OAuth accounts, and database-backed sessions in PostgreSQL.
export const authConfig = {
  adapter: PostgresAdapter(pool),
  providers: [Google, GitHub],
  secret: process.env.AUTH_SECRET,
  trustHost: process.env.AUTH_TRUST_HOST === "true",
  session: { strategy: "database", maxAge: 60 * 60 * 24 * 7 },
  pages: { signIn: "/login.html" }
};
