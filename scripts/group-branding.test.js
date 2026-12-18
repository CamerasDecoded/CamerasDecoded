// group-branding.test.js — Stage 3 fixtures: private/shared gates for
// member + nonmember, and the sample -> application -> tenant branding
// carry. Run: node scripts/group-branding.test.js
'use strict';
const assert = require('assert');
const B = require('./group-branding.js');

const member = { uid: 'm1', isMember: true };
const owner = { uid: 'o1', isOwner: true };
const nonmember = { uid: 'x1' };
const signedOut = null;

const priv = { type: 'cohort', partnerId: 'PART-1', visibility: 'private' };
const shared = { type: 'cohort', partnerId: 'PART-1', visibility: 'public' };
const legacy = { type: 'cohort', partnerId: 'PART-1' }; // no visibility

// Existing groups default private.
assert.strictEqual(B.modeForGroup(legacy), 'private');
assert.strictEqual(B.modeForGroup(null), 'private');
assert.strictEqual(B.visibilityForMode('shared'), 'public');
assert.strictEqual(B.visibilityForMode('private'), 'private');
assert.strictEqual(B.visibilityForMode('anything'), 'private');

// Private: members-only room/wall/posts/chat.
for (const gate of [B.canReadRoom, B.canReadWall, B.canReadPosts]) {
  assert.strictEqual(gate(priv, member), true);
  assert.strictEqual(gate(priv, owner), true);
  assert.strictEqual(gate(priv, nonmember), false);
  assert.strictEqual(gate(priv, signedOut), false);
  assert.strictEqual(gate(legacy, nonmember), false);
}
assert.strictEqual(B.canChat(priv, member), true);
assert.strictEqual(B.canChat(priv, nonmember), false);
assert.strictEqual(B.canPost(priv, nonmember), false);

// Shared: discoverable + readable room/wall/posts for anyone,
// chat/posting members-only.
for (const gate of [B.canReadRoom, B.canReadWall, B.canReadPosts]) {
  assert.strictEqual(gate(shared, member), true);
  assert.strictEqual(gate(shared, nonmember), true);
  assert.strictEqual(gate(shared, signedOut), true);
}
assert.strictEqual(B.canChat(shared, member), true);
assert.strictEqual(B.canChat(shared, nonmember), false);
assert.strictEqual(B.canChat(shared, signedOut), false);
assert.strictEqual(B.canPost(shared, member), true);
assert.strictEqual(B.canPost(shared, nonmember), false);

// Branding carry: sample choices survive, local images do not.
const sample = B.normalizeSample({
  name: 'Riverbend Photo', hostTitle: ' Lead Instructor ', slug: 'Riverbend Photo!', tagline: 'Shoot. Prove it.', town: 'Riverbend',
  room: 'private', audience: 'students', font: 'editorial',
  preset: 'institute',
  colors: { primary: '#2E7D5B', accent: 'red; } body{display:none',
            background: '#101410', nameText: '#f4f1ea' },
  hasLogo: true, hasBanner: false,
  logoDataUrl: 'data:image/png;base64,AAAA', evil: 'x'
});
assert.strictEqual(sample.room, 'private');
assert.strictEqual(sample.hostTitle, 'Lead Instructor');
assert.strictEqual(sample.slug, 'riverbend-photo');
assert.strictEqual(sample.colors.primary, '#2e7d5b');
assert.strictEqual(sample.colors.accent, '#8deb00'); // invalid -> default
assert.strictEqual(sample.hasLogo, true);
assert.strictEqual('logoDataUrl' in sample, false);
assert.strictEqual('evil' in sample, false);

const branding = B.brandingFromSample(sample, 'Riverbend Photo Co');
assert.strictEqual(branding.name, 'Riverbend Photo Co');
assert.strictEqual(branding.tagline, 'Shoot. Prove it.');
assert.strictEqual(branding.town, 'Riverbend');
assert.strictEqual(branding.audience, 'students');
assert.strictEqual(branding.font, 'editorial');
assert.strictEqual(branding.hostTitle, 'Lead Instructor');
assert.strictEqual(branding.slug, 'riverbend-photo');
assert.strictEqual(branding.logoUrl, '');   // local-only, honest
assert.strictEqual(branding.bannerUrl, '');
assert.strictEqual(branding.colors.background, '#101410');

// Stored branding sanitizes URLs + colors before painting.
const painted = B.normalizeBranding({
  name: 'X', logoUrl: 'javascript:alert(1)', bannerUrl: 'https://cdn.example/b.jpg',
  colors: { primary: '#123456' }
});
assert.strictEqual(painted.logoUrl, '');
assert.strictEqual(painted.bannerUrl, 'https://cdn.example/b.jpg');
assert.strictEqual(painted.colors.primary, '#123456');
assert.strictEqual(painted.colors.accent, '#8deb00');

// CSS vars land on the root, hex only.
const vars = {};
const fakeDoc = { documentElement: { style: { setProperty: (k, v) => { vars[k] = v; } } } };
B.applyBrandingVars(fakeDoc, branding);
assert.strictEqual(vars['--group-primary'], '#2e7d5b');
assert.strictEqual(vars['--partner-bg'], '#101410');
assert.ok(vars['--group-font'].indexOf('Georgia') > -1);

console.log('group-branding: all fixtures pass');

// Contrast guardrails (partner Save look, 2026-12-17).
const illegible = B.guardColors({ primary: '#101010', accent: '#c9a86a', background: '#0a0a0a', nameText: '#0d0d0d' });
assert.strictEqual(illegible.blocked, true); // primary nearly invisible
assert.strictEqual(illegible.adjusted, true); // name text auto-fixed
assert.strictEqual(illegible.colors.nameText, '#ffffff');
assert.ok(B.contrastRatio(illegible.colors.nameText, illegible.colors.background) >= 3);
const faint = B.guardColors({ primary: '#2a3a20', accent: '#c9a86a', background: '#101410', nameText: '#ffffff' });
assert.strictEqual(faint.blocked, false);
assert.ok(faint.messages.some(m => /faint/.test(m)));
const good = B.guardColors({ primary: '#8deb00', accent: '#c9a86a', background: '#08080a', nameText: '#ffffff' });
assert.strictEqual(good.blocked, false);
assert.strictEqual(good.adjusted, false);
assert.strictEqual(good.messages.length, 0);
const lightBg = B.guardColors({ primary: '#2e7d5b', accent: '#8a6d2f', background: '#f4f1ea', nameText: '#ffffff' });
assert.strictEqual(lightBg.colors.nameText, '#16161a');

// Background gradient: partner colours actually paint, light picks
// deepen until white room text stays readable.
const grad = B.gradientFor({ primary: '#4da3ff', accent: '#ff7b39', background: '#0a0f1a', nameText: '#ffffff' });
assert.ok(grad.css.indexOf('radial-gradient') > -1 && grad.css.indexOf('linear-gradient') > -1);
assert.notStrictEqual(grad.base, '#08080a');
const lightGrad = B.gradientFor({ primary: '#2e7d5b', accent: '#c9a86a', background: '#f4f1ea', nameText: '#16161a' });
assert.ok(B.contrastRatio('#ffffff', lightGrad.base) >= 4.5, 'white text readable on deepened base');
const gradVars = {};
B.applyBrandingVars({ documentElement: { style: { setProperty: (k, v) => { gradVars[k] = v; } } } }, branding);
assert.ok(gradVars['--group-gradient'].indexOf('gradient') > -1);
assert.ok(gradVars['--group-hero-gradient'].indexOf('gradient') > -1);
console.log('group-branding gradient: fixtures pass');

// Group link slugs.
assert.strictEqual(B.normalizeSlug('Northside Shooters!'), 'northside-shooters');
assert.strictEqual(B.slugFromName('Hartwell Institute'), 'hartwell-institute');
assert.strictEqual(B.validSlug('northside-shooters'), true);
assert.strictEqual(B.validSlug('admin'), false);       // reserved
assert.strictEqual(B.validSlug('ab'), false);          // too short
assert.strictEqual(B.validSlug('-northside'), false);
assert.strictEqual(B.validSlug('northside-'), false);
assert.strictEqual(B.validSlug('north--side'), false);
assert.strictEqual(B.groupLink('northside-shooters'), 'camerasdecoded.com/g/northside-shooters');
assert.strictEqual(B.normalizeSample({ slug: 'admin' }).slug, '');
console.log('group-branding slug tests passed');
