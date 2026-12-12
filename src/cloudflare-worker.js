const SESSION = "vortex_session";
const STATE = "vortex_oauth_state";
const DAYS = 14;
const MAX_SOURCE = 100000;
const json = (data, status = 200, headers = {}) => new Response(JSON.stringify(data), {status, headers: {"content-type":"application/json; charset=utf-8","cache-control":"no-store",...headers}});
function getCookie(req, name) {
  for (const part of (req.headers.get("Cookie") || "").split(";")) {
    const pair = part.trim().split("=");
    if (pair.shift() === name) return decodeURIComponent(pair.join("="));
  }
  return null;
}
const cookie = (name, value, age) => name + "=" + encodeURIComponent(value) + "; Path=/; Max-Age=" + age + "; HttpOnly; Secure; SameSite=Lax";
const clearCookie = name => cookie(name, "", 0);
function randomToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2,"0")).join("");
}
async function hash(value) {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,"0")).join("");
}
const slugify = value => String(value || "").toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"").slice(0,28);
const sameOrigin = req => !req.headers.get("Origin") || new URL(req.headers.get("Origin")).origin === new URL(req.url).origin;
async function userFor(req, env) {
  const token = getCookie(req, SESSION);
  if (!token) return null;
  return await env.DB.prepare("SELECT u.id,u.github_id,u.email,u.name,u.avatar_url FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=? AND s.expires_at > datetime('now')").bind(await hash(token)).first();
}
async function cf(env, path, init = {}) {
  if (!env.CF_API_TOKEN || !env.CF_ACCOUNT_ID) throw new Error("Cloudflare API token or account ID is missing.");
  const res = await fetch("https://api.cloudflare.com/client/v4/accounts/" + env.CF_ACCOUNT_ID + path, {
    ...init, headers: {Authorization:"Bearer " + env.CF_API_TOKEN, ...(init.headers || {})}
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.success === false) throw new Error(body.errors?.[0]?.message || "Cloudflare API error " + res.status);
  return body.result;
}
async function subdomain(env) {
  if (env.CF_WORKERS_SUBDOMAIN) return env.CF_WORKERS_SUBDOMAIN;
  const result = await cf(env, "/workers/subdomain");
  if (!result?.subdomain) throw new Error("Enable workers.dev and configure CF_WORKERS_SUBDOMAIN.");
  return result.subdomain;
}
async function api(req, env) {
  const url = new URL(req.url), path = url.pathname;
  if (path === "/api/health" && req.method === "GET") return json({
    status:"online", platform:"Cloudflare Workers Free", product:"edge-app-hosting",
    limits:{requestsPerDay:100000,cpuMsPerInvocation:10,memoryMiBPerInvocation:128,workerScriptsPerAccount:100}
  });
  if (path === "/api/me" && req.method === "GET") {
    const user = await userFor(req, env);
    return user ? json({user}) : json({user:null},401);
  }
  if (path === "/auth/github" && req.method === "GET") {
    if (!env.GITHUB_CLIENT_ID || !env.GITHUB_CLIENT_SECRET) return new Response("GitHub OAuth is not configured by the platform owner.",{status:503});
    const state = randomToken(), target = new URL("https://github.com/login/oauth/authorize");
    target.searchParams.set("client_id",env.GITHUB_CLIENT_ID);
    target.searchParams.set("redirect_uri",url.origin + "/auth/callback");
    target.searchParams.set("scope","read:user user:email");
    target.searchParams.set("state",state);
    return new Response(null,{status:302,headers:{Location:target.toString(),"Set-Cookie":cookie(STATE,state,600)}});
  }
  if (path === "/auth/callback" && req.method === "GET") {
    const state = url.searchParams.get("state");
    if (!state || state !== getCookie(req,STATE) || url.searchParams.has("error")) return new Response("GitHub sign-in could not be verified.",{status:400,headers:{"Set-Cookie":clearCookie(STATE)}});
    const tokenRes = await fetch("https://github.com/login/oauth/access_token",{
      method:"POST",headers:{Accept:"application/json","Content-Type":"application/json"},
      body:JSON.stringify({client_id:env.GITHUB_CLIENT_ID,client_secret:env.GITHUB_CLIENT_SECRET,code:url.searchParams.get("code"),redirect_uri:url.origin + "/auth/callback"})
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.access_token) return new Response("GitHub did not issue an access token.",{status:502});
    const ghHeaders = {Authorization:"Bearer " + tokenData.access_token,Accept:"application/vnd.github+json","X-GitHub-Api-Version":"2022-11-28"};
    const profileRes = await fetch("https://api.github.com/user",{headers:ghHeaders});
    if (!profileRes.ok) return new Response("Could not verify GitHub account.",{status:502});
    const profile = await profileRes.json();
    let email = profile.email || "";
    if (!email) {
      const emailRes = await fetch("https://api.github.com/user/emails",{headers:ghHeaders});
      if (emailRes.ok) {
        const emails = await emailRes.json();
        email = emails.find(item => item.primary && item.verified)?.email || "";
      }
    }
    const id = "gh_" + profile.id;
    await env.DB.prepare("INSERT INTO users(id,github_id,email,name,avatar_url) VALUES(?,?,?,?,?) ON CONFLICT(github_id) DO UPDATE SET email=excluded.email,name=excluded.name,avatar_url=excluded.avatar_url")
      .bind(id,String(profile.id),email,profile.name || profile.login,profile.avatar_url || "").run();
    const session = randomToken(), expires = new Date(Date.now()+DAYS*86400000).toISOString().slice(0,19).replace("T"," ");
    await env.DB.prepare("INSERT INTO sessions(token_hash,user_id,expires_at) VALUES(?,?,?)").bind(await hash(session),id,expires).run();
    const headers = new Headers({Location:"/account.html"}); headers.append("Set-Cookie",cookie(SESSION,session,DAYS*86400)); headers.append("Set-Cookie",clearCookie(STATE)); return new Response(null,{status:302,headers});
  }
  if (path === "/auth/logout" && req.method === "POST") {
    if (!sameOrigin(req)) return json({error:"origin_not_allowed"},403);
    const token = getCookie(req,SESSION);
    if (token) await env.DB.prepare("DELETE FROM sessions WHERE token_hash=?").bind(await hash(token)).run();
    return json({ok:true},200,{"Set-Cookie":clearCookie(SESSION)});
  }
  const user = await userFor(req,env);
  if (!user) return json({error:"authentication_required",signInUrl:"/login.html"},401);
  if (path === "/api/projects" && req.method === "GET") {
    const rows = await env.DB.prepare("SELECT id,name,slug,script_name,deployed_at,created_at FROM projects WHERE user_id=? ORDER BY created_at DESC").bind(user.id).all();
    return json({projects:rows.results || []});
  }
  if (path === "/api/projects" && req.method === "POST") {
    if (!sameOrigin(req)) return json({error:"origin_not_allowed"},403);
    const body = await req.json().catch(()=>({})), name = typeof body.name === "string" ? body.name.trim().slice(0,60) : "", slug = slugify(name);
    if (!name || !slug) return json({error:"valid_project_name_required"},400);
    const count = await env.DB.prepare("SELECT COUNT(*) AS total FROM projects").first();
    if (Number(count?.total || 0) >= 80) return json({error:"free_worker_capacity_reached",message:"Vortex reserves 20 of Cloudflare's 100 Worker script slots for platform services."},403);
    const id = crypto.randomUUID(), script = "vortex-" + String(user.github_id).slice(-8) + "-" + slug + "-" + randomToken().slice(0,6);
    await env.DB.prepare("INSERT INTO projects(id,user_id,name,slug,script_name) VALUES(?,?,?,?,?)").bind(id,user.id,name,slug,script).run();
    return json({project:{id,name,slug,script_name:script,status:"created"}},201);
  }

  const storageMatch = path.match(/^\/api\/projects\/([0-9a-f-]+)\/storage(?:\/([0-9a-f-]+))?$/);
  if (storageMatch) {
    const projectId = storageMatch[1], objectId = storageMatch[2] || null;
    const project = await env.DB.prepare("SELECT id FROM projects WHERE id=? AND user_id=?").bind(projectId,user.id).first();
    if (!project) return json({error:"project_not_found"},404);
    if (!env.OBJECTS) return json({error:"storage_not_configured"},503);
    if (req.method === "GET" && !objectId) {
      const rows = await env.DB.prepare("SELECT id,original_name,content_type,bytes,created_at FROM project_storage_objects WHERE project_id=? AND user_id=? ORDER BY created_at DESC LIMIT 100").bind(projectId,user.id).all();
      return json({objects:rows.results || []});
    }
    if (req.method === "PUT" && objectId) {
      if (!sameOrigin(req)) return json({error:"origin_not_allowed"},403);
      const length = Number(req.headers.get("Content-Length") || 0), maxBytes = 10 * 1024 * 1024;
      if (!Number.isSafeInteger(length) || length <= 0 || length > maxBytes) return json({error:"invalid_or_oversized_upload",maxBytes},413);
      const usage = await env.DB.prepare("SELECT COALESCE(SUM(bytes),0) AS total FROM project_storage_objects WHERE project_id=? AND user_id=?").bind(projectId,user.id).first();
      const quota = 100 * 1024 * 1024;
      if (Number(usage?.total || 0) + length > quota) return json({error:"project_storage_quota_exceeded",quotaBytes:quota},413);
      const bytes = await req.arrayBuffer();
      if (bytes.byteLength !== length) return json({error:"upload_length_mismatch"},400);
      const key = user.id + "/" + projectId + "/" + objectId;
      const filename = String(req.headers.get("X-File-Name") || "upload").replaceAll("/", "_").replaceAll("\\", "_").replaceAll("\r", "_").replaceAll("\n", "_").slice(0,180);
      const contentType = String(req.headers.get("Content-Type") || "application/octet-stream").slice(0,160);
      await env.OBJECTS.put(key,bytes,{httpMetadata:{contentType}});
      try {
        await env.DB.prepare("INSERT INTO project_storage_objects(id,project_id,user_id,storage_key,original_name,content_type,bytes) VALUES(?,?,?,?,?,?,?)").bind(objectId,projectId,user.id,key,filename,contentType,bytes.byteLength).run();
      } catch (error) { await env.OBJECTS.delete(key); throw error; }
      return json({ok:true,object:{id:objectId,name:filename,contentType,bytes:bytes.byteLength}},201);
    }
    if (req.method === "GET" && objectId) {
      const record = await env.DB.prepare("SELECT storage_key,original_name,content_type,bytes FROM project_storage_objects WHERE id=? AND project_id=? AND user_id=?").bind(objectId,projectId,user.id).first();
      if (!record) return json({error:"object_not_found"},404);
      const object = await env.OBJECTS.get(record.storage_key);
      if (!object) return json({error:"object_missing"},404);
      return new Response(object.body,{headers:{"content-type":record.content_type,"content-length":String(record.bytes),"content-disposition":'attachment; filename="' + record.original_name.replaceAll('"',"_").replaceAll("\\", "_") + '"',"cache-control":"private, no-store"}});
    }
    if (req.method === "DELETE" && objectId) {
      if (!sameOrigin(req)) return json({error:"origin_not_allowed"},403);
      const record = await env.DB.prepare("SELECT storage_key FROM project_storage_objects WHERE id=? AND project_id=? AND user_id=?").bind(objectId,projectId,user.id).first();
      if (!record) return json({error:"object_not_found"},404);
      await env.OBJECTS.delete(record.storage_key);
      await env.DB.prepare("DELETE FROM project_storage_objects WHERE id=? AND project_id=? AND user_id=?").bind(objectId,projectId,user.id).run();
      return json({ok:true});
    }
  }

  const match = path.match(/^\/api\/projects\/([0-9a-f-]+)(?:\/(deploy))?$/);
  if (match) {
    const project = await env.DB.prepare("SELECT id,user_id,name,slug,script_name,deployed_at FROM projects WHERE id=? AND user_id=?").bind(match[1],user.id).first();
    if (!project) return json({error:"project_not_found"},404);
    if (req.method === "DELETE" && !match[2]) {
      if (!sameOrigin(req)) return json({error:"origin_not_allowed"},403);
      if (project.deployed_at) {
        try { await cf(env,"/workers/scripts/" + encodeURIComponent(project.script_name),{method:"DELETE"}); }
        catch (error) { if (!String(error.message).toLowerCase().includes("not found")) throw error; }
      }
      await env.DB.prepare("DELETE FROM projects WHERE id=? AND user_id=?").bind(project.id,user.id).run();
      return json({ok:true});
    }
    if (req.method === "POST" && match[2] === "deploy") {
      if (!sameOrigin(req)) return json({error:"origin_not_allowed"},403);
      const size = Number(req.headers.get("Content-Length") || 0);
      if (size > MAX_SOURCE + 4096) return json({error:"source_too_large",maxBytes:MAX_SOURCE},413);
      const body = await req.json().catch(()=>({})), code = typeof body.code === "string" ? body.code : "";
      if (!code.trim() || new TextEncoder().encode(code).byteLength > MAX_SOURCE) return json({error:"source_required_or_too_large",maxBytes:MAX_SOURCE},400);
      if (!/export\s+default\s+/.test(code) || !/fetch\s*\(/.test(code)) return json({error:"invalid_worker_entrypoint",message:"Export a default object with an async fetch(request, env, ctx) handler."},400);
      try {
        const form = new FormData();
        form.append("metadata",new Blob([JSON.stringify({main_module:"index.js",compatibility_date:"2026-12-11",bindings:[]})],{type:"application/json"}),"metadata.json");
        form.append("index.js",new Blob([code],{type:"application/javascript+module"}),"index.js");
        await cf(env,"/workers/scripts/" + encodeURIComponent(project.script_name),{method:"PUT",body:form});
        const host = await subdomain(env);
        await env.DB.prepare("UPDATE projects SET deployed_at=datetime('now'),updated_at=datetime('now') WHERE id=? AND user_id=?").bind(project.id,user.id).run();
        return json({ok:true,url:"https://" + project.script_name + "." + host + ".workers.dev",runtime:"Cloudflare Workers Free",note:"Isolated edge JavaScript runtime; not Docker or a general-purpose Linux server."});
      } catch (error) { return json({error:"deployment_failed",message:error.message},502); }
    }
  }
  return json({error:"not_found"},404);
}
export default {
  async fetch(request,env) {
    try {
      const path = new URL(request.url).pathname;
      if (path.startsWith("/api/") || path.startsWith("/auth/")) return await api(request,env);
      return env.ASSETS.fetch(request);
    } catch (error) {
      console.error("Vortex Cloud request failed",error);
      return json({error:"internal_error"},500);
    }
  }
};
