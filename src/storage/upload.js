import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { reserveProjectStorage, completeProjectStorageReservation } from "./quota.js";

export async function storeProjectUpload({ pool, projectId, request, storageRoot = process.env.STORAGE_ROOT || "/var/lib/vortex-cloud/objects", maxUploadBytes = Number(process.env.MAX_UPLOAD_BYTES || 1073741824) }) {
  const declaredBytes = Number(request.headers["content-length"]);
  if (!Number.isSafeInteger(declaredBytes) || declaredBytes <= 0 || declaredBytes > maxUploadBytes) {
    const error = new Error("invalid_upload_content_length");
    error.status = 413;
    throw error;
  }
  const reservation = await reserveProjectStorage(pool, { projectId, bytes: declaredBytes });
  const objectId = randomUUID();
  const directory = path.resolve(storageRoot, projectId);
  const filePath = path.join(directory, objectId);
  let fileCreated = false;
  let objectInserted = false;
  try {
    await mkdir(directory, { recursive: true, mode: 0o750 });
    fileCreated = true;
    await pipeline(request, createWriteStream(filePath, { flags: "wx", mode: 0o640 }));
    const { stat } = await import("node:fs/promises");
    const actualBytes = (await stat(filePath)).size;
    if (actualBytes !== declaredBytes) throw new Error("upload_length_mismatch");
    const contentType = String(request.headers["content-type"] || "application/octet-stream").slice(0, 160);
    const filename = String(request.headers["x-file-name"] || "upload").replace(/[\\/\r\n\0]/g, "_").slice(0, 180);
    await pool.query(
      "INSERT INTO project_storage_objects(id,project_id,bytes,content_type,original_name,storage_key) VALUES($1,$2,$3,$4,$5,$6)",
      [objectId, projectId, actualBytes, contentType, filename, `${projectId}/${objectId}`]
    );
    objectInserted = true;
    await completeProjectStorageReservation(pool, { projectId, reservationId: reservation.reservationId });
    return { id: objectId, bytes: actualBytes, contentType, filename };
  } catch (error) {
    if (objectInserted) await pool.query("DELETE FROM project_storage_objects WHERE id=$1 AND project_id=$2", [objectId, projectId]).catch(() => {});
    if (fileCreated) await rm(filePath, { force: true }).catch(() => {});
    await completeProjectStorageReservation(pool, { projectId, reservationId: reservation.reservationId, release: true }).catch(() => {});
    throw error;
  }
}
