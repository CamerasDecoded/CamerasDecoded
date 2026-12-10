/* Cohort closer — pure logic (no Firestore, no network).
 *
 * Extracted so it can be unit-tested without credentials.
 * The rule, per build spec §3: a class ends at classEndsAt, and students
 * keep access for a 24h grace window after that instant. The cohort is
 * expired exactly when now >= classEndsAt + 24h — not a millisecond before.
 */
"use strict";

const GRACE_MS = 24 * 3600 * 1000; // 24h grace window after classEndsAt
const ARCHIVE_MS = 30 * 24 * 3600 * 1000; // 30d read-only archive after class end

/**
 * End of the grace window for a class end, as epoch ms.
 * @param {number|null} classEndsAtMs class end, epoch ms (null = no end scheduled)
 * @returns {number|null} classEndsAt + 24h, or null when no end is scheduled
 */
function graceEndsAtMs(classEndsAtMs) {
  if (classEndsAtMs == null) return null;
  return Number(classEndsAtMs) + GRACE_MS;
}

/**
 * Whether a cohort is expired at the given instant.
 * @param {number|null} classEndsAtMs class end, epoch ms (null = no end scheduled)
 * @param {number} nowMs run time, epoch ms
 * @returns {boolean} true exactly when classEndsAt != null AND nowMs >= classEndsAt + 24h
 */
function isExpired(classEndsAtMs, nowMs) {
  if (classEndsAtMs == null) return false;
  return Number(nowMs) >= Number(classEndsAtMs) + GRACE_MS;
}

/**
 * Whether an archived room is due for deletion at the given instant.
 * The 30-day timer runs from the class end stored ON THE GROUP DOC
 * (classEndedAt, stamped at archive time) — the instructor's
 * classEndsAt is cleared at archive, so it cannot drive the timer.
 * @param {number|null} classEndedAtMs class end stamped on the group doc
 * @param {number} nowMs run time, epoch ms
 * @returns {boolean} true exactly when nowMs >= classEndedAt + 30d
 */
function isPurgeDue(classEndedAtMs, nowMs) {
  if (classEndedAtMs == null) return false;
  return Number(nowMs) >= Number(classEndedAtMs) + ARCHIVE_MS;
}

module.exports = { GRACE_MS, ARCHIVE_MS, isExpired, graceEndsAtMs, isPurgeDue };
