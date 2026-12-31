const test = require('node:test');
const assert = require('node:assert');
const { headerLogoChoice, headerLogos } = require('../../public/shared-schema.js');

const roles = [{ id: 'a', logo: 'a.png' }, { id: 'b', logo: 'b.png' }, { id: 'c' }];
const entry = { logoPerRole: true, roles };

test('without a choice: the own logo, else the sub-role logos', () => {
  assert.deepStrictEqual(headerLogos(entry), ['a.png', 'b.png']);
  assert.deepStrictEqual(headerLogos({ ...entry, logo: 'own.png' }), ['own.png']);
  assert.deepStrictEqual(headerLogos({ ...entry, logo: 'own.png', headerLogo: 'all' }), ['a.png', 'b.png']);
});

test('a chosen sub-role is followed, also after its logo changes', () => {
  assert.deepStrictEqual(headerLogos({ ...entry, headerLogo: 'b' }), ['b.png']);
  assert.deepStrictEqual(headerLogos({ ...entry, headerLogo: 'b', roles: [roles[0], { id: 'b', logo: 'new.png' }] }), ['new.png']);
});

test('a choice without a picture falls back to all logos', () => {
  for (const headerLogo of ['own', 'c', 'gone']) assert.deepStrictEqual(headerLogos({ ...entry, headerLogo }), ['a.png', 'b.png']);
  assert.strictEqual(headerLogoChoice({ ...entry, headerLogo: 'gone' }), 'all');
  assert.deepStrictEqual(headerLogos(null), []);
});

test('one logo for the company: the choice does not matter', () => {
  assert.deepStrictEqual(headerLogos({ logo: 'own.png', roles, headerLogo: 'a' }), ['own.png']);
});
