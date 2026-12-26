/* ============================================================
   ACCOUNT DELETION — in-app flow (store compliance, 2026-12-04)
   Apple Guideline 5.1.1(v) + Google Play account-deletion rules.

   Contract:
   - Re-authentication happens BEFORE anything is deleted.
     Cancel or fail re-auth => nothing is deleted.
   - Data is deleted/anonymized first; the Firebase Auth user is
     deleted LAST. If any data step fails, we stop before the auth
     delete and report exactly what remains (never claim success).
   - Every step is idempotent: deleting a missing doc is a no-op
     success in Firestore, so re-running after a partial failure
     is safe.
   - Competitive history that other operators share (Arena rounds,
     duels, system feed items) is ANONYMIZED (name/photo stripped),
     not deleted, so other operators' records don't break.
   - Records only the Admin SDK can touch (Arena _private author
     names, arenaScores, arenaHallOfFame, duelRecords, purchases,
     certificates, referral codes) are queued in deletionRequests
     for server-side cleanup before anything else runs.
   ============================================================ */
(function () {
  'use strict';

  var DELETED_NAME = 'Deleted operator';

  /* localStorage / sessionStorage keys cleared on deletion.
     Device-only saved work (Lighting Lab plots etc.) lives here. */
  var DEVICE_KEYS = [
    'cdLightingPlots.v1', 'user_state', 'cd_profile_row',
    'cameras_decoded_uid', 'cameras_decoded_cart', 'cd_camera',
    'cd_cameras', 'cd-streak', 'dailyStreak', 'quizStreak',
    'cd_wb_recent_v1', 'cd_develop_handoff', 'cd_develop_handoff_settings',
    'pending_action', 'pending_pro_upgrade', 'pending_exam_retake',
    'pending_save_card', 'signup_referral', 'signup_source'
  ];

  /* Server-side-only leftovers, queued for Admin SDK cleanup. */
  var SERVER_QUEUE_ITEMS = [
    'arenaRounds entries _private authorName scrub',
    'arenaScores doc delete',
    'arenaHallOfFame anonymize (name/photo)',
    'duelRecords doc delete',
    'purchases anonymize/retain decision',
    'certificates doc delete',
    'referralCodes uid link removal',
    'config/founding counter adjustment'
  ];

  function db() { return window.db || (window.firebase && firebase.firestore()); }

  function batchDelete(refs) {
    var d = db();
    var chain = Promise.resolve();
    for (var i = 0; i < refs.length; i += 400) {
      (function (chunk) {
        chain = chain.then(function () {
          var b = d.batch();
          chunk.forEach(function (r) { b.delete(r); });
          return b.commit();
        });
      })(refs.slice(i, i + 400));
    }
    return chain;
  }

  function deleteQuery(q) {
    return q.get().then(function (snap) {
      var refs = [];
      snap.forEach(function (doc) { refs.push(doc.ref); });
      return batchDelete(refs);
    });
  }

  function deleteSubcollection(parentRef, sub) {
    return deleteQuery(parentRef.collection(sub));
  }

  /* Delete a doc and the named subcollections under it (Firestore
     does not cascade). Subcollections first, doc last. */
  function deleteDocTree(ref, subs) {
    var chain = Promise.resolve();
    (subs || []).forEach(function (sub) {
      chain = chain.then(function () { return deleteSubcollection(ref, sub); });
    });
    return chain.then(function () { return ref.delete(); });
  }

  function deleteCollectionGroupByDocId(group, uid) {
    var d = db();
    if (!d.collectionGroup) return Promise.resolve();
    /* Filter server-side by document id. Firestore rules are not
       filters: the canonical rules authorize only queries whose
       filter proves the docs are the caller's (doc id == uid), so
       an unfiltered collection-group read would be denied. */
    return d.collectionGroup(group)
      .where(firebase.firestore.FieldPath.documentId(), '==', uid)
      .get().then(function (snap) {
        var refs = [];
        snap.forEach(function (doc) { refs.push(doc.ref); });
        return batchDelete(refs);
      });
  }

  function anonymizeQuery(q, fields) {
    return q.get().then(function (snap) {
      var d = db();
      var chain = Promise.resolve();
      var docs = [];
      snap.forEach(function (doc) { docs.push(doc); });
      for (var i = 0; i < docs.length; i += 400) {
        (function (chunk) {
          chain = chain.then(function () {
            var b = d.batch();
            chunk.forEach(function (doc) { b.update(doc.ref, fields); });
            return b.commit();
          });
        })(docs.slice(i, i + 400));
      }
      return chain;
    });
  }

  /* ---------- Re-authentication ---------- */

  function providerIds(user) {
    return (user.providerData || []).map(function (p) { return p.providerId; });
  }

  /* password: string (password accounts). Returns a promise.
     Rejects on cancel/failure — caller must delete nothing. */
  function reauthenticate(user, password) {
    var providers = providerIds(user);
    if (providers.indexOf('password') !== -1) {
      if (!password) return Promise.reject(new Error('reauth-password-required'));
      var cred = firebase.auth.EmailAuthProvider.credential(user.email, password);
      return user.reauthenticateWithCredential(cred);
    }
    if (providers.indexOf('google.com') !== -1) {
      return user.reauthenticateWithPopup(new firebase.auth.GoogleAuthProvider());
    }
    if (providers.indexOf('facebook.com') !== -1) {
      return user.reauthenticateWithPopup(new firebase.auth.FacebookAuthProvider());
    }
    if (providers.indexOf('apple.com') !== -1) {
      return user.reauthenticateWithPopup(new firebase.auth.OAuthProvider('apple.com'));
    }
    return Promise.reject(new Error('reauth-unsupported-provider'));
  }

  /* ---------- Deletion steps ----------
     Each step: { id, label, run(ctx) -> Promise }
     ctx: { uid, user, userDoc (data or {}), username } */

  function buildSteps() {
    var d = function () { return db(); };
    return [
      {
        id: 'server-queue', label: 'Queue server-side record cleanup',
        run: function (ctx) {
          return d().collection('deletionRequests').add({
            uid: ctx.uid,
            email: ctx.user.email || '',
            username: ctx.username || '',
            items: SERVER_QUEUE_ITEMS.slice(),
            status: 'pending',
            source: 'in-app',
            createdAt: firebase.firestore.FieldValue.serverTimestamp()
          });
        }
      },
      {
        id: 'user-subcollections', label: 'Portfolio, contracts, client galleries and saved work',
        run: function (ctx) {
          var ref = d().collection('users').doc(ctx.uid);
          var chain = Promise.resolve();
          ['portfolio', 'contracts', 'contractShares', 'showcaseGalleries',
           'developPresets', 'learningProgress',
           'completedNodes', 'commissions'].forEach(function (sub) {
            chain = chain.then(function () { return deleteSubcollection(ref, sub); });
          });
          /* Galleries and their capability shares carry annotation
             subcollections; delete both trees so no client link or
             client note survives account deletion. */
          ['galleries', 'galleryShares'].forEach(function (sub) {
            chain = chain.then(function () {
              return ref.collection(sub).get().then(function (snap) {
                var c = Promise.resolve();
                snap.forEach(function (g) {
                  c = c.then(function () { return deleteDocTree(g.ref, ['annotations']); });
                });
                return c;
              });
            });
          });
          return chain;
        }
      },
      {
        id: 'progress', label: 'Learning progress, XP and journey records',
        run: function (ctx) {
          var chain = Promise.resolve();
          chain = chain.then(function () {
            return deleteDocTree(d().collection('userJourney').doc(ctx.uid), ['levels']);
          });
          chain = chain.then(function () {
            return deleteDocTree(d().collection('guideProgress').doc(ctx.uid), ['chapters']);
          });
          chain = chain.then(function () { return d().collection('userSkills').doc(ctx.uid).delete(); });
          chain = chain.then(function () { return d().collection('reviews').doc(ctx.uid).delete(); });
          chain = chain.then(function () { return d().collection('leaderboard').doc(ctx.uid).delete(); });
          chain = chain.then(function () {
            return deleteSubcollection(d().collection('finalExamAttempts').doc(ctx.uid), 'attempts');
          });
          chain = chain.then(function () {
            return deleteQuery(d().collection('game_sessions').where('uid', '==', ctx.uid));
          });
          return chain;
        }
      },
      {
        id: 'requests', label: 'Pro and retake requests',
        run: function (ctx) {
          return d().collection('proRequests').doc(ctx.uid).delete()
            .then(function () { return d().collection('retakeRequests').doc(ctx.uid).delete(); });
        }
      },
      {
        id: 'social-graph', label: 'Network, signals and profile likes',
        run: function (ctx) {
          var chain = Promise.resolve();
          chain = chain.then(function () {
            return deleteQuery(d().collection('follows').where('followerUid', '==', ctx.uid));
          });
          chain = chain.then(function () {
            return deleteQuery(d().collection('follows').where('targetUid', '==', ctx.uid));
          });
          chain = chain.then(function () {
            return deleteQuery(d().collection('profileLikes').where('likerUid', '==', ctx.uid));
          });
          chain = chain.then(function () {
            return deleteQuery(d().collection('profileLikes').where('targetUid', '==', ctx.uid));
          });
          return chain;
        }
      },
      {
        id: 'notifications', label: 'Notifications',
        run: function (ctx) {
          return deleteSubcollection(d().collection('notifications').doc(ctx.uid), 'items');
        }
      },
      {
        id: 'posts', label: 'Posts and comments',
        run: function (ctx) {
          var chain = Promise.resolve();
          chain = chain.then(function () {
            return d().collection('posts').where('authorId', '==', ctx.uid).get()
              .then(function (snap) {
                var c = Promise.resolve();
                snap.forEach(function (p) {
                  c = c.then(function () { return deleteDocTree(p.ref, ['comments']); });
                });
                return c;
              });
          });
          if (d().collectionGroup) {
            chain = chain.then(function () {
              return deleteQuery(d().collectionGroup('comments').where('authorId', '==', ctx.uid));
            });
          }
          return chain;
        }
      },
      {
        id: 'feed', label: 'Signal posts, reactions and comments',
        run: function (ctx) {
          var chain = Promise.resolve();
          /* Own user-authored posts: delete (with reactions/comments). */
          chain = chain.then(function () {
            return d().collection('feedItems').where('actorUid', '==', ctx.uid).get()
              .then(function (snap) {
                var c = Promise.resolve();
                var anon = [];
                snap.forEach(function (item) {
                  var t = item.data().type;
                  if (t === 'post' || t === 'club_post' || t === 'suggestion') {
                    c = c.then(function () {
                      return deleteDocTree(item.ref, ['reactions', 'comments']);
                    });
                  } else {
                    anon.push(item.ref);
                  }
                });
                /* System items (Arena/duel/milestone posts): anonymize so
                   other operators' context doesn't break. */
                c = c.then(function () {
                  var bChain = Promise.resolve();
                  for (var i = 0; i < anon.length; i += 400) {
                    (function (chunk) {
                      bChain = bChain.then(function () {
                        var b = d().batch();
                        chunk.forEach(function (r) {
                          b.update(r, { actorName: DELETED_NAME, actorAvatar: '' });
                        });
                        return b.commit();
                      });
                    })(anon.slice(i, i + 400));
                  }
                  return bChain;
                });
                return c;
              });
          });
          if (d().collectionGroup) {
            chain = chain.then(function () {
              return deleteQuery(d().collectionGroup('comments').where('actorUid', '==', ctx.uid));
            });
            chain = chain.then(function () {
              return deleteCollectionGroupByDocId('reactions', ctx.uid);
            });
          }
          return chain;
        }
      },
      {
        id: 'suggestions', label: 'Suggestions and votes',
        run: function (ctx) {
          var chain = Promise.resolve();
          chain = chain.then(function () {
            return deleteQuery(d().collection('suggestions').where('authorUid', '==', ctx.uid));
          });
          chain = chain.then(function () { return deleteCollectionGroupByDocId('votes', ctx.uid); });
          chain = chain.then(function () { return deleteCollectionGroupByDocId('likes', ctx.uid); });
          return chain;
        }
      },
      {
        id: 'groups-seats', label: 'Group memberships and partner seat',
        run: function (ctx) {
          var chain = deleteCollectionGroupByDocId('members', ctx.uid);
          /* Partner seat release: member doc delete + seatsUsed -1,
             the exact pair the rules allow. */
          var partnerId = ctx.userDoc && ctx.userDoc.partnerId;
          if (partnerId) {
            chain = chain.then(function () {
              var pRef = d().collection('partners').doc(partnerId);
              var mRef = pRef.collection('members').doc(ctx.uid);
              return pRef.get().then(function (snap) {
                if (!snap.exists) return mRef.delete();
                var used = (snap.data().seatsUsed || 0) - 1;
                if (used < 0) used = 0;
                var b = d().batch();
                b.delete(mRef);
                b.update(pRef, {
                  seatsUsed: used,
                  updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                });
                return b.commit();
              });
            });
          }
          return chain;
        }
      },
      {
        id: 'instructor-enrollment', label: 'Instructor class enrollment and invite link',
        run: function (ctx) {
          var chain = Promise.resolve();
          /* Student side: delete my enrollment link docs. My own
             users doc is deleted last by the flow, so no field
             clearing is needed here. */
          chain = chain.then(function () {
            return deleteQuery(d().collection('instructorLinks').where('studentUid', '==', ctx.uid));
          });
          /* Instructor side: delete my students' link docs (their
             instructorId fields self-heal on their next load via the
             verify in instructor-links.js) and my public invite code. */
          chain = chain.then(function () {
            return deleteQuery(d().collection('instructorLinks').where('instructorUid', '==', ctx.uid));
          });
          chain = chain.then(function () {
            return deleteQuery(d().collection('instructorInviteCodes').where('instructorUid', '==', ctx.uid));
          });
          return chain;
        }
      },
      {
        id: 'founding', label: 'Founding 200 listing',
        run: function (ctx) {
          return d().collection('founding200').doc(ctx.uid).delete();
        }
      },
      {
        id: 'duels-anon', label: 'Duel history anonymized',
        run: function (ctx) {
          var chain = Promise.resolve();
          chain = chain.then(function () {
            return anonymizeQuery(
              d().collection('duels').where('challengerUid', '==', ctx.uid),
              { challengerName: DELETED_NAME, challengerAvatar: '' });
          });
          chain = chain.then(function () {
            return anonymizeQuery(
              d().collection('duels').where('opponentUid', '==', ctx.uid),
              { opponentName: DELETED_NAME, opponentAvatar: '' });
          });
          return chain;
        }
      },
      {
        id: 'profile-docs', label: 'Profile, public profile and username',
        run: function (ctx) {
          var chain = Promise.resolve();
          if (ctx.username) {
            chain = chain.then(function () {
              /* Tombstone, never release: a deleted operator's
                 username stays retired so nobody can claim it
                 and pose as the record built under it. */
              return d().collection('usernames').doc(ctx.username).update({
                retiredAt: firebase.firestore.FieldValue.serverTimestamp()
              }).catch(function () {});
            });
          }
          chain = chain.then(function () {
            return d().collection('publicProfiles').doc(ctx.uid).delete();
          });
          chain = chain.then(function () {
            return d().collection('users').doc(ctx.uid).delete();
          });
          return chain;
        }
      },
      {
        id: 'device', label: 'Saved work on this device',
        run: function () {
          DEVICE_KEYS.forEach(function (k) {
            try { localStorage.removeItem(k); } catch (e) {}
            try { sessionStorage.removeItem(k); } catch (e) {}
          });
          return Promise.resolve();
        }
      }
    ];
  }

  /* Run the full deletion. opts: { password, onStep(step, state) }
     Resolves { ok:true } or { ok:false, stage, completed:[ids],
     failed:{id,label,error}, remaining:[labels] }.
     The auth user is deleted only after every data step succeeds. */
  function runDeletion(opts) {
    opts = opts || {};
    var user = firebase.auth().currentUser;
    if (!user) return Promise.resolve({ ok: false, stage: 'no-user', completed: [], remaining: [] });
    var ctx = { uid: user.uid, user: user, userDoc: {}, username: '' };

    return Promise.resolve().then(function () {
      return reauthenticate(user, opts.password);
    }).then(function () {
      return db().collection('users').doc(ctx.uid).get();
    }).then(function (snap) {
      ctx.userDoc = snap.exists ? snap.data() : {};
      ctx.username = (ctx.userDoc.username || '').toLowerCase();
      var steps = buildSteps();
      var completed = [];
      var chain = Promise.resolve();
      var failure = null;
      steps.forEach(function (step, idx) {
        chain = chain.then(function () {
          if (failure) return;
          if (opts.onStep) opts.onStep(step, 'running');
          return step.run(ctx).then(function () {
            completed.push(step.id);
            if (opts.onStep) opts.onStep(step, 'done');
          }).catch(function (err) {
            failure = {
              id: step.id, label: step.label,
              error: (err && (err.code || err.message)) || String(err)
            };
            if (opts.onStep) opts.onStep(step, 'failed');
          });
        });
      });
      return chain.then(function () {
        if (failure) {
          var remaining = steps.slice(completed.length).map(function (s) { return s.label; });
          return { ok: false, stage: 'data', completed: completed, failed: failure, remaining: remaining };
        }
        return user.delete().then(function () {
          try { firebase.auth().signOut(); } catch (e) {}
          return { ok: true, completed: completed };
        }).catch(function (err) {
          return {
            ok: false, stage: 'auth', completed: completed,
            failed: { id: 'auth-delete', label: 'Sign-in account', error: (err && (err.code || err.message)) || String(err) },
            remaining: ['Sign-in account']
          };
        });
      });
    }).catch(function (err) {
      return {
        ok: false, stage: 'reauth', completed: [],
        failed: { id: 'reauth', label: 'Re-authentication', error: (err && (err.code || err.message)) || String(err) },
        remaining: buildSteps().map(function (s) { return s.label; })
      };
    });
  }

  window.CDDeleteAccount = {
    runDeletion: runDeletion,
    providerIds: providerIds,
    DELETED_NAME: DELETED_NAME
  };
})();
