// room-engagement.js — Flash + threaded replies inside group rooms
// (ROOM FLASH + REPLIES, 2026-12-17).
//
// Flash: the CD like. Room posts (text/photo), chat messages, and
// replies can all be flashed. A flash is a uid-keyed reaction doc
// under the item, exactly the Signal pattern:
//   groups/{gid}/posts/{id}/reactions/{flasherUid}
//   groups/{gid}/messages/{id}/reactions/{flasherUid}
//   groups/{gid}/{posts|messages}/{id}/replies/{rid}/reactions/{uid}
// Each reaction stamps authorUid (whose work was flashed),
// groupVisibility ('public' shared room / 'private'), and
// authorVis = authorUid + '_' + groupVisibility so the profile can
// list public-room flashers with one equality query.
//
// Profile count: private-room flashes count toward the public
// Flashes number but their names never appear in the flasher list.
// A public query over private reaction docs would expose the
// flasher uids (they are the doc ids), so the count rides a
// roomFlashCounts/{authorUid} tally written in the SAME batch as
// the reaction. The rules verify the tally move against the real
// reaction appearing/disappearing, so the tally cannot be inflated
// without a real flash. The profile listens to the tally doc;
// names come only from publicFlashReceipts, a top-level mirror
// written in the same batch for public rooms only (collection-
// group reaction queries cannot prove the recursive read rule,
// so the profile never queries reactions directly).
//
// Replies: flat storage under the root item, threaded by
// parentReplyId. Replying to a reply keeps the chain (parent link +
// quoted snippet); depth is stored but the room renders at most
// two visual indent levels so mobile never squeezes. The root item
// carries replyCount + lastReplyAt, moved in the same batch as the
// reply create/delete (rules tie the move to the reply doc), which
// also feeds the room unread badge. The parent author gets a bell
// notification (deterministic id, rules-pinned shape).
(function (global) {
  "use strict";

  var MAX_DEPTH = 12;
  var MAX_VISUAL_DEPTH = 2;

  function visualDepth(depth) {
    var d = typeof depth === "number" && depth > 0 ? Math.floor(depth) : 0;
    return Math.min(d, MAX_VISUAL_DEPTH);
  }
  function childDepth(parentDepth) {
    var d = typeof parentDepth === "number" && parentDepth > 0 ? Math.floor(parentDepth) : 0;
    return Math.min(d + 1, MAX_DEPTH);
  }
  function snippet(text, imageUrl) {
    var t = String(text || "").replace(/\s+/g, " ").trim();
    if (!t && imageUrl) return "Photo";
    if (t.length > 140) t = t.slice(0, 137).trim() + "…";
    return t;
  }
  function rootCollection(kind) { return kind === "chat" ? "messages" : "posts"; }
  function profileHref(uid) {
    return "/profile.html?u=" + encodeURIComponent(uid || "");
  }

  function createRoomEngagement(deps) {
    var db = deps.db;
    var firebase = deps.firebase;
    function FV() { return firebase.firestore.FieldValue; }

    function itemRef(groupId, kind, itemId) {
      return db.collection("groups").doc(groupId)
        .collection(rootCollection(kind)).doc(itemId);
    }
    function replyRef(groupId, kind, itemId, replyId) {
      return itemRef(groupId, kind, itemId).collection("replies").doc(replyId);
    }
    function reactionRef(groupId, kind, itemId, replyId, flasherUid) {
      var base = replyId
        ? replyRef(groupId, kind, itemId, replyId)
        : itemRef(groupId, kind, itemId);
      return base.collection("reactions").doc(flasherUid);
    }

    // Toggle a flash. Returns { flashed, count } after the write;
    // count is the caller's known list adjusted, never invented.
    // The tally batch keeps roomFlashCounts/{authorUid} in step.
    async function toggleFlash(opts) {
      var ref = reactionRef(opts.groupId, opts.kind, opts.itemId,
        opts.replyId || null, opts.flasherUid);
      var existing = await ref.get();
      var tallyRef = db.collection("roomFlashCounts").doc(opts.authorUid);
      var batch = db.batch();
      var tallyMove = {
        lastFlasherUid: opts.flasherUid,
        lastGroupId: opts.groupId,
        lastKind: rootCollection(opts.kind),
        lastItemId: opts.itemId,
        lastReplyId: opts.replyId || "",
        updatedAt: FV().serverTimestamp(),
      };
      var isPublic = opts.groupVisibility === "public";
      var receiptRef = db.collection("publicFlashReceipts").doc(
        ["room", opts.groupId, rootCollection(opts.kind), opts.itemId,
         opts.replyId || "root", opts.flasherUid].join("_"));
      if (existing.exists) {
        batch.delete(ref);
        // Pre-receipt flashes have no mirror doc; deleting a
        // missing receipt would fail the batch, so check first.
        if (isPublic && (await receiptRef.get()).exists) batch.delete(receiptRef);
        tallyMove.count = FV().increment(-1);
        batch.set(tallyRef, tallyMove, { merge: true });
        await batch.commit();
        return { flashed: false };
      }
      batch.set(ref, {
        type: "flash",
        source: "room",
        authorUid: opts.authorUid,
        groupId: opts.groupId,
        groupVisibility: opts.groupVisibility === "public" ? "public" : "private",
        authorVis: opts.authorUid + "_" +
          (opts.groupVisibility === "public" ? "public" : "private"),
        createdAt: FV().serverTimestamp(),
      });
      if (isPublic) {
        batch.set(receiptRef, {
          authorUid: opts.authorUid,
          flasherUid: opts.flasherUid,
          source: "room",
          visibility: "public",
          groupId: opts.groupId,
          kind: rootCollection(opts.kind),
          itemId: opts.itemId,
          replyId: opts.replyId || "",
          createdAt: FV().serverTimestamp(),
        });
      }
      tallyMove.count = FV().increment(1);
      batch.set(tallyRef, tallyMove, { merge: true });
      await batch.commit();
      return { flashed: true };
    }

    async function loadFlashes(groupId, kind, itemId, replyId) {
      var base = replyId
        ? replyRef(groupId, kind, itemId, replyId)
        : itemRef(groupId, kind, itemId);
      var snap = await base.collection("reactions").get();
      var found = [];
      snap.forEach(function (doc) {
        var r = doc.data() || {};
        found.push({
          uid: doc.id,
          t: r.createdAt && r.createdAt.toMillis ? r.createdAt.toMillis() : 0,
        });
      });
      found.sort(function (a, b) { return b.t - a.t; });
      return found.map(function (x) { return x.uid; });
    }

    async function loadReplies(groupId, kind, itemId) {
      var snap = await itemRef(groupId, kind, itemId)
        .collection("replies").orderBy("createdAt", "asc").limit(200).get();
      var out = [];
      snap.forEach(function (doc) { out.push({ id: doc.id, d: doc.data() || {} }); });
      return out;
    }

    // Create a reply (to the root item or to another reply) and move
    // the root replyCount/lastReplyAt in the same batch. The bell
    // notice to the parent author is a follow-up write; its failure
    // never undoes the reply.
    async function createReply(opts) {
      var root = itemRef(opts.groupId, opts.kind, opts.itemId);
      var ref = root.collection("replies").doc();
      var data = {
        authorUid: opts.authorUid,
        authorName: opts.authorName || "Operator",
        text: String(opts.text || "").slice(0, 1000),
        createdAt: FV().serverTimestamp(),
        groupId: opts.groupId,
        rootKind: rootCollection(opts.kind),
        rootId: opts.itemId,
        parentReplyId: opts.parentReplyId || "",
        parentAuthorUid: opts.parentAuthorUid || "",
        parentAuthorName: opts.parentAuthorName || "",
        quoteText: snippet(opts.quoteText, opts.quoteImageUrl),
        depth: childDepth(opts.parentDepth),
      };
      if (opts.authorAvatar) data.authorAvatar = opts.authorAvatar;
      var batch = db.batch();
      batch.set(ref, data);
      batch.update(root, {
        replyCount: FV().increment(1),
        lastReplyAt: FV().serverTimestamp(),
        lastReplyBy: opts.authorUid,
        lastReplyId: ref.id,
      });
      await batch.commit();
      if (opts.parentAuthorUid && opts.parentAuthorUid !== opts.authorUid) {
        try {
          await db.collection("notifications").doc(opts.parentAuthorUid)
            .collection("items").doc(ref.id + "_reply").set({
              title: (opts.authorName || "An operator") + " replied to you",
              body: snippet(opts.text),
              href: "/group.html?id=" + encodeURIComponent(opts.groupId),
              kind: "room-reply",
              groupId: opts.groupId,
              replyId: ref.id,
              rootKind: rootCollection(opts.kind),
              rootId: opts.itemId,
              read: false,
              createdAt: FV().serverTimestamp(),
            });
        } catch (e) { /* bell is best-effort; reply stands */ }
      }
      return { id: ref.id, d: data };
    }

    // Delete a reply (author/owner/mod per rules) and move the root
    // count back in the same batch. Children keep their stored
    // quote, so the chain context survives the deletion.
    async function deleteReply(groupId, kind, itemId, replyId) {
      var root = itemRef(groupId, kind, itemId);
      var batch = db.batch();
      batch.delete(root.collection("replies").doc(replyId));
      batch.update(root, { replyCount: FV().increment(-1), lastReplyId: replyId });
      await batch.commit();
    }

    return {
      toggleFlash: toggleFlash,
      loadFlashes: loadFlashes,
      loadReplies: loadReplies,
      createReply: createReply,
      deleteReply: deleteReply,
      itemRef: itemRef,
    };
  }

  var api = {
    createRoomEngagement: createRoomEngagement,
    visualDepth: visualDepth,
    childDepth: childDepth,
    snippet: snippet,
    rootCollection: rootCollection,
    profileHref: profileHref,
    MAX_VISUAL_DEPTH: MAX_VISUAL_DEPTH,
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  global.CDRoomEngagement = api;
})(typeof window !== "undefined" ? window : globalThis);
