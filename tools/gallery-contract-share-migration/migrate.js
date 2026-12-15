"use strict";

/* Gallery / contract capability-share migration.
 *
 * Legacy shape:
 *   users/{uid}/galleries/{galleryId}   public GET, token in doc
 *   users/{uid}/contracts/{contractId}  public GET when sent/signed,
 *                                       signToken in doc
 *
 * New shape:
 *   users/{uid}/galleries/{galleryId}        private, owner-only
 *   users/{uid}/galleryShares/{token}        client payload, get-only
 *   users/{uid}/showcaseGalleries/{galleryId} minimal public mirror
 *   users/{uid}/contracts/{contractId}       private, owner-only
 *   users/{uid}/contractShares/{signToken}   signing payload, get-only
 *
 * The token already in every sent client link becomes the share doc
 * ID, so existing links keep working unchanged. This job creates the
 * share/mirror docs for every existing gallery/contract. It must run
 * (live) after the dual-read code merges and BEFORE the owner pastes
 * the capability Firestore rules that close the legacy public reads.
 *
 * Safety:
 * - dry-run by default in the workflow; DRY_RUN=1 writes nothing.
 * - logs counts only: no uids, doc IDs, tokens, names, or payloads.
 * - idempotent: re-running syncs payloads, preserves the higher
 *   gallery viewCount, never un-signs a contract, and copies any
 *   annotation that exists on only one side.
 * - orphan shares/mirrors (private record gone or token mismatch)
 *   are deleted in live mode so a deleted gallery/contract cannot
 *   keep a working client link.
 * - docs with a missing/short/invalid token are skipped and counted;
 *   the run exits non-zero so the rules paste does not proceed on a
 *   partial migration.
 */

const TOKEN_RE = /^[A-Za-z0-9_-]{32,}$/;

function isValidToken(token) {
  return typeof token === "string" && TOKEN_RE.test(token);
}

function gallerySharePayload(galleryId, d, existing) {
  const viewCount = Math.max(
    typeof d.viewCount === "number" ? d.viewCount : 0,
    existing && typeof existing.viewCount === "number" ? existing.viewCount : 0
  );
  return {
    galleryId,
    title: d.title || null,
    clientName: d.clientName || null,
    images: Array.isArray(d.images) ? d.images : [],
    photographerName: d.photographerName || null,
    businessLogo: d.businessLogo || null,
    expiresAt: d.expiresAt || null,
    viewCount,
    createdAt: (existing && existing.createdAt) || d.createdAt || null,
    updatedAt: new Date(),
  };
}

function showcasePayload(galleryId, d, existing) {
  return {
    galleryId,
    title: d.title || null,
    images: Array.isArray(d.images) ? d.images : [],
    photographerName: d.photographerName || null,
    businessLogo: d.businessLogo || null,
    createdAt: (existing && existing.createdAt) || d.createdAt || null,
    expiresAt: d.expiresAt || null,
    showcase: true,
    showcaseAt: d.showcaseAt || (existing && existing.showcaseAt) || d.createdAt || null,
    showcaseCover: typeof d.showcaseCover === "number" ? d.showcaseCover : 0,
    updatedAt: new Date(),
  };
}

function contractSharePayload(contractId, d, existing) {
  const signed =
    d.status === "signed" || d.clientSigned === true ||
    (existing && (existing.status === "signed" || existing.clientSigned === true));
  return {
    contractId,
    template: d.template || null,
    templateName: d.templateName || null,
    fileName: d.fileName || null,
    business: d.business || {},
    businessLogo: d.businessLogo || null,
    client: d.client || {},
    job: d.job || {},
    clauses: Array.isArray(d.clauses) ? d.clauses : [],
    status: signed ? "signed" : "sent",
    operatorSigned: !!d.operatorSigned,
    operatorSignature: d.operatorSignature || null,
    operatorSignedAt: d.operatorSignedAt || null,
    sentAt: d.sentAt || (existing && existing.sentAt) || null,
    clientSigned: !!signed,
    clientSignature:
      d.clientSignature || (existing && existing.clientSignature) || null,
    clientSignedAt:
      d.clientSignedAt || (existing && existing.clientSignedAt) || null,
    createdAt: (existing && existing.createdAt) || d.createdAt || null,
    updatedAt: new Date(),
  };
}

async function listDocs(colRef) {
  const snap = await colRef.get();
  const docs = [];
  snap.forEach((doc) => docs.push(doc));
  return docs;
}

async function deleteDocTree(ref) {
  const anns = await listDocs(ref.collection("annotations"));
  for (const ann of anns) await ann.ref.delete();
  await ref.delete();
}

async function migrate(db, options) {
  const dryRun = !!(options && options.dryRun);
  const log = (options && options.log) || (() => {});
  const counts = {
    users: 0,
    galleries: 0,
    gallerySharesWritten: 0,
    gallerySharesSkippedInvalidToken: 0,
    galleryShareConflicts: 0,
    annotationsCopiedToShare: 0,
    annotationsCopiedToPrivate: 0,
    annotationResolvedSynced: 0,
    showcaseMirrorsWritten: 0,
    showcaseMirrorsDeleted: 0,
    galleryShareOrphansDeleted: 0,
    contracts: 0,
    contractSharesWritten: 0,
    contractSharesSkippedDraft: 0,
    contractSharesSkippedInvalidToken: 0,
    contractShareConflicts: 0,
    privateContractsSyncedSigned: 0,
    contractShareOrphansDeleted: 0,
  };

  const users = await listDocs(db.collection("users"));
  for (const userDoc of users) {
    counts.users++;
    const userRef = userDoc.ref;

    /* ---------- galleries ---------- */
    const galleries = await listDocs(userRef.collection("galleries"));
    const galleryById = new Map();
    const expectedShareIds = new Set();
    for (const galleryDoc of galleries) {
      counts.galleries++;
      const d = galleryDoc.data() || {};
      galleryById.set(galleryDoc.id, d);
      if (!isValidToken(d.token)) {
        counts.gallerySharesSkippedInvalidToken++;
        continue;
      }
      expectedShareIds.add(d.token);
      const shareRef = userRef.collection("galleryShares").doc(d.token);
      const shareSnap = await shareRef.get();
      const existing = shareSnap.exists ? shareSnap.data() || {} : null;
      if (existing && existing.galleryId && existing.galleryId !== galleryDoc.id) {
        counts.galleryShareConflicts++;
        continue;
      }
      if (!dryRun) {
        await shareRef.set(gallerySharePayload(galleryDoc.id, d, existing));
      }
      counts.gallerySharesWritten++;

      // Annotations: copy missing docs both ways; resolved wins.
      const privateAnns = await listDocs(galleryDoc.ref.collection("annotations"));
      const shareAnns = shareSnap.exists
        ? await listDocs(shareRef.collection("annotations"))
        : [];
      const shareById = new Map(shareAnns.map((a) => [a.id, a.data() || {}]));
      const privateById = new Map(privateAnns.map((a) => [a.id, a.data() || {}]));
      for (const ann of privateAnns) {
        const data = ann.data() || {};
        const counterpart = shareById.get(ann.id);
        if (!counterpart) {
          if (!dryRun) await shareRef.collection("annotations").doc(ann.id).set(data);
          counts.annotationsCopiedToShare++;
        } else if (!!data.resolved !== !!counterpart.resolved) {
          const resolved = !!(data.resolved || counterpart.resolved);
          if (!dryRun) {
            await ann.ref.update({ resolved });
            await shareRef.collection("annotations").doc(ann.id).update({ resolved });
          }
          counts.annotationResolvedSynced++;
        }
      }
      for (const ann of shareAnns) {
        if (!privateById.has(ann.id)) {
          if (!dryRun) {
            await galleryDoc.ref.collection("annotations").doc(ann.id).set(ann.data() || {});
          }
          counts.annotationsCopiedToPrivate++;
        }
      }

      // Showcase mirror: minimal public fields only.
      const mirrorRef = userRef.collection("showcaseGalleries").doc(galleryDoc.id);
      if (d.showcase === true) {
        const mirrorSnap = await mirrorRef.get();
        const existingMirror = mirrorSnap.exists ? mirrorSnap.data() || {} : null;
        if (!dryRun) {
          await mirrorRef.set(showcasePayload(galleryDoc.id, d, existingMirror));
        }
        counts.showcaseMirrorsWritten++;
      }
    }

    // Orphan / stale cleanup for this user.
    const shares = await listDocs(userRef.collection("galleryShares"));
    for (const shareDoc of shares) {
      const sd = shareDoc.data() || {};
      const privateData = sd.galleryId ? galleryById.get(sd.galleryId) : null;
      const expected =
        expectedShareIds.has(shareDoc.id) &&
        privateData &&
        privateData.token === shareDoc.id;
      if (!expected) {
        if (!dryRun) await deleteDocTree(shareDoc.ref);
        counts.galleryShareOrphansDeleted++;
      }
    }
    const mirrors = await listDocs(userRef.collection("showcaseGalleries"));
    for (const mirrorDoc of mirrors) {
      const privateData = galleryById.get(mirrorDoc.id);
      if (!privateData || privateData.showcase !== true) {
        if (!dryRun) await mirrorDoc.ref.delete();
        counts.showcaseMirrorsDeleted++;
      }
    }

    /* ---------- contracts ---------- */
    const contracts = await listDocs(userRef.collection("contracts"));
    const contractById = new Map();
    const expectedContractShareIds = new Set();
    for (const contractDoc of contracts) {
      counts.contracts++;
      const d = contractDoc.data() || {};
      contractById.set(contractDoc.id, d);
      if (d.status !== "sent" && d.status !== "signed") {
        counts.contractSharesSkippedDraft++;
        continue;
      }
      if (!isValidToken(d.signToken)) {
        counts.contractSharesSkippedInvalidToken++;
        continue;
      }
      expectedContractShareIds.add(d.signToken);
      const shareRef = userRef.collection("contractShares").doc(d.signToken);
      const shareSnap = await shareRef.get();
      const existing = shareSnap.exists ? shareSnap.data() || {} : null;
      if (existing && existing.contractId && existing.contractId !== contractDoc.id) {
        counts.contractShareConflicts++;
        continue;
      }
      const payload = contractSharePayload(contractDoc.id, d, existing);
      if (!dryRun) await shareRef.set(payload);
      counts.contractSharesWritten++;
      if (
        payload.status === "signed" &&
        d.status !== "signed"
      ) {
        if (!dryRun) {
          await contractDoc.ref.update({
            status: "signed",
            clientSigned: true,
            clientSignature: payload.clientSignature,
            clientSignedAt: payload.clientSignedAt,
          });
        }
        counts.privateContractsSyncedSigned++;
      }
    }
    const contractShares = await listDocs(userRef.collection("contractShares"));
    for (const shareDoc of contractShares) {
      const sd = shareDoc.data() || {};
      const privateData = sd.contractId ? contractById.get(sd.contractId) : null;
      const expected =
        expectedContractShareIds.has(shareDoc.id) &&
        privateData &&
        privateData.signToken === shareDoc.id &&
        (privateData.status === "sent" || privateData.status === "signed");
      if (!expected) {
        if (!dryRun) await shareDoc.ref.delete();
        counts.contractShareOrphansDeleted++;
      }
    }
  }

  const blockers =
    counts.gallerySharesSkippedInvalidToken +
    counts.galleryShareConflicts +
    counts.contractSharesSkippedInvalidToken +
    counts.contractShareConflicts;
  log(
    (dryRun ? "DRY RUN " : "") +
      "gallery/contract share migration counts: " +
      JSON.stringify(counts)
  );
  if (blockers > 0) {
    log(
      "BLOCKED: " + blockers +
        " doc(s) could not be migrated safely. Do not paste the capability rules until these are resolved."
    );
  }
  return { counts, blockers };
}

async function main() {
  const dryRun = process.env.DRY_RUN === "1" || process.env.DRY_RUN === "true";
  const sa = process.env.SERVICE_ACCOUNT_JSON;
  if (!sa) {
    console.error("missing SERVICE_ACCOUNT_JSON");
    process.exit(1);
  }
  const { initializeApp, cert } = require("firebase-admin/app");
  const { getFirestore } = require("firebase-admin/firestore");
  initializeApp({ credential: cert(JSON.parse(sa)) });
  const result = await migrate(getFirestore(), {
    dryRun,
    log: (...args) => console.log(new Date().toISOString(), ...args),
  });
  if (result.blockers > 0) process.exit(2);
}

if (require.main === module) {
  main().catch((err) => {
    console.error("fatal:", err && err.message);
    process.exit(1);
  });
}

module.exports = {
  isValidToken,
  gallerySharePayload,
  showcasePayload,
  contractSharePayload,
  migrate,
};
