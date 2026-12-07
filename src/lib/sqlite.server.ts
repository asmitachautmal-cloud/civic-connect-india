import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash, randomInt, randomUUID, timingSafeEqual } from "node:crypto";
import { normalizeMobileNumber } from "@/lib/civic";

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
db.exec("CREATE TABLE IF NOT EXISTS closure_otps (complaint_id TEXT PRIMARY KEY, code_hash TEXT NOT NULL, expires_at TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, last_sent_at TEXT NOT NULL, created_at TEXT NOT NULL)");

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
  if (input.table === "complaints") ensureFieldVisitEscalations();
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
    result = result.map(({ citizen_mobile: _citizenMobile, ...complaint }) => complaint as LocalRow);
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
      if (inputRows.some((row) => row.status === "AWAITING_CITIZEN_APPROVAL")) throw new Error("Use the citizen approval workflow to request closure OTP.");
      if (inputRows.some((row) => ["CLOSED", "RESOLVED"].includes(String(row.status ?? "").toUpperCase()))) throw new Error("Complaints can only be closed through citizen OTP verification.");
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
  if (input.table === "complaints" && ["CLOSED", "RESOLVED"].includes(String(input.values.status ?? "").toUpperCase())) throw new Error("Complaints can only be closed through citizen OTP verification.");
  if (input.table === "complaints" && input.values.status === "AWAITING_CITIZEN_APPROVAL") throw new Error("Only the secure citizen approval workflow can request OTP verification.");
  if (input.table === "complaints" && ("citizen_mobile" in input.values || "user_id" in input.values)) throw new Error("The registered citizen and mobile number cannot be changed here.");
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

function complaintById(complaintId: string) {
  return rows("complaints").find((row) => row.id === complaintId);
}

export async function requestCitizenApproval(input: { complaintId: string; authorityId: string }) {
  const complaint = complaintById(input.complaintId);
  if (!complaint) throw new Error("Complaint not found.");
  if (!["IN_PROGRESS", "AWAITING_CITIZEN_APPROVAL"].includes(complaint.status)) throw new Error("Only in-progress or awaiting complaints can request citizen approval.");
  const phone = normalizeMobileNumber(String(complaint.citizen_mobile ?? ""));
  if (!phone) throw new Error("This complaint has no valid registered mobile number. Enter a 10-digit Indian mobile number or a valid international number before requesting approval.");
  const evidence = rows("resolution_evidence").filter((row) => row.complaint_id === complaint.id);
  if (!evidence.length) throw new Error("Upload resolution evidence before requesting citizen approval.");
  const now = new Date();
  const previous = db.prepare("SELECT last_sent_at FROM closure_otps WHERE complaint_id = ?").get(complaint.id) as { last_sent_at: string } | undefined;
  if (previous && now.getTime() - new Date(previous.last_sent_at).getTime() < 60_000) throw new Error("Please wait one minute before requesting another OTP.");
  const otp = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const account = process.env["TWILIO_ACCOUNT_SID"];
  const token = process.env["TWILIO_AUTH_TOKEN"];
  const from = process.env["TWILIO_FROM_NUMBER"];
  const pepper = process.env["CIVICSYNC_OTP_PEPPER"];
  if (!account || !token || !from || !pepper || pepper === "replace_with_a_long_random_secret") throw new Error("Citizen approval SMS is not configured. Set TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM_NUMBER and a random CIVICSYNC_OTP_PEPPER on the server.");
  const body = new URLSearchParams({ To: phone, From: from, Body: `CivicPulse: OTP ${otp} confirms whether complaint ${complaint.display_id} is resolved. Share it with no one. Expires in 15 minutes.` });
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${account}/Messages.json`, {
    method: "POST", headers: { Authorization: `Basic ${Buffer.from(`${account}:${token}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" }, body,
  });
  if (!response.ok) {
    const providerError = await response.json().catch(() => ({})) as { code?: number | string };
    const code = providerError.code ? ` (Twilio error ${providerError.code})` : "";
    throw new Error(`SMS was not accepted${code}. Check the Twilio account, sender number, and whether this destination is verified for a trial account. The complaint remains open.`);
  }
  const created = now.toISOString();
  const hash = createHash("sha256").update(`${complaint.id}:${otp}:${pepper}`).digest("hex");
  db.prepare("INSERT INTO closure_otps (complaint_id, code_hash, expires_at, attempts, last_sent_at, created_at) VALUES (?, ?, ?, 0, ?, ?) ON CONFLICT(complaint_id) DO UPDATE SET code_hash=excluded.code_hash, expires_at=excluded.expires_at, attempts=0, last_sent_at=excluded.last_sent_at, created_at=excluded.created_at")
    .run(complaint.id, hash, new Date(now.getTime() + 15 * 60_000).toISOString(), created, created);
  const history = decorate("status_history", { complaint_id: complaint.id, status: "AWAITING_CITIZEN_APPROVAL", note: "Resolution evidence submitted; citizen approval requested by SMS." });
  db.exec("BEGIN IMMEDIATE");
  try {
    write("complaints", { ...complaint, status: "AWAITING_CITIZEN_APPROVAL", approval_requested_at: created, updated_at: created });
    db.prepare("INSERT INTO status_history (id,payload,created_at,updated_at) VALUES (?,?,?,?)").run(history.id, JSON.stringify(history), history.created_at, history.updated_at);
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
  return { ok: true };
}

export function verifyCitizenApproval(input: { complaintId: string; citizenId: string; otp: string }) {
  const complaint = complaintById(input.complaintId);
  if (!complaint || complaint.user_id !== input.citizenId) throw new Error("Only the reporting citizen can approve this complaint.");
  if (complaint.status !== "AWAITING_CITIZEN_APPROVAL") throw new Error("This complaint is not awaiting approval.");
  const entry = db.prepare("SELECT code_hash, expires_at, attempts FROM closure_otps WHERE complaint_id = ?").get(complaint.id) as { code_hash: string; expires_at: string; attempts: number } | undefined;
  if (!entry || new Date(entry.expires_at).getTime() < Date.now()) throw new Error("The OTP expired. Ask the authority to send a new one.");
  if (entry.attempts >= 5) throw new Error("Too many incorrect attempts. Ask the authority to send a new OTP.");
  const expected = Buffer.from(entry.code_hash, "hex");
  const actual = Buffer.from(createHash("sha256").update(`${complaint.id}:${input.otp}:${process.env["CIVICSYNC_OTP_PEPPER"] ?? ""}`).digest("hex"), "hex");
  if (!/^\d{6}$/.test(input.otp) || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    db.prepare("UPDATE closure_otps SET attempts = attempts + 1 WHERE complaint_id = ?").run(complaint.id);
    throw new Error("That OTP is incorrect.");
  }
  const now = new Date().toISOString();
  const history = decorate("status_history", { complaint_id: complaint.id, status: "CLOSED", note: "Citizen approved resolution using OTP." });
  const verification = decorate("citizen_verifications", { complaint_id: complaint.id, user_id: input.citizenId, is_verified: true, reason: "Citizen confirmed the fix by OTP" });
  db.exec("BEGIN IMMEDIATE");
  try {
    write("complaints", { ...complaint, status: "CLOSED", closed_at: now, updated_at: now });
    db.prepare("INSERT INTO status_history (id,payload,created_at,updated_at) VALUES (?,?,?,?)").run(history.id, JSON.stringify(history), history.created_at, history.updated_at);
    db.prepare("INSERT INTO citizen_verifications (id,payload,created_at,updated_at) VALUES (?,?,?,?)").run(verification.id, JSON.stringify(verification), verification.created_at, verification.updated_at);
    db.prepare("DELETE FROM closure_otps WHERE complaint_id = ?").run(complaint.id);
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
  return { ok: true };
}

export function rejectCitizenApproval(input: { complaintId: string; citizenId: string; reason: string }) {
  const complaint = complaintById(input.complaintId);
  if (!complaint || complaint.user_id !== input.citizenId) throw new Error("Only the reporting citizen can reject this resolution.");
  if (complaint.status !== "AWAITING_CITIZEN_APPROVAL") throw new Error("This complaint is not awaiting approval.");
  const now = new Date().toISOString();
  const history = decorate("status_history", { complaint_id: complaint.id, status: "IN_PROGRESS", note: `Citizen reports the issue is unresolved: ${input.reason.slice(0, 500)}` });
  const verification = decorate("citizen_verifications", { complaint_id: complaint.id, user_id: input.citizenId, is_verified: false, reason: "Citizen reported the issue persists", comment: input.reason.slice(0, 500) });
  db.exec("BEGIN IMMEDIATE");
  try {
    write("complaints", { ...complaint, status: "IN_PROGRESS", approval_requested_at: null, updated_at: now });
    db.prepare("INSERT INTO status_history (id,payload,created_at,updated_at) VALUES (?,?,?,?)").run(history.id, JSON.stringify(history), history.created_at, history.updated_at);
    db.prepare("INSERT INTO citizen_verifications (id,payload,created_at,updated_at) VALUES (?,?,?,?)").run(verification.id, JSON.stringify(verification), verification.created_at, verification.updated_at);
    db.prepare("DELETE FROM closure_otps WHERE complaint_id = ?").run(complaint.id);
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
  return { ok: true };
}

export function ensureFieldVisitEscalations() {
  const now = Date.now();
  const due = rows("complaints").filter((row) => row.status === "AWAITING_CITIZEN_APPROVAL" && row.approval_requested_at && now - new Date(row.approval_requested_at).getTime() >= 30 * 86400_000);
  const escalations = rows("escalations");
  for (const complaint of due) {
    if (escalations.some((entry) => entry.complaint_id === complaint.id && entry.reason === "FIELD_VISIT_REQUIRED")) continue;
    insertLocalRecord("escalations", { complaint_id: complaint.id, reason: "FIELD_VISIT_REQUIRED", detail: "No citizen OTP response within 30 days; designated officer field visit required. Complaint remains open until citizen OTP approval." });
  }
  return due.length;
}












