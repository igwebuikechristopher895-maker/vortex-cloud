import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

const hashToken = (token) => createHash("sha256").update(token).digest("hex");
export function createWorkerToken() { return `vtxw_${randomBytes(32).toString("base64url")}`; }
export function verifyWorkerToken(token, expectedHash) {
  if (typeof token !== "string" || !expectedHash) return false;
  const actual = Buffer.from(hashToken(token));
  const expected = Buffer.from(expectedHash);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Durable DB-backed connector: physical hosts initiate outbound HTTPS polling. */
export class InfrastructureWorkerConnector {
  constructor({ pool, heartbeatTtlSeconds = 90, leaseSeconds = 60 }) {
    if (!pool) throw new TypeError("PostgreSQL pool is required");
    this.pool = pool;
    this.heartbeatTtlSeconds = heartbeatTtlSeconds;
    this.leaseSeconds = leaseSeconds;
  }
  async registerHost({ name, capabilities = [], labels = {}, createdBy }) {
    const token = createWorkerToken();
    const { rows } = await this.pool.query(
      `INSERT INTO infrastructure_hosts(name,token_hash,capabilities,labels,created_by)
       VALUES($1,$2,$3::jsonb,$4::jsonb,$5) RETURNING id,name,status,created_at`,
      [name, hashToken(token), JSON.stringify(capabilities), JSON.stringify(labels), createdBy]
    );
    return { host: rows[0], token };
  }
  async authenticateHost(token) {
    if (!token?.startsWith("vtxw_")) return null;
    const { rows } = await this.pool.query(
      "SELECT id,token_hash,status FROM infrastructure_hosts WHERE token_hash=$1",
      [hashToken(token)]
    );
    const host = rows[0];
    if (!host || host.status === "disabled" || !verifyWorkerToken(token, host.token_hash)) return null;
    return host;
  }
  async heartbeat(hostId, report = {}) {
    const { rows } = await this.pool.query(
      `UPDATE infrastructure_hosts SET status='online',last_heartbeat_at=NOW(),updated_at=NOW(),
       capabilities=COALESCE($2::jsonb,capabilities),labels=COALESCE($3::jsonb,labels)
       WHERE id=$1 AND status <> 'disabled' RETURNING id,status,last_heartbeat_at`,
      [hostId, report.capabilities ? JSON.stringify(report.capabilities) : null, report.labels ? JSON.stringify(report.labels) : null]
    );
    return rows[0] || null;
  }
  async claimCommand(hostId) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const { rows } = await client.query(
        `SELECT id,workload_id,action,payload FROM infrastructure_commands
         WHERE host_id=$1 AND (status='queued' OR (status='leased' AND lease_until < NOW()))
         ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED`,
        [hostId]
      );
      if (!rows.length) { await client.query("COMMIT"); return null; }
      const command = rows[0];
      await client.query(
        `UPDATE infrastructure_commands SET status='leased',lease_until=NOW()+($2 * INTERVAL '1 second'),attempts=attempts+1 WHERE id=$1`,
        [command.id, this.leaseSeconds]
      );
      await client.query("COMMIT");
      return command;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  }
  async reportCommand(hostId, commandId, { success, result = {}, errorCode } = {}) {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const cmd = await client.query(
        "UPDATE infrastructure_commands SET status=$3,result=$4::jsonb,error_code=$5,completed_at=NOW(),lease_until=NULL WHERE id=$1 AND host_id=$2 AND status='leased' RETURNING workload_id,action",
        [commandId, hostId, success ? "succeeded" : "failed", JSON.stringify(result), errorCode || null]
      );
      if (!cmd.rows.length) throw new Error("Command not found or lease not owned by this host");
      const { workload_id: workloadId, action } = cmd.rows[0];
      const requestedState = success ? (result.state || (action === "stop" ? "stopped" : action === "destroy" ? "deleted" : "running")) : "failed";
      const safeState = ["queued", "pulling", "creating", "running", "stopped", "failed", "deleted"].includes(requestedState) ? requestedState : "failed";
      await client.query(
        `UPDATE infrastructure_workloads SET observed_state=$2,runtime_metadata=$3::jsonb,last_error=$4,updated_at=NOW()
         WHERE id=$1`,
        [workloadId, safeState, JSON.stringify(result), errorCode || null]
      );
      await client.query("COMMIT");
      return { accepted: true };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  }
  async enqueueWorkloadAction({ hostId, projectId, name, image, action, config = {}, createdBy }) {
    if (!["provision","start","stop","restart","destroy"].includes(action)) throw new Error("Unsupported workload action");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      let workload;
      if (action === "provision") {
        const inserted = await client.query(
          `INSERT INTO infrastructure_workloads(host_id,project_id,name,image,config,created_by)
           VALUES($1,$2,$3,$4,$5::jsonb,$6) RETURNING *`,
          [hostId, projectId || null, name, image, JSON.stringify(config), createdBy]
        );
        workload = inserted.rows[0];
      } else {
        const found = await client.query("SELECT * FROM infrastructure_workloads WHERE id=$1 AND host_id=$2 FOR UPDATE", [config.workloadId, hostId]);
        if (!found.rows.length) throw new Error("Workload not found on selected host");
        workload = found.rows[0];
        await client.query("UPDATE infrastructure_workloads SET desired_state=$2,updated_at=NOW() WHERE id=$1",
          [workload.id, action === "destroy" ? "deleted" : action === "stop" ? "stopped" : "running"]);
      }
      const payload = action === "provision" ? { image, name, config } : { workloadId: workload.id };
      const queued = await client.query(
        "INSERT INTO infrastructure_commands(host_id,workload_id,action,payload) VALUES($1,$2,$3,$4::jsonb) RETURNING id,status",
        [hostId, workload.id, action, JSON.stringify(payload)]
      );
      await client.query("COMMIT");
      return { workload, command: queued.rows[0] };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally { client.release(); }
  }
  async listHosts() {
    const { rows } = await this.pool.query(
      `SELECT id,name,status,capabilities,labels,last_heartbeat_at,created_at FROM infrastructure_hosts
       ORDER BY created_at DESC`
    );
    return rows;
  }
  async setHostStatus(hostId, status) {
    const { rows } = await this.pool.query(
      "UPDATE infrastructure_hosts SET status=$2,updated_at=NOW() WHERE id=$1 RETURNING id,name,status",
      [hostId, status]
    );
    return rows[0] || null;
  }
  async listWorkloads(hostId) {
    const { rows } = await this.pool.query(
      "SELECT id,host_id,project_id,name,image,desired_state,observed_state,runtime_metadata,last_error,created_at,updated_at FROM infrastructure_workloads WHERE host_id=$1 ORDER BY created_at DESC",
      [hostId]
    );
    return rows;
  }
}
