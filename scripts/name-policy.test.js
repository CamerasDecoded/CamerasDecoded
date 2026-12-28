// name-policy.test.js — impersonation / inappropriate-name
// table. Run: node scripts/name-policy.test.js
'use strict';
const assert = require('assert');
const P = require('./name-policy.js');

let n = 0;
function blockedUsername(u, ctx) {
  n++; assert.ok(P.usernameProblem(u, ctx), 'username should block: ' + u);
}
function allowedUsername(u, ctx) {
  n++; assert.strictEqual(P.usernameProblem(u, ctx), null, 'username should allow: ' + u);
}
function blockedDisplay(d, ctx) {
  n++; assert.ok(P.displayNameProblem(d, ctx), 'display should block: ' + JSON.stringify(d));
}
function allowedDisplay(d, ctx) {
  n++; assert.strictEqual(P.displayNameProblem(d, ctx), null, 'display should allow: ' + JSON.stringify(d));
}

/* --- Protected identities, every disguise --- */
[
  'signalkeeper', 'signal-keeper', 'thesignalkeeper',
  'signal.keeper', 'signal_keeper1', 'signalkeepercd',
  's1gnalkeeper', 'signaalkeeper', 'keeperofthesignal',
  'camerasdecoded', 'cameras-decoded', 'camerasdecoded1',
  'camerasdecodedhq', 'c4merasdec0ded', 'cynetis',
  'cynetis-7', 'cynetis7', 'realcynetis', 'marisolluna',
  'marisol.luna', 'kenjitanaka', 'vivianhart', 'zorasol',
  'zora.sol.official'
].forEach(u => blockedUsername(u));

[
  'The Signal Keeper', 'Signal Keeper', 'Cameras Decoded',
  'CamerasDecoded', 'Cynetis-7', 'Cynetis 7', 'Marisol Luna',
  'Kenji Tanaka', 'Vivian Hart', 'Zora Sol',
  'Thé Signal Keeper',           // accent fold
  'Signаl Keeper',               // Cyrillic а homoglyph
  'Cаmeras Decoded',             // Cyrillic а
  'Ｓｉｇｎａｌ Keeper',              // fullwidth
  'S1gnal Keeper', 'Signal-Keeper CD',
  'TheSignalKeeper', 'Official Cameras Decoded'
].forEach(d => blockedDisplay(d));

/* --- Official-role impersonation --- */
['admin', 'cdadmin', 'adminjohn', 'supportteam',
 'teamsupport', 'founder', 'cd.founder', 'official.cd',
 'moderator', 'cdstaff', 'securityteam'].forEach(u => blockedUsername(u));
['Admin', 'CD Support', 'Founder', 'Official Account',
 'Support Team', 'Staff'].forEach(d => blockedDisplay(d));

/* --- Inappropriate, incl. disguises --- */
['fuckyou', 'fuuuck', 'shithead', 'bitchplease', 'pornstar',
 'f4ggot', 'n1gger'].forEach(u => blockedUsername(u));
['Fuck You', 'Shit Head', 'Porn Star', 'Bitch', 'Rape',
 'f.u.c.k'].forEach(d => blockedDisplay(d));

/* --- Invisible / direction / symbol / contact / spam --- */
blockedDisplay('Alex\u200BKeeper');        // zero-width
blockedDisplay('Alex\u202EKeeper');        // RTL override
blockedDisplay('Alex\u0007Rivera');        // control char
blockedUsername('alex\u200Bkeeper');
blockedDisplay('📸📸📸');                  // emoji only
blockedDisplay('!!! ***');                 // symbol only
blockedDisplay('Alex 📸📸📸📸');           // symbol heavy
blockedDisplay('camerasdecoded.com');      // URL (also protected)
blockedDisplay('visit www.example.com');
blockedDisplay('alex@example.com');        // email
blockedDisplay('612-555-0147');            // phone-like
blockedDisplay('Call 6125550147');
blockedDisplay('Alexxxxx');                // repeat spam
blockedDisplay('Alex Alex Alex');
blockedUsername('alexxxxx');

/* --- Ordinary names survive (false-positive guards) --- */
['signal', 'keeper', 'camera', 'signalchaser', 'lightkeeper',
 'cameraguy', 'badminton', 'staffan', 'officially',
 'scunthorpe', 'grape', 'torpedo', 'essex', 'cumberland',
 'maya.shoots', 'lightchaser.jo', 'aperture.ann',
 'shutterbug.mike', 'alexrivera', 'dicksmith'].forEach(u => allowedUsername(u));
['Alex Rivera', 'Signal Chaser', 'Light Keeper',
 'Camera Guy', 'Dick Smith', 'Staffan Lind', 'José Alvarez',
 'Zoë Saldana', 'Mary-Kate Olsen', "O'Brien", 'Alex 📸',
 'Rheasa Otto', 'Jo Parker', 'Ann Reyes', 'Mike Doyle',
 'Maya Chen', 'Grace Hopper', 'Essex Shoots'].forEach(d => allowedDisplay(d));

/* --- Exceptions: owner/admin + unchanged existing --- */
allowedDisplay('TheSignalKeeper', { isAdmin: true });
allowedDisplay('Cameras Decoded', { role: 'admin' });
allowedUsername('signalkeeper', { isAdmin: true });
blockedDisplay('Fuck You', { isAdmin: true }); // admin ≠ inappropriate pass
allowedDisplay('TheSignalKeeper', { current: 'TheSignalKeeper' });
allowedUsername('signalkeeper', { current: 'signalkeeper' });
blockedDisplay('The Signal Keeper', { current: 'Alex Rivera' });

console.log('name-policy: ' + n + ' checks passed');

/* --- Bio/intro role claims --- */
['I am the Signal Keeper', "I'm Cynetis-7", 'Founder of Cameras Decoded',
 'Cameras Decoded founder', 'Official Marisol Luna', 'CD admin',
 'Admin for Cameras Decoded', 'The real Zora Sol'].forEach(t => {
  n++; assert.ok(P.claimProblem(t), 'claim should block: ' + t);
});
['Judged blind by the Signal Keeper every night',
 'Learning from Marisol Luna', 'I shoot portraits in Minneapolis',
 'Founder of my own studio', 'Fan of Cynetis-7 transmissions',
 'I build my portfolio inside Cameras Decoded'].forEach(t => {
  n++; assert.strictEqual(P.claimProblem(t), null, 'claim should allow: ' + t);
});
n++; assert.strictEqual(P.claimProblem('I build Cameras Decoded', { isAdmin: true }), null);
n++; assert.strictEqual(P.claimProblem('Founder of Cameras Decoded', { current: 'Founder of Cameras Decoded' }), null);

/* --- Club names + slugs --- */
n++; assert.ok(P.clubNameProblem('Signal Keeper Club'));
n++; assert.ok(P.clubNameProblem('Cameras Decoded Official'));
n++; assert.strictEqual(P.clubNameProblem('Signal Chasers'), null);
n++; assert.strictEqual(P.clubNameProblem('Light Keepers'), null);
n++; assert.ok(P.slugProblem('signal-keeper'));
n++; assert.ok(P.slugProblem('cameras-decoded-hq'));
n++; assert.strictEqual(P.slugProblem('signal-chasers'), null);
n++; assert.strictEqual(P.slugProblem('minneapolis-shooters'), null);

/* --- House avatar URLs + safe social names --- */
n++; assert.ok(P.isHouseAvatarUrl('https://camerasdecoded.com/cynetis-avatar.png'));
n++; assert.ok(P.isHouseAvatarUrl('/images/crew/marisol-luna.png'));
n++; assert.ok(P.isHouseAvatarUrl('https://camerasdecoded.com/images/crew/house-avatar.jpg?v=20261228a'));
n++; assert.strictEqual(P.isHouseAvatarUrl('https://res.cloudinary.com/x/image/upload/me.jpg'), false);
n++; assert.strictEqual(P.isHouseAvatarUrl('/cynetis-avatar.png', { isAdmin: true }), false);
n++; assert.strictEqual(P.safeDisplayName('The Signal Keeper'), '');
n++; assert.strictEqual(P.safeDisplayName('Alex Rivera'), 'Alex Rivera');

console.log('name-policy extended: ' + n + ' checks passed');
