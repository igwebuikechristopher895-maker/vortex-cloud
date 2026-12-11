export async function reserveProjectStorage(pool, { projectId, bytes }) {
  if (!Number.isInteger(bytes) || bytes <= 0) throw new TypeError("storage_bytes_must_be_positive_integer");
  const { rows } = await pool.query(
    `INSERT INTO project_storage_usage(project_id,used_bytes)
     SELECT id,0 FROM projects WHERE id=$1
     ON CONFLICT(project_id) DO NOTHING
     RETURNING project_id`,
    [projectId]
  );
  const reserved = await pool.query(
    `UPDATE project_storage_usage u
       SET used_bytes=u.used_bytes+$2,updated_at=NOW()
      FROM project_storage_quotas q
     WHERE u.project_id=$1 AND q.project_id=u.project_id
       AND u.used_bytes+$2 <= q.quota_bytes
     RETURNING u.used_bytes,q.quota_bytes`,
    [projectId, bytes]
  );
  if (!reserved.rows.length) {
    const state = await pool.query(
      "SELECT u.used_bytes,q.quota_bytes FROM project_storage_usage u JOIN project_storage_quotas q USING(project_id) WHERE u.project_id=$1",
      [projectId]
    );
    if (!state.rows.length) throw new Error("storage_quota_not_configured");
    const error = new Error("storage_quota_exceeded");
    error.status = 403;
    error.details = { usedBytes: Number(state.rows[0].used_bytes), quotaBytes: Number(state.rows[0].quota_bytes), requestedBytes: bytes };
    throw error;
  }
  return { usedBytes: Number(reserved.rows[0].used_bytes), quotaBytes: Number(reserved.rows[0].quota_bytes) };
}

export async function releaseProjectStorage(pool, { projectId, bytes }) {
  if (!Number.isInteger(bytes) || bytes <= 0) throw new TypeError("storage_bytes_must_be_positive_integer");
  const { rows } = await pool.query(
    "UPDATE project_storage_usage SET used_bytes=GREATEST(0,used_bytes-$2),updated_at=NOW() WHERE project_id=$1 RETURNING used_bytes",
    [projectId, bytes]
  );
  return rows[0] ? Number(rows[0].used_bytes) : null;
}

/** Apply after authentication and project membership checks. */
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
