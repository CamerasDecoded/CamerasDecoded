/* Deletion requests report — GitHub Actions job (.github/workflows/deletion-requests-report.yml).
 *
 * Reads the pending account-deletion queue and publishes a tiny
 * machine-readable status file to the dedicated `watch-state` branch
 * (`deletion-requests.json`). The agent-side watcher diffs that file
 * and only wakes the owner when a NEW pending request appears —
 * no tokens burned on empty checks. Mirrors tools/pro-requests/report.js.
 *
 * Two doc shapes land in `deletionRequests` (see scripts/account-deletion.js
 * and delete-account.html):
 *   - source 'web':    { email, username, note, status, source, createdAt }
 *                      filed from the public page by someone who uninstalled.
 *   - source 'in-app': { uid, email, username, items[], status, source,
 *                      createdAt } — server-cleanup queue entries the
 *                      in-app flow files for Admin-SDK-only leftovers.
 *
 * NO PII in the snapshot (owner direction, Dec 4): email/username/uid
 * are NOT published — the status file lives on the `watch-state` branch
 * of a public repo. Records carry only {id, source, kind, createdAt}
 * (+ items[] queue-reasons for the server-cleanup kind — internal
 * codes, not PII). The owner pulls the requester's details from the
 * Firebase console by request id.
 *
 * Service-account pattern mirrors tools/pro-requests exactly:
 * FIREBASE_SERVICE_ACCOUNT repo secret -> firebase-admin. The Admin SDK
 * bypasses Firestore rules, so the admin-only read on deletionRequests
 * does not block this reader.
 *
 * Env:
 *   SERVICE_ACCOUNT_JSON — Firebase service-account JSON (repo secret
 *                          FIREBASE_SERVICE_ACCOUNT).
 *   GITHUB_TOKEN         — auto-provided in Actions (permissions:
 *                          contents: write).
 *   GITHUB_REPOSITORY    — auto-provided (owner/repo).
 *
 * Output file shape:
 *   { "generatedAt": "<ISO>", "pending": [ { "id": "...",
 *     "source": "web" | "in-app", "kind": "web-request" | "server-cleanup",
 *     "items": ["..."] | null, "createdAt": "<ISO or null>" } ] }
 * pending is sorted by createdAt ascending (nulls last).
 *
 * Failure behavior: if the Firestore read fails, exit non-zero WITHOUT
 * touching the status file — a stale file is honest, a wrong empty one
 * would fake "no requests".
 */
"use strict";

const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

const STATE_BRANCH = "watch-state";
const STATE_PATH = "deletion-requests.json";
const COMMIT_MESSAGE = "deletion-requests report";

const log = (...a) => console.log(new Date().toISOString(), ...a);

/* ---------- pure functions (unit-testable) ---------- */

/** Parse a Firestore Timestamp / Date / string into an ISO string or null. */
function toIso(ts) {
  try {
    if (ts && typeof ts.toDate === "function") {
      return ts.toDate().toISOString();
    } else if (ts instanceof Date) {
      return ts.toISOString();
    } else if (typeof ts === "string" && ts) {
      const t = new Date(ts);
      if (!Number.isNaN(t.getTime())) return t.toISOString();
    }
  } catch (e) { /* fall through */ }
  return null;
}

/** Shape one Firestore doc into the public record (both doc shapes). */
function shapeDoc(doc) {
  const d = (doc && typeof doc.data === "function" ? doc.data() : doc) || {};
  const id = (doc && doc.id) || d.id || null;
  const source = d.source != null ? String(d.source) : null;
  const kind =
    source === "web" ? "web-request" :
    source === "in-app" ? "server-cleanup" : "unknown";
  // NO PII: email/username/uid stay in Firestore only. The owner pulls
  // details from the Firebase console by request id.
  const items = Array.isArray(d.items) ? d.items.map((x) => String(x)) : null;
  const createdAt = toIso(d.createdAt);
  return { id, source, kind, items, createdAt };
}

/** Sort pending records oldest-first; records with no time go last. */
function sortPending(records) {
  return records.slice().sort((a, b) => {
    if (!a.createdAt && !b.createdAt) return 0;
    if (!a.createdAt) return 1;
    if (!b.createdAt) return -1;
    return a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0;
  });
}

/** Build the status-file body. */
function buildPayload(records) {
  return {
    generatedAt: new Date().toISOString(),
    pending: sortPending(records),
  };
}

/* ---------- GitHub Git Data API (REST contents endpoint) ---------- */

function ghFetchImpl() {
  if (typeof global.fetch === "function") return global.fetch.bind(global);
  throw new Error("no fetch implementation available");
}

async function ghJson(fetchImpl, token, method, url, body) {
  const res = await fetchImpl(url, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      Accept: "application/vnd.github+json",
      "Content-Type": "application/json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "deletion-requests-report",
    },
    body: body == null ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch (e) { /* ignore */ }
  return { status: res.status, json };
}

function repoApi(repo) {
  return "https://api.github.com/repos/" + repo;
}

/**
 * Ensure the state branch exists (create from main's tip when missing).
 * Returns { created: bool }.
 */
async function ensureBranch(fetchImpl, token, repo) {
  const base = repoApi(repo);
  const got = await ghJson(fetchImpl, token, "GET", base + "/git/ref/heads/" + STATE_BRANCH);
  if (got.status === 200) return { created: false };
  if (got.status !== 404) {
    throw new Error("branch lookup failed: " + got.status);
  }
  const mainRef = await ghJson(fetchImpl, token, "GET", base + "/git/ref/heads/main");
  if (mainRef.status !== 200 || !mainRef.json || !mainRef.json.object) {
    throw new Error("could not read main ref: " + mainRef.status);
  }
  const created = await ghJson(fetchImpl, token, "POST", base + "/git/refs", {
    ref: "refs/heads/" + STATE_BRANCH,
    sha: mainRef.json.object.sha,
  });
  if (created.status !== 201) {
    throw new Error("branch create failed: " + created.status);
  }
  log("created branch", STATE_BRANCH, "from main tip");
  return { created: true };
}

/** Write the status file on the state branch (create or update). */
async function writeStateFile(fetchImpl, token, repo, contentText) {
  const base = repoApi(repo);
  const encoded = encodeURIComponent(STATE_PATH);
  const current = await ghJson(
    fetchImpl, token, "GET",
    base + "/contents/" + encoded + "?ref=" + encodeURIComponent(STATE_BRANCH)
  );
  const body = {
    message: COMMIT_MESSAGE,
    content: Buffer.from(contentText, "utf8").toString("base64"),
    branch: STATE_BRANCH,
  };
  if (current.status === 200 && current.json && current.json.sha) {
    body.sha = current.json.sha;
    log("updating existing", STATE_PATH, "on", STATE_BRANCH);
  } else if (current.status === 404) {
    log("creating", STATE_PATH, "on", STATE_BRANCH);
  } else {
    throw new Error("state file lookup failed: " + current.status);
  }
  const put = await ghJson(fetchImpl, token, "PUT", base + "/contents/" + encoded, body);
  if (put.status !== 200 && put.status !== 201) {
    throw new Error("state file write failed: " + put.status);
  }
  log("state file written:", put.status);
}

/* ---------- main ---------- */

async function readPending(db) {
  const snap = await db
    .collection("deletionRequests")
    .where("status", "==", "pending")
    .get();
  const records = [];
  snap.forEach((doc) => {
    const r = shapeDoc(doc);
    if (r.id) records.push(r);
  });
  return records;
}

async function main() {
  const sa = process.env.SERVICE_ACCOUNT_JSON;
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!sa) { console.error("missing SERVICE_ACCOUNT_JSON"); process.exit(1); }
  if (!token) { console.error("missing GITHUB_TOKEN"); process.exit(1); }
  if (!repo) { console.error("missing GITHUB_REPOSITORY"); process.exit(1); }

  // Firestore read FIRST — any failure exits here, before the status
  // file is touched.
  let db;
  try {
    initializeApp({ credential: cert(JSON.parse(sa)) });
    db = getFirestore();
  } catch (e) {
    console.error("firebase init failed:", e && e.message);
    process.exit(1);
  }

  let records;
  try {
    records = await readPending(db);
  } catch (e) {
    console.error("Firestore read failed — status file left untouched:", e && e.message);
    process.exit(1);
  }
  log("pending deletion requests:", records.length);

  const payload = buildPayload(records);
  const fetchImpl = ghFetchImpl();
  await ensureBranch(fetchImpl, token, repo);
  await writeStateFile(fetchImpl, token, repo, JSON.stringify(payload, null, 2) + "\n");
  log("done");
}

if (require.main === module) {
  main().catch((e) => {
    console.error("fatal:", e && e.message);
    process.exit(1);
  });
}

/* Exported for local unit verification only. */
module.exports = { shapeDoc, sortPending, buildPayload, ensureBranch, writeStateFile };
