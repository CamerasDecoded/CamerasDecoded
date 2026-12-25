/* Missions Arena closer — GitHub Actions scheduled job (.github/workflows/arena-close.yml).
 *
 * The SINGLE WRITER for round state, Signal Scores, the hall of fame, and
 * the 24h image sweep. No Cloud Functions (Spark tier), no client-side close
 * path. Runs twice daily at 00:05 UTC (7:05 PM CDT: submissions close, voting
 * opens) and 04:05 UTC (11:05 PM CDT: voting closes, winner crowned).
 * Cron is UTC-only on GitHub; all round dates/IDs and phase times are
 * America/Chicago per user directive (votingAt 7 PM, closesAt 11 PM Chicago).
 *
 * Env:
 *   SERVICE_ACCOUNT_JSON — Firebase service-account JSON (repo secret
 *                          FIREBASE_SERVICE_ACCOUNT), same pattern as
 *                          tools/curriculum-uploader.
 *   HOF_RETENTION_DAYS   — mission-winner image retention; default 365.
 *
 * Each run, per lane (mission, challenge):
 *   1. Advance phases: open->voting (now >= votingAt), voting->closed (now >= closesAt).
 *   2. Close rounds entering closed: weighted tally, winner (ties -> earliest
 *      submittedAt), arenaScores updates, mission hall of fame, broadcasts.
 *   3. Open next rounds: challenge daily from arenaPrompts/{yyyy-MM-dd};
 *      mission on Mondays from the oldest unused arenaBriefQueue doc.
 *   4. 24h image sweep on entries whose parent round closed >24h ago
 *      (Cloudinary destroy for current entries; imgbb delete URL for legacy).
 *
 * Firestore names per spec §6 (+ hofExpiresAt on hall-of-fame docs).
 *
 * Blind judging (2026-12-15): entry ids are random; the author lives
 * only in entries/{entryId}/_private/data. This closer is the one place
 * identity is read back: scores, crew tallies, and the crown key off
 * _private.authorUid — never the entry id. At close it reveals each
 * entry (authorUid + authorName stamps) and writes the author's
 * users/{uid}/arenaHistory/{roundId} doc for the profile teaser.
 */
"use strict";

const { initializeApp, cert } = require("firebase-admin/app");
const { getFirestore, FieldValue, Timestamp } = require("firebase-admin/firestore");
const crypto = require("crypto");
const logic = require("./arena-logic");

const HOF_RETENTION_DAYS = Number(process.env.HOF_RETENTION_DAYS) || 365;

const BROADCAST_HREF = "/missions.html";
const OPEN_TTL_MS = 48 * 3600 * 1000;   // 48h for open/voting broadcasts
const RESULTS_TTL_MS = 7 * 24 * 3600 * 1000; // 7d for results broadcasts

const log = (...a) => console.log(new Date().toISOString(), ...a);
const loud = (...a) => console.log(new Date().toISOString(), "!!!", ...a);

/* ---------- date helpers (America/Chicago — user directive: Chicago for all) ---------- */

const CHICAGO_TZ = "America/Chicago";

function chicagoParts(date) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: CHICAGO_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t).value;
  return { y: +get("year"), m: +get("month"), d: +get("day") };
}

/** yyyy-MM-dd in America/Chicago (matches the client's ymdChicago). */
function ymd(date) {
  const { y, m, d } = chicagoParts(date);
  return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/** Offset of America/Chicago from UTC at the given instant, in ms. */
function chicagoOffsetMs(date) {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: CHICAGO_TZ,
    hour12: false,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const parts = fmt.formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t).value;
  const asUtc = Date.UTC(+get("year"), +get("month") - 1, +get("day"),
    (+get("hour")) % 24, +get("minute"), +get("second"));
  return asUtc - date.getTime();
}

/** Midnight in America/Chicago on the date's Chicago calendar day, as a UTC instant. */
function chicagoMidnight(date) {
  const { y, m, d } = chicagoParts(date);
  const guessUtc = Date.UTC(y, m - 1, d, 0, 0, 0);
  return new Date(guessUtc - chicagoOffsetMs(new Date(guessUtc)));
}

/** 0=Sunday..6=Saturday in America/Chicago. */
function chicagoWeekday(date) {
  const name = new Intl.DateTimeFormat("en-US", { timeZone: CHICAGO_TZ, weekday: "short" }).format(date);
  return { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[name];
}

/** ISO week number (1-53) for a Chicago calendar date. */
function isoWeek(date) {
  const { y, m, d } = chicagoParts(date);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  return Math.ceil(((dt - yearStart) / 86400000 + 1) / 7);
}

function missionRoundId(date) {
  const { y } = chicagoParts(date);
  const w = String(isoWeek(date)).padStart(2, "0");
  return `m-${y}-W${w}`;
}

/** "Operator #A3F9" style alias: 4-char base36 hash of the uid. */
function operatorAlias(uid) {
  let h = 0;
  for (let i = 0; i < uid.length; i++) h = (h * 31 + uid.charCodeAt(i)) >>> 0;
  return "Operator #" + h.toString(36).toUpperCase().padStart(4, "0").slice(-4);
}

/* ---------- broadcasts (shape matches admin-dashboard.html writer) ---------- */

async function broadcast(db, { title, body, ttlMs }) {
  const doc = {
    title,
    body,
    href: BROADCAST_HREF,
    audience: "all", // the arena is free for everyone
    createdAt: FieldValue.serverTimestamp(),
  };
  if (ttlMs) doc.expiresAt = Timestamp.fromDate(new Date(Date.now() + ttlMs));
  await db.collection("broadcasts").add(doc);
  log("broadcast sent:", JSON.stringify(title));
}

/* ---------- phase 1: advance phases ---------- */

async function advancePhases(db, nowMs) {
  // "daily" is the legacy label older round openers wrote on challenge
  // rounds; treat it as challenge so a mislabeled round still advances.
  for (const lane of ["challenge", "mission", "daily"]) {
    const col = db.collection("arenaRounds");
    // open -> voting
    const toVote = await col
      .where("lane", "==", lane)
      .where("state", "==", "open")
      .get();
    for (const d of toVote.docs) {
      const r = d.data() || {};
      const votingMs = r.votingAt && r.votingAt.toMillis ? r.votingAt.toMillis() : null;
      const closesMs = r.closesAt && r.closesAt.toMillis ? r.closesAt.toMillis() : null;
      if (votingMs == null || closesMs == null) {
        loud(`round ${d.id} missing votingAt/closesAt — skipped`);
        continue;
      }
      if (closesMs <= nowMs) continue; // handled by the close step (may jump straight to closed)
      if (votingMs <= nowMs) {
        // Stamp the real entry count at the flip: the feed drop card
        // reads round.entryCount, which otherwise sits at 0 all round.
        const entriesSnap = await d.ref.collection("entries").get();
        await d.ref.update({ state: "voting", entryCount: entriesSnap.size });
        log(`round ${d.id}: open -> voting (${entriesSnap.size} entries)`);
        if (lane === "mission") {
          await broadcast(db, {
            title: "Mission voting is open",
            body: "Blind voting is live — 48 hours to crown the frame.",
            ttlMs: OPEN_TTL_MS,
          });
        }
      }
    }
  }
}

/* ---------- phase 2: close rounds ---------- */

async function loadRoundDetail(db, roundRef) {
  const entriesSnap = await roundRef.collection("entries").get();
  const entries = [];
  const votesByEntryId = {};
  for (const e of entriesSnap.docs) {
    const ed = e.data() || {};
    const votesSnap = await e.ref.collection("votes").get();
    const votes = votesSnap.docs.map((v) => v.data() || {});
    votesByEntryId[e.id] = votes;
    entries.push({
      entryId: e.id,
      ref: e.ref,
      submittedAtMs: ed.submittedAt && ed.submittedAt.toMillis ? ed.submittedAt.toMillis() : 0,
      submittedAt: ed.submittedAt || null,
      lane: ed.lane || null,
      imgUrl: ed.imgUrl || null,
      isExample: ed.isExample === true,
      example: ed.example === true,
      voteObjs: votes,
    });
  }
  return { entries, votesByEntryId };
}

async function privateData(db, roundRef, entryId) {
  const snap = await roundRef.collection("entries").doc(entryId).collection("_private").doc("data").get();
  return snap.exists ? snap.data() || {} : null;
}

async function closeRound(db, roundRef, round) {
  const roundId = roundRef.id;
  const lane = round.lane;
  const { entries, votesByEntryId } = await loadRoundDetail(db, roundRef);

  // Demo/mock rounds close without crowning a winner — the entries are
  // examples, not competition.
  if (round.demo === true) {
    await roundRef.update({ state: "closed", winnerEntryId: null, winnerUid: null, entryCount: entries.length });
    log(`round ${roundId}: demo round closed with no winner`);
    return;
  }

  if (!entries.length) {
    await roundRef.update({ state: "closed", winnerEntryId: null, winnerUid: null, entryCount: 0 });
    log(`round ${roundId}: closed with no entries (no winner, no scores, no broadcast)`);
    return;
  }

  // Cameras Decoded example entries are guide frames, planned and
  // labeled — never competition. They cannot take the crown, earn
  // scores/history, enter the hall of fame, or feed crew totals, no
  // matter how many votes landed on them before the rules paste.
  const competitors = logic.competitorEntries(entries);
  const examples = entries.filter((e) => logic.isExampleEntry(e));
  if (!competitors.length) {
    const batch = db.batch();
    for (const entry of examples) {
      batch.set(entry.ref, { authorName: "Cameras Decoded example" }, { merge: true });
    }
    batch.update(roundRef, { state: "closed", winnerEntryId: null, winnerUid: null, entryCount: entries.length });
    await batch.commit();
    log(`round ${roundId}: closed with ${examples.length} example entr${examples.length === 1 ? "y" : "ies"} and no competitors (no winner, no scores, no broadcast)`);
    return;
  }

  // Author identity for every entry, read once. _private is the ONLY
  // source: an entry without it has no author on record (no score doc,
  // no history doc, and if it wins, no winnerUid — never the entry id).
  const privByEntryId = {};
  for (const entry of competitors) {
    privByEntryId[entry.entryId] = await privateData(db, roundRef, entry.entryId);
  }

  const tallies = logic.tallyWeightedVotes(
    competitors.map((e) => ({ entryId: e.entryId, submittedAtMs: e.submittedAtMs })),
    Object.fromEntries(competitors.map((e) => [e.entryId, e.voteObjs]))
  );
  const winnerEntryId = logic.pickWinner(tallies);
  const winnerTally = tallies.find((t) => t.entryId === winnerEntryId);

  const winnerPrivate = privByEntryId[winnerEntryId];
  const winnerUid = (winnerPrivate && winnerPrivate.authorUid) || null;
  const winnerName = (winnerPrivate && winnerPrivate.authorName) || operatorAlias(winnerEntryId);
  if (!winnerUid) {
    loud(`round ${roundId}: winner entry ${winnerEntryId} has no _private author — crowned under alias ${winnerName}, winnerUid null, no win counted`);
  }

  const closedAt = Timestamp.fromDate(new Date());
  const batch = db.batch();
  const closedAtMs = closedAt.toMillis();

  // mission hall of fame (permanent until hofExpiresAt)
  if (lane === "mission") {
    const winnerEntry = entries.find((e) => e.entryId === winnerEntryId);
    batch.set(db.collection("arenaHallOfFame").doc(roundId), {
      roundId,
      lane: "mission",
      // Evidence trail: a trophy must answer what was won, under which
      // brief, against how many frames — not just show a photo and name.
      title: round.title || null,
      brief: round.brief || null,
      winnerEntryId,
      fieldSize: competitors.length,
      imgUrl: (winnerEntry && winnerEntry.imgUrl) || null, // NEVER swept before hofExpiresAt
      authorUid: winnerUid,
      authorName: winnerName,
      votes: winnerTally.weightedTotal,
      closedAt,
      hofExpiresAt: Timestamp.fromDate(new Date(closedAtMs + HOF_RETENTION_DAYS * 86400000)),
    });
  }

  // Scores for every participant, keyed by the AUTHOR uid from
  // _private (single writer — batched, no races). No _private means no
  // identity on record: no score doc is written for that entry.
  for (const entry of competitors) {
    const tally = tallies.find((t) => t.entryId === entry.entryId);
    const priv = privByEntryId[entry.entryId];
    const authorUid = (priv && priv.authorUid) || null;
    const name = (priv && priv.authorName) || operatorAlias(entry.entryId);
    if (authorUid) {
      const delta = logic.scoreDelta({
        votesReceivedWeighted: tally.weightedTotal,
        voteCount: tally.voteCount,
        isWinner: entry.entryId === winnerEntryId,
        lane,
      });
      const scoreRef = db.collection("arenaScores").doc(authorUid);
      const prev = await scoreRef.get();
      const next = logic.applyScoreDelta(prev.exists ? prev.data() : null, delta);
      batch.set(scoreRef, { ...next, updatedAt: FieldValue.serverTimestamp() }, { merge: true });
      // Revealed history for the profile teaser. Merge-set on a
      // deterministic id: a re-close rewrites the same doc and counts
      // nothing twice (wins ride the winsCounted guard below).
      batch.set(db.collection("users").doc(authorUid).collection("arenaHistory").doc(roundId), {
        imgUrl: entry.imgUrl || null,
        roundId,
        lane: entry.lane || (lane === "challenge" ? "daily" : lane),
        submittedAt: entry.submittedAt || closedAt,
        winner: entry.entryId === winnerEntryId,
        closedAt,
      }, { merge: true });
    } else {
      loud(`round ${roundId}: entry ${entry.entryId} has no _private author — no score/history written`);
    }
    // Reveal: stamp author identity onto the entry doc (Admin SDK
    // bypasses the client no-update rule). The UI reads authorName /
    // authorUid only after close; authorUid is stamped only when
    // _private actually names one.
    const reveal = { authorName: name };
    if (authorUid) reveal.authorUid = authorUid;
    batch.set(entry.ref, reveal, { merge: true });
  }

  // Examples reveal as what they are — no house operator name, no uid.
  for (const entry of examples) {
    batch.set(entry.ref, { authorName: "Cameras Decoded example" }, { merge: true });
  }

  // feed: announce the winner (best-effort)
  try {
    const winnerEntry = entries.find((e) => e.entryId === winnerEntryId);
    const winnerUser = winnerUid
      ? await db.collection("users").doc(winnerUid).get().catch(() => null)
      : null;
    const winnerAvatar = winnerUser && winnerUser.exists ? (winnerUser.data() || {}).photoURL || null : null;
    // Username for the public front door: the landing carousel shows
    // @username, never a real name. Same user-doc read as the avatar.
    // A missing username stays null — never a fallback to the real name.
    const winnerUsername = winnerUser && winnerUser.exists ? (winnerUser.data() || {}).username || null : null;
    batch.set(db.collection("feedItems").doc(), {
      type: "arena_winner",
      actorUid: winnerUid,
      actorName: winnerName,
      actorUsername: winnerUsername,
      actorAvatar: winnerAvatar,
      text: winnerName + " won the Arena",
      imageUrl: (winnerEntry && winnerEntry.imgUrl) || null,
      // the public crown record: winner pages read the tally from here
      // (votes themselves are not publicly readable after close)
      votes: winnerTally.weightedTotal,
      voteCount: winnerTally.voteCount,
      targetType: "arena_round",
      targetId: roundId,
      createdAt: FieldValue.serverTimestamp(),
      visibility: "public",
    });
  } catch (e) {}

  // crew battles: aggregate member scores by crew (best-effort).
  // Members are uids; tallies are per entry — map through _private.
  try {
    const tallyByAuthorUid = {};
    for (const entry of competitors) {
      const priv = privByEntryId[entry.entryId];
      if (priv && priv.authorUid) {
        tallyByAuthorUid[priv.authorUid] = tallies.find((t) => t.entryId === entry.entryId);
      }
    }
    const crewsSnap = await db.collection("groups").where("type", "==", "crew").get();
    let topCrew = null;
    for (const crewDoc of crewsSnap.docs) {
      const crew = crewDoc.data();
      const membersSnap = await crewDoc.ref.collection("members").get();
      let crewTotal = 0, crewVotes = 0;
      for (const m of membersSnap.docs) {
        const tally = tallyByAuthorUid[m.id];
        if (tally) { crewTotal += tally.weightedTotal; crewVotes += tally.voteCount; }
      }
      if (membersSnap.size >= 3 && (!topCrew || crewTotal > topCrew.total)) {
        topCrew = { id: crewDoc.id, name: crew.name || "Crew", total: crewTotal, votes: crewVotes };
      }
    }
    if (topCrew && topCrew.total > 0) {
      batch.set(db.collection("feedItems").doc(), {
        type: "arena_winner",
        actorUid: "crew:" + topCrew.id,
        actorName: topCrew.name,
        text: topCrew.name + " won the crew battle with " + topCrew.total + " combined votes",
        targetType: "arena_round",
        targetId: roundId,
        createdAt: FieldValue.serverTimestamp(),
        visibility: "public",
      });
      batch.set(db.collection("crewBattles").doc(roundId), {
        roundId, crewId: topCrew.id, crewName: topCrew.name,
        total: topCrew.total, votes: topCrew.votes,
        closedAt: FieldValue.serverTimestamp(),
      });
    }
  } catch (e) {}

  // Verified Arena wins counter (profile trophy case): the crown adds
  // exactly one to the winner's arenaWins — on the user record AND the
  // public profile, in this same batch, so the two surfaces can never
  // disagree and the count can never land without the crown (or the
  // crown without the count). winsCounted stamps the round in the same
  // batch: a re-run or repair re-close never counts a crown twice.
  // Counts start at zero and grow from the next crown — no backfill.
  const countWin = !!winnerUid && logic.shouldCountWin(round);
  if (countWin) {
    batch.set(db.collection("users").doc(winnerUid),
      { arenaWins: FieldValue.increment(1) }, { merge: true });
    batch.set(db.collection("publicProfiles").doc(winnerUid),
      { arenaWins: FieldValue.increment(1) }, { merge: true });
    batch.update(roundRef, { state: "closed", winnerEntryId, winnerUid, entryCount: entries.length, winsCounted: true });
  } else {
    if (winnerUid) {
      loud(`round ${roundId}: winsCounted already set — crown NOT counted again (winner ${winnerUid})`);
    }
    batch.update(roundRef, { state: "closed", winnerEntryId, winnerUid, entryCount: entries.length });
  }
  await batch.commit();
  log(
    `round ${roundId} closed: winner ${winnerEntryId} (${winnerName}) ` +
    `with ${winnerTally.weightedTotal} weighted votes across ${competitors.length} competing entries` +
    (examples.length ? ` (${examples.length} example${examples.length === 1 ? "" : "s"} excluded)` : "") +
    (countWin ? `; arenaWins +1 for ${winnerUid} (users + publicProfiles)` : "; arenaWins unchanged (already counted)")
  );

  await broadcast(db, {
    title: "Results are in",
    body: `${winnerName} takes the round with ${winnerTally.weightedTotal} weighted vote${winnerTally.weightedTotal === 1 ? "" : "s"}.`,
    ttlMs: RESULTS_TTL_MS,
  });
}

async function closeRounds(db, nowMs) {
  const col = db.collection("arenaRounds");
  // "daily" = legacy challenge label (see advancePhases) — close those too.
  for (const lane of ["challenge", "mission", "daily"]) {
    for (const state of ["open", "voting"]) {
      const snap = await col.where("lane", "==", lane).where("state", "==", state).get();
      for (const d of snap.docs) {
        const r = d.data() || {};
        const closesMs = r.closesAt && r.closesAt.toMillis ? r.closesAt.toMillis() : null;
        if (closesMs == null) {
          loud(`round ${d.id} missing closesAt — skipped`);
          continue;
        }
        if (closesMs <= nowMs) await closeRound(db, d.ref, r);
      }
    }
  }
}

/* ---------- phase 3: open next rounds ---------- */

async function openNextRounds(db, now) {
  const today = ymd(now);

  // --- challenge: today's round from arenaPrompts/{yyyy-MM-dd} ---
  const challengeId = `c-${today}`;
  const challengeRef = db.collection("arenaRounds").doc(challengeId);
  if ((await challengeRef.get()).exists) {
    log(`challenge round ${challengeId} already exists — skip creation`);
  } else {
    const promptSnap = await db.collection("arenaPrompts").doc(today).get();
    if (!promptSnap.exists) {
      loud(
        `arenaPrompts/${today} is MISSING — today's challenge round NOT created. ` +
        `The client has a 14-prompt hardcoded fallback; the closer must not invent prompts. ` +
        `Seed the prompt and re-run (or wait for the next run) to create ${challengeId}.`
      );
    } else {
      const text = (promptSnap.data() || {}).text || "";
      const opensAt = chicagoMidnight(now);
      const votingAt = new Date(opensAt.getTime() + 19 * 3600000); // 7 PM Chicago: submissions close
      const closesAt = new Date(opensAt.getTime() + 23 * 3600000); // 11 PM Chicago: voting closes
      await challengeRef.set({
        lane: "challenge",
        title: text.length > 80 ? text.slice(0, 77) + "…" : text,
        brief: text,
        state: "open",
        opensAt: Timestamp.fromDate(opensAt),
        votingAt: Timestamp.fromDate(votingAt),
        closesAt: Timestamp.fromDate(closesAt),
        entryCount: 0,
        winnerEntryId: null,
        winnerUid: null,
      });
      log(`challenge round ${challengeId} created`);
      await broadcast(db, {
        title: "Today's challenge is live",
        body: text.length > 140 ? text.slice(0, 137) + "…" : text,
        ttlMs: OPEN_TTL_MS,
      });
    }
  }

  // --- mission: Mondays only, oldest unused arenaBriefQueue doc ---
  if (chicagoWeekday(now) === 1) {
    const mId = missionRoundId(now);
    const mRef = db.collection("arenaRounds").doc(mId);
    if ((await mRef.get()).exists) {
      log(`mission round ${mId} already exists — skip creation`);
    } else {
      const q = await db
        .collection("arenaBriefQueue")
        .where("used", "==", false)
        .orderBy("createdAt", "asc")
        .limit(1)
        .get();
      if (q.empty) {
        loud(
          `arenaBriefQueue has no unused brief — mission round ${mId} NOT created. ` +
          `Add a brief to the queue and re-run (or wait for the next run).`
        );
      } else {
        const qd = q.docs[0];
        const b = qd.data() || {};
        const opensAt = chicagoMidnight(now);                       // Mon 00:00 Chicago
        const votingAt = new Date(opensAt.getTime() + 5 * 86400000); // Sat 00:00 Chicago
        const closesAt = new Date(opensAt.getTime() + 7 * 86400000); // next Mon 00:00 Chicago
        await mRef.set({
          lane: "mission",
          title: b.title || "",
          brief: b.brief || "",
          state: "open",
          opensAt: Timestamp.fromDate(opensAt),
          votingAt: Timestamp.fromDate(votingAt),
          closesAt: Timestamp.fromDate(closesAt),
          entryCount: 0,
          winnerEntryId: null,
          winnerUid: null,
        });
        await qd.ref.update({ used: true, usedAt: FieldValue.serverTimestamp(), usedInRound: mId });
        log(`mission round ${mId} created from brief queue doc ${qd.id}`);
        await broadcast(db, {
          title: "New mission brief",
          body: b.title || "This week's brief is live.",
          ttlMs: OPEN_TTL_MS,
        });
      }
    }
  }
}

/* ---------- phase 4: 24h image sweep ---------- */

/* Cloudinary destroy (signed; server-side only). Env: CLOUDINARY_CLOUD_NAME,
 * CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET (repo secrets). */
async function cloudinaryDestroy(publicId) {
  const cloud = process.env.CLOUDINARY_CLOUD_NAME;
  const key = process.env.CLOUDINARY_API_KEY;
  const secret = process.env.CLOUDINARY_API_SECRET;
  if (!cloud || !key || !secret) return { ok: false, missing: true };
  const ts = Math.floor(Date.now() / 1000);
  const sig = crypto.createHash("sha1")
    .update("public_id=" + publicId + "&timestamp=" + ts + secret)
    .digest("hex");
  const form = new URLSearchParams({
    public_id: publicId, timestamp: String(ts), api_key: key, signature: sig,
  });
  const res = await fetch("https://api.cloudinary.com/v1_1/" + cloud + "/image/destroy", {
    method: "POST", body: form,
  });
  let result = null, error = null;
  try {
    const body = (await res.json()) || {};
    result = body.result;
    error = (body.error && body.error.message) || null;
  } catch (e) { /* non-JSON body */ }
  return { ok: res.ok && result === "ok", status: res.status, result, error };
}

function chunkedBatch(db) {
  let batch = db.batch();
  let n = 0;
  const batches = [batch];
  return {
    get() {
      if (n >= 500) { batch = db.batch(); batches.push(batch); n = 0; }
      n++;
      return batch;
    },
    async commitAll() {
      for (const b of batches) await b.commit();
    },
  };
}

async function sweep(db, nowMs) {
  const cutoffMs = nowMs - 24 * 3600000;
  // collectionGroup on entries; swept==false is exact, imgUrl filter in code
  // (keeps the query to one composite: equality only).
  const snap = await db.collectionGroup("entries").where("swept", "==", false).get();
  if (snap.empty) { log("sweep: no unswept entries"); return; }

  const writer = chunkedBatch(db);
  let swept = 0, skipped = 0, failed = 0, blocked = 0;
  // Cloudinary credentials are run-global: one auth failure (secrets
  // missing, or HTTP 401/403) means every destroy this run would fail the
  // same way. Trip once, log once, and mark the remaining candidates
  // terminal (sweepFailed) instead of retrying them on every run forever.
  let cloudAuthError = null;
  const hofCache = {}; // roundId -> hof doc data (or null)

  for (const e of snap.docs) {
    const ed = e.data() || {};
    if (!ed.imgUrl) { skipped++; continue; } // imgUrl==null: nothing to burn
    if (ed.sweepFailed) { skipped++; continue; } // terminal sweep failure (see cloudAuthError)
    const roundRef = e.ref.parent.parent;
    if (!roundRef) { loud(`entry ${e.ref.path} has no parent round — skipped`); skipped++; continue; }
    const roundId = roundRef.id;

    const roundSnap = await roundRef.get();
    if (!roundSnap.exists) { loud(`round ${roundId} missing — entry ${e.id} skipped`); skipped++; continue; }
    const round = roundSnap.data() || {};
    const closesMs = round.closesAt && round.closesAt.toMillis ? round.closesAt.toMillis() : null;
    if (closesMs == null || closesMs >= cutoffMs) { skipped++; continue; } // not yet 24h past close

    // hall-of-fame winners keep their image until hofExpiresAt
    if (!(roundId in hofCache)) {
      const h = await db.collection("arenaHallOfFame").doc(roundId).get();
      hofCache[roundId] = h.exists ? h.data() : null;
    }
    const hof = hofCache[roundId];
    const hofExpMs = hof && hof.hofExpiresAt && hof.hofExpiresAt.toMillis ? hof.hofExpiresAt.toMillis() : null;
    if (hof && hofExpMs != null && nowMs < hofExpMs && e.id === round.winnerEntryId) {
      skipped++; // winner's image lives in the trophy case until retention expires
      continue;
    }

    // Challenge winners have no hall-of-fame doc. The crowned image is the
    // permanent public record of the round (the winner pages read it), so
    // the winner's shot is never burned in any lane.
    if (e.id === round.winnerEntryId && !hof) {
      skipped++; // winner's image stays — it is the crown record
      continue;
    }

    const priv = await e.ref.collection("_private").doc("data").get();
    const privData = priv.exists ? (priv.data() || {}) : {};
    const deleteUrl = privData.deleteUrl || null;
    const publicId = privData.publicId || null;
    if (!deleteUrl && !publicId) {
      loud(`entry ${roundId}/${e.id}: no _private/data.deleteUrl or publicId — leaving swept=false for retry`);
      failed++;
      continue;
    }

    let ok = false;
    if (publicId) {
      if (cloudAuthError) {
        // Credentials already rejected this run — mark terminal, no API call.
        writer.get().update(e.ref, { sweepFailed: true, sweepError: cloudAuthError });
        blocked++;
        continue;
      }
      try {
        const r = await cloudinaryDestroy(publicId);
        ok = r.ok;
        if (!ok && (r.missing || r.status === 401 || r.status === 403)) {
          cloudAuthError = r.missing
            ? "cloudinary secrets not set"
            : "cloudinary auth rejected (HTTP " + r.status + (r.error ? ": " + r.error : "") + ")";
          loud(`cloudinary sweep halted: ${cloudAuthError} — the CLOUDINARY_* repo secrets are not a working credential set; marking this run's remaining sweep candidates sweepFailed (terminal, no retry). Fix the secrets, then clear sweepFailed/sweepError on the marked entries to re-enable deletion.`);
          writer.get().update(e.ref, { sweepFailed: true, sweepError: cloudAuthError });
          blocked++;
          continue;
        }
        if (!ok) loud(`entry ${roundId}/${e.id}: cloudinary delete returned ${r.result || r.status} — leaving swept=false for retry`);
      } catch (err) {
        loud(`entry ${roundId}/${e.id}: cloudinary delete failed (${err && err.message}) — leaving swept=false for retry`);
      }
    } else {
      try {
        const res = await fetch(deleteUrl, { method: "GET" });
        ok = res.ok;
        if (!ok) loud(`entry ${roundId}/${e.id}: imgbb delete returned ${res.status} — leaving swept=false for retry`);
      } catch (err) {
        loud(`entry ${roundId}/${e.id}: imgbb delete failed (${err && err.message}) — leaving swept=false for retry`);
      }
    }
    if (!ok) { failed++; continue; }

    const b = writer.get();
    b.update(e.ref, { imgUrl: null, swept: true });
    b.delete(e.ref.collection("_private").doc("data"));
    const votesSnap = await e.ref.collection("votes").get();
    for (const v of votesSnap.docs) writer.get().delete(v.ref);
    swept++;
  }

  await writer.commitAll();
  log(`sweep done: ${swept} burned, ${skipped} skipped, ${failed} failed (retry next run), ${blocked} blocked (terminal sweep failure)`);
}

/* ---------- main ---------- */

async function main() {
  const sa = process.env.SERVICE_ACCOUNT_JSON;
  if (!sa) {
    console.error("Missing SERVICE_ACCOUNT_JSON env var.");
    process.exit(1);
  }
  initializeApp({ credential: cert(JSON.parse(sa)) });
  const db = getFirestore();

  const now = new Date();
  const nowMs = now.getTime();
  log(`arena closer run start (HOF_RETENTION_DAYS=${HOF_RETENTION_DAYS})`);

  await advancePhases(db, nowMs);
  await closeRounds(db, nowMs);
  await openNextRounds(db, now);
  await sweep(db, nowMs);

  log("arena closer run complete");
}

if (require.main === module) {
  main().catch((e) => {
    console.error("CLOSER ERROR:", (e && e.stack) || e);
    process.exit(1);
  });
}

// Exported for the offline harness (fake Firestore, no credentials).
module.exports = { advancePhases, closeRound, closeRounds, openNextRounds, sweep, operatorAlias };
