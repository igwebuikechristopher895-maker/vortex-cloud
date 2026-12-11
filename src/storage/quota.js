export async function reserveProjectStorage(pool, { projectId, bytes }) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new TypeError("storage_bytes_must_be_positive_integer");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const quota = await client.query("SELECT quota_bytes FROM project_storage_quotas WHERE project_id=$1 FOR UPDATE", [projectId]);
    if (!quota.rows.length) throw new Error("storage_quota_not_configured");
    await client.query(
      "INSERT INTO project_storage_usage(project_id,used_bytes) VALUES($1,0) ON CONFLICT(project_id) DO NOTHING",
      [projectId]
    );
    const usage = await client.query(
      `UPDATE project_storage_usage SET used_bytes=used_bytes+$2,updated_at=NOW()
       WHERE project_id=$1 AND used_bytes+$2 <= $3 RETURNING used_bytes`,
      [projectId, bytes, quota.rows[0].quota_bytes]
    );
    if (!usage.rows.length) {
      const current = await client.query("SELECT used_bytes FROM project_storage_usage WHERE project_id=$1", [projectId]);
      const error = new Error("storage_quota_exceeded");
      error.status = 403;
      error.details = { usedBytes: Number(current.rows[0].used_bytes), quotaBytes: Number(quota.rows[0].quota_bytes), requestedBytes: bytes };
      throw error;
    }
    const reservation = await client.query(
      "INSERT INTO project_storage_reservations(project_id,bytes,status) VALUES($1,$2,'reserved') RETURNING id",
      [projectId, bytes]
    );
    await client.query("COMMIT");
    return { reservationId: reservation.rows[0].id, usedBytes: Number(usage.rows[0].used_bytes), quotaBytes: Number(quota.rows[0].quota_bytes) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

export async function completeProjectStorageReservation(pool, { projectId, reservationId, release = false }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const reservation = await client.query(
      "SELECT bytes,status FROM project_storage_reservations WHERE id=$1 AND project_id=$2 FOR UPDATE",
      [reservationId, projectId]
    );
    if (!reservation.rows.length) throw new Error("storage_reservation_not_found");
    if (reservation.rows[0].status !== "reserved") throw new Error("storage_reservation_already_finalized");
    if (release) {
      await client.query(
        "UPDATE project_storage_usage SET used_bytes=GREATEST(0,used_bytes-$2),updated_at=NOW() WHERE project_id=$1",
        [projectId, reservation.rows[0].bytes]
      );
    }
    await client.query("UPDATE project_storage_reservations SET status=$2,updated_at=NOW() WHERE id=$1", [reservationId, release ? "released" : "committed"]);
    const usage = await client.query("SELECT used_bytes FROM project_storage_usage WHERE project_id=$1", [projectId]);
    await client.query("COMMIT");
    return { status: release ? "released" : "committed", usedBytes: Number(usage.rows[0]?.used_bytes || 0) };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally { client.release(); }
}

export function storageQuotaMiddleware(pool, { getProjectId = (req) => req.params.projectId, getBytes = (req) => Number(req.body?.bytes) } = {}) {
  return async (req, res, next) => {
    try {
      const projectId = getProjectId(req);
      const bytes = getBytes(req);
      if (!projectId || !Number.isSafeInteger(bytes) || bytes <= 0) return res.status(400).json({ error: "invalid_storage_reservation" });
      req.storageReservation = await reserveProjectStorage(pool, { projectId, bytes });
      req.storageReservationBytes = bytes;
      return next();
    } catch (error) {
      if (error.status === 403) return res.status(403).json({ error: "storage_quota_exceeded", ...error.details });
      if (error.message === "storage_quota_not_configured") return res.status(503).json({ error: "storage_quota_not_configured" });
      console.error("Storage quota reservation failed:", error);
      return res.status(503).json({ error: "storage_quota_check_failed" });
    }
  };
}
