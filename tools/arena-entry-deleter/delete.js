/* Arena entry deleter — GitHub Actions version
 * (.github/workflows/delete-arena-entries.yml, workflow_dispatch).
 *
 * Reads:
 *   ROUND_ID              — e.g. c-2026-10-06
 *   USERNAMES_B64         — base64 of JSON.stringify({ usernames: [...] })
 *   SERVICE_ACCOUNT_JSON  — repo secret (Firebase service account JSON)
 *
 * Blind model (2026-12-15): the entry id is random, so author -> entry
 * resolves through the entrants/{uid} marker first, then a _private
 * collection-group lookup by authorUid, then the legacy entries/{uid}
 * doc. Deletes the entry, its _private/data, its votes, and the marker
 * — deleting the marker is what lets the author enter again.
 */
"use strict";

const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore } = require("firebase-admin/firestore");

async function resolveEntryIds(db, roundId, uid) {
  const roundRef = db.collection("arenaRounds").doc(roundId);
  const ids = new Set();
  const markerSnap = await roundRef.collection("entrants").doc(uid).get();
  if (markerSnap.exists && (markerSnap.data() || {}).entryId) {
    ids.add(markerSnap.data().entryId);
  }
  if (!ids.size) {
    const privSnap = await db.collectionGroup("_private")
      .where("authorUid", "==", uid).get();
    privSnap.forEach((doc) => {
      const entryRef = doc.ref.parent && doc.ref.parent.parent;
      const ownerRound = entryRef && entryRef.parent && entryRef.parent.parent;
      if (entryRef && ownerRound && ownerRound.id === roundId) ids.add(entryRef.id);
    });
  }
  if (!ids.size) {
    const legacySnap = await roundRef.collection("entries").doc(uid).get();
    if (legacySnap.exists) ids.add(uid);
  }
  return [...ids];
}

async function deleteEntry(db, roundId, uid, entryId) {
  const roundRef = db.collection("arenaRounds").doc(roundId);
  const entryRef = roundRef.collection("entries").doc(entryId);
  const votesSnap = await entryRef.collection("votes").get();
  const batch = db.batch();
  votesSnap.forEach((v) => batch.delete(v.ref));
  batch.delete(entryRef.collection("_private").doc("data"));
  batch.delete(entryRef);
  batch.delete(roundRef.collection("entrants").doc(uid));
  await batch.commit();
  return votesSnap.size;
}

async function main() {
  const roundId = process.env.ROUND_ID;
  const sa = process.env.SERVICE_ACCOUNT_JSON;
  if (!roundId || !process.env.USERNAMES_B64 || !sa) {
    console.error("Missing ROUND_ID, USERNAMES_B64, or SERVICE_ACCOUNT_JSON.");
    process.exit(1);
  }
  const { usernames } = JSON.parse(
    Buffer.from(process.env.USERNAMES_B64, "base64").toString("utf8"));
  initializeApp({ credential: cert(JSON.parse(sa)) });
  const db = getFirestore();

  const usersSnap = await db.collection("users").get();
  const uidByUsername = {};
  usersSnap.forEach((doc) => {
    const d = doc.data() || {};
    if (d.username && usernames.includes(d.username)) uidByUsername[d.username] = doc.id;
    if (d.displayName && usernames.includes(d.displayName)) uidByUsername[d.displayName] = doc.id;
  });

  for (const username of usernames) {
    const uid = uidByUsername[username];
    if (!uid) { console.log("No UID for " + username); continue; }
    const entryIds = await resolveEntryIds(db, roundId, uid);
    if (!entryIds.length) {
      console.log("No entry in " + roundId + " for " + username);
      continue;
    }
    for (const entryId of entryIds) {
      const votes = await deleteEntry(db, roundId, uid, entryId);
      console.log(`Deleted entry ${entryId} for ${username} (${votes} votes + _private + marker)`);
    }
  }
  console.log("Done");
}

if (require.main === module) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}

module.exports = { resolveEntryIds, deleteEntry };
