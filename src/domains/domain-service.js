import { resolveTxt } from "node:dns/promises";
import { randomBytes } from "node:crypto";
import { normalizeDomain, validateProxyUpstream } from "../proxy/caddy-manager.js";

export class ProjectDomainService {
  constructor({ pool, proxy, verificationSuffix = "_vortex-challenge" }) {
    this.pool = pool;
    this.proxy = proxy;
    this.verificationSuffix = verificationSuffix;
  }

  async add({ projectId, domain, upstream, createdBy }) {
    const normalized = normalizeDomain(domain);
    const safeUpstream = validateProxyUpstream(upstream);
    const token = `vortex=${randomBytes(24).toString("hex")}`;
    const { rows } = await this.pool.query(
      `INSERT INTO project_domains(project_id,domain,upstream,verification_token,status,created_by)
       VALUES($1,$2,$3,$4,'pending',$5)
       ON CONFLICT(domain) DO UPDATE SET upstream=EXCLUDED.upstream,verification_token=EXCLUDED.verification_token,status='pending',updated_at=NOW()
       WHERE project_domains.project_id=EXCLUDED.project_id
       RETURNING id,domain,status,verification_token`,
      [projectId, normalized, safeUpstream, token, createdBy]
    );
    if (!rows.length) throw new Error("domain_already_claimed");
    return { ...rows[0], dnsRecord: { type: "TXT", name: `${this.verificationSuffix}.${normalized}`, value: token } };
  }

  async verify({ projectId, domain }) {
    const normalized = normalizeDomain(domain);
    const { rows } = await this.pool.query(
      "SELECT id,domain,upstream,verification_token FROM project_domains WHERE project_id=$1 AND domain=$2 AND status='pending'",
      [projectId, normalized]
    );
    if (!rows.length) throw new Error("pending_domain_not_found");
    let records = [];
    try { records = await resolveTxt(`${this.verificationSuffix}.${normalized}`); }
    catch { throw new Error("domain_verification_record_not_found"); }
    if (!records.some((parts) => parts.join("") === rows[0].verification_token)) throw new Error("domain_verification_failed");
    const updated = await this.pool.query(
      "UPDATE project_domains SET status='active',verified_at=NOW(),updated_at=NOW() WHERE id=$1 RETURNING id,domain,status",
      [rows[0].id]
    );
    const { rows: all } = await this.pool.query("SELECT domain,upstream FROM project_domains WHERE status='active'");
    const proxy = await this.proxy.apply(all);
    return { domain: updated.rows[0], proxy };
  }

  async list(projectId) {
    const { rows } = await this.pool.query(
      "SELECT id,domain,status,created_at,verified_at FROM project_domains WHERE project_id=$1 ORDER BY created_at DESC",
      [projectId]
    );
    return rows;
  }

  async remove({ projectId, domain }) {
    const normalized = normalizeDomain(domain);
    const result = await this.pool.query("DELETE FROM project_domains WHERE project_id=$1 AND domain=$2 RETURNING id", [projectId, normalized]);
    if (!result.rowCount) return false;
    const { rows } = await this.pool.query("SELECT domain,upstream FROM project_domains WHERE status='active'");
    await this.proxy.apply(rows);
    return true;
  }
}
