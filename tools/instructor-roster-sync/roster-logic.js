/* Instructor roster sync — pure logic (no Firestore, no network).
 *
 * Extracted so it can be unit-tested without credentials. The job
 * (sync.js) reads each linked student's private records server-side
 * and this module decides exactly what lands in the instructor-visible
 * summary doc — and nothing else.
 *
 * ALLOW-LIST (owner decision, Dec 10, 2026): name + progress + badges
 * + last active only. NO email, NO tier/payment info, NO per-student
 * AI-usage detail (class total only), NO contact details. Anything
 * not named below is dropped, even when the source doc carries it.
 *
 * Progress sources — verified against the code on origin/main
 * @ 1932824b (Dec 10, 2026), NOT assumed:
 *   users/{sid}            totalPoints (incremented by challenge,
 *                          play, quiz-full, field-manual, darkroom-
 *                          learn, camera-select, operator-dashboard
 *                          lesson preview), lastActive (server
 *                          Timestamp stamped on sign-in by
 *                          scripts/auth.js + scripts/firebase-init.js),
 *                          aiUsage.{total,prompt,snapshot,ideas,...}
 *                          (written by ai-workbench recordUsage),
 *                          displayName / username.
 *                          NOT sourced: `points` (no writer anywhere),
 *                          `modulesCompleted` / `completedModules`
 *                          (no writer anywhere), `courses` (no writer
 *                          anywhere), `assignmentsGraded` (no writer
 *                          anywhere), `badgesEarned` (created [] at
 *                          signup, never appended to anywhere).
 *   guideProgress/{sid}    Field Manual live shape (field-manual.html
 *                          saveProgress): completedLessons[],
 *                          quizBest{}, lastLesson.
 *   guideProgress/{sid}/chapters/{ch}
 *                          Legacy guide shape (guide-progress.js,
 *                          used by guide-chapter.html): completed bool.
 *   users/{sid}/learningProgress/camera-select
 *                          lessons.{slug} = {score, xp, perfect, at}
 *                          (camera-select-lesson.js bankXp).
 *   userJourney/{sid}/levels/{level}
 *                          completedSteps[] (operator-dashboard.js
 *                          lesson preview).
 *   certificates           Top-level collection, where userId == sid:
 *                          chapterTitle + completionDate
 *                          (certificate-generator.js).
 *   examCertificates       Top-level, {uid}_{trackId} docs, where
 *                          uid == sid AND status == 'issued':
 *                          examTitle + createdAt. NOTE: these docs
 *                          carry an `email` field — it is NEVER copied.
 *                          (exam-certificates.js).
 */
"use strict";

const DAY_MS = 24 * 3600 * 1000;
const ACTIVE_WINDOW_MS = 30 * DAY_MS; // "active student" = seen in the last 30 days
const MAX_BADGES_PER_STUDENT = 50;

/** Epoch ms from a Firestore Timestamp, Date, number, or ISO string; null when unreadable. */
function toMs(value) {
  if (value == null) return null;
  if (typeof value.toMillis === "function") {
    try { const n = value.toMillis(); return Number.isFinite(n) ? n : null; } catch (e) { return null; }
  }
  if (value instanceof Date) { const n = value.getTime(); return Number.isFinite(n) ? n : null; }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") { const n = Date.parse(value); return Number.isFinite(n) ? n : null; }
  if (typeof value === "object" && typeof value.seconds === "number") return value.seconds * 1000;
  return null;
}

/** Finite number or 0. */
function toNum(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

/** Trimmed string or "" — never passes through objects/arrays. */
function toStr(value) {
  return typeof value === "string" ? value.trim() : "";
}

/** True when the link doc is a live enrollment. */
function isActiveLink(link) {
  return !!link && link.status === "active";
}

/** True when lastActiveMs falls on the same UTC calendar day as nowMs. */
function isActiveToday(lastActiveMs, nowMs) {
  if (lastActiveMs == null) return false;
  return Math.floor(lastActiveMs / DAY_MS) === Math.floor(nowMs / DAY_MS);
}

/** True when lastActiveMs is within the last 30 days. */
function isActive30d(lastActiveMs, nowMs) {
  if (lastActiveMs == null) return false;
  return nowMs - lastActiveMs <= ACTIVE_WINDOW_MS && lastActiveMs <= nowMs;
}

/**
 * One student's roster entry — the ONLY student-shaped data the
 * instructor ever sees. Every field here is on the allow-list;
 * email / tier / payment / contact fields are never read into it,
 * even when the source docs carry them.
 *
 * @param {object} src raw sources, all plain data (no Firestore):
 *   link {studentUid, enrolledAt, via},
 *   user users/{sid} data (may be null),
 *   publicProfile publicProfiles/{sid} data (may be null),
 *   guideDoc guideProgress/{sid} data (may be null),
 *   guideChapters array of chapter docs {completed},
 *   csLessons map lessons.{slug} from learningProgress/camera-select,
 *   journeyLevels array of level docs {completedSteps},
 *   certificates array of {chapterTitle, completionDate},
 *   examCertificates array of {examTitle, createdAt, status}
 * @returns {object|null} entry, or null when the student has no users
 *   doc at all (nothing to name them by — the job skips them and
 *   counts the skip; the link itself is untouched).
 */
function buildStudentEntry(src) {
  const link = src.link || {};
  const user = src.user || null;
  if (!user) return null;

  const profile = src.publicProfile || {};
  const name = toStr(user.displayName) || toStr(user.username)
    || toStr(profile.displayName) || toStr(profile.username)
    || String(link.studentUid || "").slice(0, 8) || "Student";

  const guideDoc = src.guideDoc || {};
  const lessonsCompleted = Array.isArray(guideDoc.completedLessons)
    ? guideDoc.completedLessons.length : 0;
  const chaptersCompleted = Array.isArray(src.guideChapters)
    ? src.guideChapters.filter((c) => c && c.completed === true).length : 0;
  const csLessons = (src.csLessons && typeof src.csLessons === "object") ? src.csLessons : {};
  const cameraSelectLessons = Object.keys(csLessons).length;
  const journeySteps = Array.isArray(src.journeyLevels)
    ? src.journeyLevels.reduce((n, lv) => n + (Array.isArray(lv && lv.completedSteps) ? lv.completedSteps.length : 0), 0)
    : 0;

  // Badges: chapter certificates + issued exam certificates, newest
  // first, capped. Titles + earned date only — never the cert code,
  // never the exam doc's email, never a selfie path.
  const badges = [];
  for (const c of (Array.isArray(src.certificates) ? src.certificates : [])) {
    const title = toStr(c && c.chapterTitle);
    if (!title) continue;
    badges.push({ title, earnedAtMs: toMs(c.completionDate) });
  }
  for (const c of (Array.isArray(src.examCertificates) ? src.examCertificates : [])) {
    if (!c || c.status !== "issued") continue;
    const title = toStr(c.examTitle);
    if (!title) continue;
    badges.push({ title, earnedAtMs: toMs(c.createdAt) });
  }
  badges.sort((a, b) => (b.earnedAtMs || 0) - (a.earnedAtMs || 0));
  const capped = badges.slice(0, MAX_BADGES_PER_STUDENT);

  // Last active: the sign-in Timestamp. Day-key stamps
  // (lastActivityDate etc.) are the same signal in string form and
  // add nothing once the Timestamp is read.
  const lastActiveMs = toMs(user.lastActive);

  return {
    studentUid: String(link.studentUid || ""),
    // 2-CLASS (2026-12-10): the link's class — 'main' when the link
    // predates classes. The dashboard groups its per-class student
    // lists on this field; the digest reads across both classes.
    classId: link.classId === "second" ? "second" : "main",
    name,
    enrolledAtMs: toMs(link.enrolledAt),
    via: toStr(link.via),
    points: toNum(user.totalPoints),
    lessonsCompleted,
    chaptersCompleted,
    cameraSelectLessons,
    journeySteps,
    badges: capped,
    badgeCount: badges.length,
    lastActiveMs,
    activeToday: false, // filled in by buildRosterDoc (needs run time)
  };
}

/**
 * Class-level AI-usage totals, summed server-side from the students'
 * users docs. Per-student AI detail is NEVER stored (D16 limit) —
 * this aggregate is the only AI shape that reaches the roster doc,
 * and it is computed here from raw user docs, never via an entry.
 * Tools are the ai-workbench counters (ai-workbench.html
 * recordUsage); `critique` is not a real counter and is not summed.
 * @param {Array<object>} users raw users/{sid} data
 * @returns {{total:number,prompt:number,snapshot:number,ideas:number,image:number,planner:number,challenge:number,path:number,proposal:number}}
 */
function sumAiUsage(users) {
  const totals = { total: 0, prompt: 0, snapshot: 0, ideas: 0, image: 0, planner: 0, challenge: 0, path: 0, proposal: 0 };
  for (const u of (users || [])) {
    const ai = (u && u.aiUsage && typeof u.aiUsage === "object") ? u.aiUsage : {};
    for (const k of Object.keys(totals)) totals[k] += toNum(ai[k]);
  }
  return totals;
}

/**
 * The full roster doc for one instructor, from that instructor's
 * student entries. Full recompute: the doc is overwritten every run,
 * so released students drop out naturally. Aggregates are class
 * totals only — per-student AI usage never appears (D16 limit).
 *
 * @param {string} instructorUid
 * @param {Array<object>} entries buildStudentEntry results (nulls removed)
 * @param {object} aiUsageTotals sumAiUsage() over the same students' users docs
 * @param {number} nowMs run time, epoch ms
 * @returns {object} the instructorRosters/{instructorUid} doc body
 *   (updatedAt is a server Timestamp, stamped by sync.js)
 */
function buildRosterDoc(instructorUid, entries, aiUsageTotals, nowMs) {
  const students = entries.map((e) => ({
    ...e,
    activeToday: isActiveToday(e.lastActiveMs, nowMs),
  }));
  // Newest enrollment first, matching the dashboard table order.
  students.sort((a, b) => (b.enrolledAtMs || 0) - (a.enrolledAtMs || 0));

  let activeToday = 0, activeStudents = 0;
  let points = 0, lessonsCompleted = 0, chaptersCompleted = 0;
  let cameraSelectLessons = 0, journeySteps = 0, badgeTotal = 0;
  let studentsWithBadges = 0;
  let topPerformer = null;

  for (const s of students) {
    if (s.activeToday) activeToday++;
    if (isActive30d(s.lastActiveMs, nowMs)) activeStudents++;
    points += s.points;
    lessonsCompleted += s.lessonsCompleted;
    chaptersCompleted += s.chaptersCompleted;
    cameraSelectLessons += s.cameraSelectLessons;
    journeySteps += s.journeySteps;
    badgeTotal += s.badgeCount;
    if (s.badgeCount > 0) studentsWithBadges++;
    if (!topPerformer || s.points > topPerformer.points) {
      topPerformer = { name: s.name, points: s.points };
    }
  }

  return {
    instructorUid,
    generatedAtMs: nowMs,
    totalStudents: students.length,
    activeStudents,
    activeToday,
    avgEngagement: students.length > 0 ? Math.round((activeToday / students.length) * 100) : 0,
    totals: {
      points,
      lessonsCompleted,
      chaptersCompleted,
      cameraSelectLessons,
      journeySteps,
      badges: badgeTotal,
      aiUsage: aiUsageTotals || sumAiUsage([]),
    },
    topPerformer,
    studentsWithBadges,
    students,
  };
}

module.exports = {
  DAY_MS,
  ACTIVE_WINDOW_MS,
  MAX_BADGES_PER_STUDENT,
  toMs,
  toNum,
  toStr,
  isActiveLink,
  isActiveToday,
  isActive30d,
  sumAiUsage,
  buildStudentEntry,
  buildRosterDoc,
};
