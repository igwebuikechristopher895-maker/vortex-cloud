import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { storeProjectUpload } from "../src/storage/upload.js";

function createPool({ quotaBytes = 10 } = {}) {
  let usedBytes = 0;
  let reservationStatus = null;
  const reservationId = "reservation-test";

  const client = {
    async query(sql, params = []) {
      if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) return { rows: [] };
      if (sql.includes("SELECT owner_user_id FROM projects")) return { rows: [] };
      if (sql.includes("SELECT quota_bytes FROM project_storage_quotas")) {
        return { rows: [{ quota_bytes: String(quotaBytes) }] };
      }
      if (sql.includes("INSERT INTO project_storage_usage")) return { rows: [] };
      if (sql.includes("UPDATE project_storage_usage SET used_bytes=used_bytes+$2")) {
        const bytes = Number(params[1]);
        if (usedBytes + bytes > quotaBytes) return { rows: [] };
        usedBytes += bytes;
        return { rows: [{ used_bytes: String(usedBytes) }] };
      }
      if (sql.includes("SELECT used_bytes FROM project_storage_usage")) {
        return { rows: [{ used_bytes: String(usedBytes) }] };
      }
      if (sql.includes("INSERT INTO project_storage_reservations")) {
        reservationStatus = "reserved";
        return { rows: [{ id: reservationId }] };
      }
      if (sql.includes("SELECT bytes,status FROM project_storage_reservations")) {
        return { rows: [{ bytes: "5", status: reservationStatus }] };
      }
      if (sql.includes("UPDATE project_storage_usage SET used_bytes=GREATEST")) {
        usedBytes = Math.max(0, usedBytes - Number(params[1]));
        return { rows: [] };
      }
      if (sql.includes("UPDATE project_storage_reservations SET status=$2")) {
        reservationStatus = params[1];
        return { rows: [] };
      }
      throw new Error("unexpected_client_query");
    },
    release() {}
  };

  const pool = {
    connect: async () => client,
    async query(sql) {
      if (sql.startsWith("INSERT INTO project_storage_objects")) return { rowCount: 1, rows: [] };
      if (sql.startsWith("DELETE FROM project_storage_objects")) return { rowCount: 1, rows: [] };
      throw new Error("unexpected_pool_query");
    }
  };

  return {
    pool,
    get usedBytes() { return usedBytes; },
    get reservationStatus() { return reservationStatus; }
  };
}

function uploadRequest(content, declaredLength = Buffer.byteLength(content)) {
  const request = Readable.from([Buffer.from(content)]);
  request.headers = {
    "content-length": String(declaredLength),
    "content-type": "text/plain",
    "x-file-name": "hello.txt"
  };
  return request;
}

const projectId = "11111111-1111-4111-8111-111111111111";

test("project upload reserves quota, streams bytes to disk and commits metadata", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "vortex-upload-"));
  const state = createPool({ quotaBytes: 10 });
  try {
    const object = await storeProjectUpload({
      pool: state.pool, projectId, request: uploadRequest("hello"), storageRoot: root
    });
    assert.equal(object.bytes, 5);
    assert.equal(object.filename, "hello.txt");
    assert.equal(state.usedBytes, 5);
    assert.equal(state.reservationStatus, "committed");
    assert.equal(await readFile(path.join(root, projectId, object.id), "utf8"), "hello");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("project upload rejects quota overflow before writing a file", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "vortex-upload-"));
  const state = createPool({ quotaBytes: 4 });
  try {
    await assert.rejects(
      storeProjectUpload({ pool: state.pool, projectId, request: uploadRequest("hello"), storageRoot: root }),
      (error) => error.status === 403 && error.message === "storage_quota_exceeded"
    );
    assert.equal(state.usedBytes, 0);
    assert.deepEqual(await readdir(root), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("failed upload length validation removes partial bytes and releases its reservation", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "vortex-upload-"));
  const state = createPool({ quotaBytes: 10 });
  try {
    await assert.rejects(
      storeProjectUpload({ pool: state.pool, projectId, request: uploadRequest("abc", 5), storageRoot: root }),
      /upload_length_mismatch/
    );
    assert.equal(state.usedBytes, 0);
    assert.equal(state.reservationStatus, "released");
    assert.deepEqual(await readdir(path.join(root, projectId)), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
