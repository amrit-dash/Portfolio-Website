const test = require('node:test');
const assert = require('node:assert');
const { headerLogoChoice, headerLogo } = require('../../public/shared-schema.js');

const roles = [{ id: 'c' }, { id: 'a', logo: 'a.png' }, { id: 'b', logo: 'b.png' }];
const entry = { logoPerRole: true, roles };

test('without a choice: the own logo, else that of the first sub-role with one', () => {
  assert.strictEqual(headerLogo(entry), 'a.png');
  assert.strictEqual(headerLogoChoice(entry), 'a');
  assert.strictEqual(headerLogo({ ...entry, logo: 'own.png' }), 'own.png');
  assert.strictEqual(headerLogo({ ...entry, headerLogo: 'all' }), 'a.png'); // a choice there was before
});

test('a chosen sub-role is followed, also after its logo changes', () => {
  assert.strictEqual(headerLogo({ ...entry, logo: 'own.png', headerLogo: 'b' }), 'b.png');
  assert.strictEqual(headerLogo({ ...entry, headerLogo: 'b', roles: [roles[1], { id: 'b', logo: 'new.png' }] }), 'new.png');
});

test('a choice without a picture falls back to one there is', () => {
  for (const choice of ['own', 'c', 'gone']) assert.strictEqual(headerLogo({ ...entry, headerLogo: choice }), 'a.png');
  assert.strictEqual(headerLogoChoice({ ...entry, headerLogo: 'own' }), 'own'); // so that the upload stays open
  assert.strictEqual(headerLogo({ logoPerRole: true, roles: [{ id: 'c' }] }), '');
  assert.strictEqual(headerLogo(null), '');
});

test('one logo for the company: the choice does not matter', () => {
  assert.strictEqual(headerLogo({ logo: 'own.png', roles, headerLogo: 'a' }), 'own.png');
});
