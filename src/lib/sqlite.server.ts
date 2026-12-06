import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash, randomUUID } from "node:crypto";

export const LOCAL_TABLES = [
  "complaints",
  "complaint_images",
  "status_history",
  "resolution_evidence",
  "community_support",
  "citizen_verifications",
  "ai_analyses",
  "notifications",
  "assignments",
  "departments",
  "escalations",
  "civic_point_history",
  "reward_redemptions",
] as const;

export type LocalTable = (typeof LOCAL_TABLES)[number];
export type LocalRow = Record<string, any> & {
  id: string;
  created_at: string;
  updated_at: string;
};
export type LocalFilter = { column: string; op: "eq" | "neq"; value: unknown };

// Vercel functions can only write to /tmp, and that storage is temporary.
// Keep the local development default, while allowing an explicit path override.
const databasePath = process.env["CIVICSYNC_SQLITE_PATH"] ||
  (process.env["VERCEL"] ? join(tmpdir(), "civicsync.sqlite") : join(process.cwd(), "data", "civicsync.sqlite"));
mkdirSync(dirname(databasePath), { recursive: true });
const db = new DatabaseSync(databasePath);
db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
db.exec("CREATE TABLE IF NOT EXISTS local_files (path TEXT PRIMARY KEY, mime_type TEXT NOT NULL, contents BLOB NOT NULL, created_at TEXT NOT NULL)");

for (const table of LOCAL_TABLES) {
  db.exec(`CREATE TABLE IF NOT EXISTS "${table}" (
    id TEXT PRIMARY KEY,
    payload TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);
}

const departments = [
  "Road Maintenance",
  "Waste Management",
  "Water Supply",
  "Drainage Department",
  "Electrical",
  "Garden / Disaster Response",
];
const departmentCount = db.prepare("SELECT COUNT(*) AS total FROM departments").get() as { total: number };
if (departmentCount.total === 0) {
  const insertDepartment = db.prepare("INSERT INTO departments (id, payload, created_at, updated_at) VALUES (?, ?, ?, ?)");
  const now = new Date().toISOString();
  for (const name of departments) {
    const id = randomUUID();
    insertDepartment.run(id, JSON.stringify({ id, name, created_at: now, updated_at: now }), now, now);
  }
}

function assertTable(table: string): asserts table is LocalTable {
  if (!(LOCAL_TABLES as readonly string[]).includes(table)) throw new Error("Unknown local data table.");
}

function rows(table: LocalTable): LocalRow[] {
  const result = db.prepare(`SELECT payload FROM "${table}"`).all() as { payload: string }[];
  return result.map((entry) => JSON.parse(entry.payload) as LocalRow);
}

function write(table: LocalTable, row: LocalRow) {
  db.prepare(`INSERT INTO "${table}" (id, payload, created_at, updated_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`)
    .run(row.id, JSON.stringify(row), row.created_at, row.updated_at);
}

function distanceMeters(lat1: number, lng1: number, lat2: number, lng2: number) {
  const radians = (value: number) => (value * Math.PI) / 180;
  const dLat = radians(lat2 - lat1);
  const dLng = radians(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(radians(lat1)) * Math.cos(radians(lat2)) * Math.sin(dLng / 2) ** 2;
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function complaintTextSimilarity(left: string, right: string) {
  const stopWords = new Set(["the", "and", "for", "near", "with", "from", "there", "this", "that", "issue", "problem"]);
  const terms = (value: string) => new Set(value.toLowerCase().match(/[a-z0-9]+/g)?.filter((word) => word.length > 2 && !stopWords.has(word)) ?? []);
  const a = terms(left);
  const b = terms(right);
  if (!a.size || !b.size) return 0;
  return [...a].filter((word) => b.has(word)).length / new Set([...a, ...b]).size;
}

function storedComplaintImageFingerprint(complaintId: string) {
  const fingerprint = db.prepare("SELECT contents FROM local_files WHERE path = ?");
  for (const image of rows("complaint_images").filter((entry) => entry.complaint_id === complaintId && entry.kind === "BEFORE")) {
    const file = fingerprint.get(image.image_url) as { contents: Uint8Array } | undefined;
    if (file?.contents) return createHash("sha256").update(file.contents).digest("hex");
  }
  return "";
}

function decorate(table: LocalTable, row: Record<string, any>): LocalRow {
  const now = new Date().toISOString();
  const id = String(row.id ?? randomUUID());
  const count = table === "complaints" ? rows("complaints").length + 1 : 0;
  return {
    ...row,
    id,
    ...(table === "complaints" && row.support_count == null ? { support_count: 0 } : {}),
    ...(table === "notifications" && row.is_read == null ? { is_read: false } : {}),
    ...(table === "complaints" && !row.display_id
      ? { display_id: `CP-${new Date().getFullYear()}-${String(count).padStart(5, "0")}` }
      : {}),
    created_at: row.created_at ?? now,
    updated_at: now,
  } as LocalRow;
}

export function listLocalRecords(input: {
  table: string;
  filters?: LocalFilter[];
  orderBy?: string;
  ascending?: boolean;
  limit?: number;
  include?: string[];
}) {
  assertTable(input.table);
  let result = rows(input.table).filter((row) =>
    (input.filters ?? []).every((filter) =>
      filter.op === "eq" ? row[filter.column] === filter.value : row[filter.column] !== filter.value,
    ),
  );
  if (input.table === "complaints") {
    const history = rows("status_history");
    result = result.map((complaint) => ({
      ...complaint,
      reopen_count: history.filter((entry) => entry.complaint_id === complaint.id && entry.status === "REOPENED").length,
    }));
  }
  if (input.orderBy) {
    const key = input.orderBy;
    result.sort((a, b) => {
      const left = a[key] ?? "";
      const right = b[key] ?? "";
      const order = typeof left === "number" && typeof right === "number"
        ? left - right
        : String(left).localeCompare(String(right));
      return input.ascending === false ? -order : order;
    });
  }
  if (input.limit != null) result = result.slice(0, Math.max(0, input.limit));
  for (const relation of input.include ?? []) {
    if (relation === "complaints") {
      result = result.map((row) => ({
        ...row,
        complaints: rows("complaints").find((complaint) => complaint.id === row.complaint_id) ?? null,
      }));
    } else if (LOCAL_TABLES.includes(relation as LocalTable)) {
      const related = rows(relation as LocalTable);
      result = result.map((row) => ({
        ...row,
        [relation]: related.filter((item) => item.complaint_id === row.id),
      }));
    }
  }
  return result;
}

export function insertLocalRecord(tableName: string, values: Record<string, any> | Record<string, any>[]) {
  assertTable(tableName);
  const table = tableName;
  const inputRows = Array.isArray(values) ? values : [values];
  let saved: LocalRow[] = [];
  const insertMany = db.prepare(`INSERT INTO "${table}" (id, payload, created_at, updated_at) VALUES (?, ?, ?, ?)`);
  db.exec("BEGIN IMMEDIATE");
  try {
    if (table === "complaints") {
      const existingComplaints = rows("complaints").filter((item) => item.status !== "RESOLVED");
      for (const [candidateIndex, candidate] of inputRows.entries()) {
        const duplicate = [...existingComplaints, ...inputRows.filter((_, index) => index !== candidateIndex)].find((item) => {
          if (!Number.isFinite(Number(item.latitude)) || !Number.isFinite(Number(item.longitude)) ||
              !Number.isFinite(Number(candidate.latitude)) || !Number.isFinite(Number(candidate.longitude))) return false;
          const distance = distanceMeters(Number(candidate.latitude), Number(candidate.longitude), Number(item.latitude), Number(item.longitude));
          if (distance > 150) return false;
          const sameImage = Boolean(candidate.image_fingerprint) &&
            (candidate.image_fingerprint === item.image_fingerprint || candidate.image_fingerprint === storedComplaintImageFingerprint(item.id));
          const similarity = complaintTextSimilarity(
            `${candidate.title ?? ""} ${candidate.description ?? ""}`,
            `${item.title ?? ""} ${item.description ?? ""}`,
          );
          return sameImage || (item.category === candidate.category && similarity >= 0.6) || similarity >= 0.9 || similarity >= 0.75 && distance <= 50;
        });
        if (duplicate) throw new Error(`DUPLICATE_COMPLAINT:${duplicate.id}`);
      }
    }
    if (table === "community_support") {
      const existingSupport = rows("community_support");
      const seen = new Set<string>();
      for (const row of inputRows) {
        const key = `${row.complaint_id}:${row.user_id}`;
        if (seen.has(key) || existingSupport.some((item) => item.complaint_id === row.complaint_id && item.user_id === row.user_id)) {
          throw new Error("You already support this report.");
        }
        seen.add(key);
      }
    }
    saved = inputRows.map((entry) => decorate(table, entry));
    for (const row of saved) insertMany.run(row.id, JSON.stringify(row), row.created_at, row.updated_at);
    if (table === "community_support") {
      for (const row of saved) {
        const complaint = rows("complaints").find((item) => item.id === row.complaint_id);
        if (complaint) write("complaints", { ...complaint, support_count: Number(complaint.support_count ?? 0) + 1, updated_at: new Date().toISOString() });
      }
    }
    if (table === "complaints") {
      const insertHistory = db.prepare("INSERT INTO status_history (id, payload, created_at, updated_at) VALUES (?, ?, ?, ?)");
      const insertEscalation = db.prepare("INSERT INTO escalations (id, payload, created_at, updated_at) VALUES (?, ?, ?, ?)");
      for (const row of saved) {
        const history = decorate("status_history", {
          complaint_id: row.id,
          status: row.status ?? "SUBMITTED",
          note: "Report submitted",
        });
        insertHistory.run(history.id, JSON.stringify(history), history.created_at, history.updated_at);
        if (row.is_emergency) {
          const escalation = decorate("escalations", {
            complaint_id: row.id,
            reason: "EMERGENCY",
            detail: "Flagged for urgent municipal review.",
          });
          insertEscalation.run(escalation.id, JSON.stringify(escalation), escalation.created_at, escalation.updated_at);
        }
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return Array.isArray(values) ? saved : saved[0];
}

export function updateLocalRecords(input: {
  table: string;
  filters?: LocalFilter[];
  values: Record<string, any>;
}) {
  assertTable(input.table);
  const changed = rows(input.table).filter((row) =>
    (input.filters ?? []).every((filter) =>
      filter.op === "eq" ? row[filter.column] === filter.value : row[filter.column] !== filter.value,
    ),
  );
  const updateHistory = db.prepare("INSERT INTO status_history (id, payload, created_at, updated_at) VALUES (?, ?, ?, ?)");
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const oldRow of changed) {
      const next = { ...oldRow, ...input.values, id: oldRow.id, updated_at: new Date().toISOString() } as LocalRow;
      write(input.table, next);
      if (input.table === "complaints" && input.values.status && input.values.status !== oldRow.status) {
        const history = decorate("status_history", {
          complaint_id: oldRow.id,
          status: input.values.status,
          note: input.values.status_note ?? `Status changed to ${input.values.status}`,
        });
        updateHistory.run(history.id, JSON.stringify(history), history.created_at, history.updated_at);
      }
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return changed.length;
}

export function deleteLocalRecords(tableName: string, filters: LocalFilter[]) {
  assertTable(tableName);
  const table = tableName;
  const matches = rows(table).filter((row) => filters.every((filter) =>
    filter.op === "eq" ? row[filter.column] === filter.value : row[filter.column] !== filter.value,
  ));
  const remove = db.prepare(`DELETE FROM "${table}" WHERE id = ?`);
  for (const row of matches) {
    remove.run(row.id);
    if (table === "community_support") {
      const complaint = rows("complaints").find((item) => item.id === row.complaint_id);
      if (complaint) write("complaints", { ...complaint, support_count: Math.max(0, Number(complaint.support_count ?? 0) - 1), updated_at: new Date().toISOString() });
    }
  }
  return matches.length;
}

export function localRewardAction(action: "award" | "summary" | "redeem", input: Record<string, any>) {
  const userId = String(input.user_id ?? "demo-citizen");
  const history = rows("civic_point_history").filter((row) => row.user_id === userId);
  if (action === "summary") {
    const month = new Date().toISOString().slice(0, 7);
    const balance = history.reduce((total, row) => total + Number(row.points ?? 0), 0);
    const monthly = history.filter((row) => row.created_at.startsWith(month) && row.points > 0)
      .reduce((total, row) => total + Number(row.points), 0);
    return {
      points: balance,
      monthly_earned: monthly,
      history: [...history].sort((a, b) => b.created_at.localeCompare(a.created_at)),
      redemptions: rows("reward_redemptions").filter((row) => row.user_id === userId),
    };
  }
  if (action === "award") {
    const duplicate = history.some((row) => row.action === input.action && row.complaint_id === input.complaint_id);
    const points = input.action === "VALID_COMPLAINT" ? 20 : input.action === "GENUINE_SUPPORT" ? 5 : 10;
    const monthEarned = history.filter((row) => row.created_at.startsWith(new Date().toISOString().slice(0, 7)) && row.points > 0)
      .reduce((total, row) => total + Number(row.points), 0);
    if (duplicate || monthEarned >= 100) return { awarded: 0 };
    insertLocalRecord("civic_point_history", {
      user_id: userId,
      action: input.action,
      complaint_id: input.complaint_id,
      points: Math.min(points, 100 - monthEarned),
      description: input.action.replaceAll("_", " ").toLowerCase(),
    });
    return { awarded: Math.min(points, 100 - monthEarned) };
  }
  const balance = history.reduce((total, row) => total + Number(row.points ?? 0), 0);
  const cost = Number(input.points_cost ?? 0);
  if (cost > balance) throw new Error("Not enough CivicPoints for this reward.");
  const redemption = insertLocalRecord("reward_redemptions", {
    user_id: userId,
    reward_name: input.reward_name,
    points_cost: cost,
    confirmation_code: `CIV-${randomUUID().slice(0, 8).toUpperCase()}`,
  });
  insertLocalRecord("civic_point_history", {
    user_id: userId,
    action: "REDEMPTION",
    points: -cost,
    description: `Redeemed ${input.reward_name}`,
  });
  return redemption;
}

export function saveLocalFile(bucket: string, userId: string, dataUrl: string) {
  if (!["complaint-images", "resolution-evidence", "voice-notes"].includes(bucket)) {
    throw new Error("Unsupported local evidence type.");
  }
  const match = dataUrl.match(/^data:(.+?);base64,(.+)$/);
  if (!match?.[1] || !match[2]) throw new Error("Could not decode the uploaded file.");
  const extension = bucket === "voice-notes" ? "webm" : match[1] === "image/png" ? "png" : "jpg";
  const path = `${bucket}/${userId}/${randomUUID()}.${extension}`;
  db.prepare("INSERT INTO local_files (path, mime_type, contents, created_at) VALUES (?, ?, ?, ?)")
    .run(path, match[1], Buffer.from(match[2], "base64"), new Date().toISOString());
  return path;
}

export function readLocalFile(path: string) {
  const row = db.prepare("SELECT mime_type, contents FROM local_files WHERE path = ?").get(path) as
    | { mime_type: string; contents: Uint8Array }
    | undefined;
  if (!row) return null;
  const encoded = Buffer.from(row.contents).toString("base64");
  return `data:${row.mime_type};base64,${encoded}`;
}
