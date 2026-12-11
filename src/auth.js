import Google from "@auth/express/providers/google";
import GitHub from "@auth/express/providers/github";

// Auth.js reads AUTH_GOOGLE_ID / AUTH_GOOGLE_SECRET and
// AUTH_GITHUB_ID / AUTH_GITHUB_SECRET automatically.
export const authConfig = {
  providers: [Google, GitHub],
  secret: process.env.AUTH_SECRET,
  trustHost: true,
  session: { strategy: "jwt", maxAge: 60 * 60 * 24 * 7 },
  pages: { signIn: "/login.html" }
};
