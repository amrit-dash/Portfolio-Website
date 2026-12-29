const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('../../public/shared-schema');

const contour = () => ({
  current: true,
  role: 'Automation Engineer',
  roles: [
    { id: 'role-1', name: 'Automation Engineer', date: 'Aug 2025 - Jul 2026' },
    { id: 'role-2', name: 'Internal Product Developer', date: 'Aug 2026 - Present' },
  ],
});
const ids = (roles) => roles.map((r) => r.id);

test('reads the dates already stored', () => {
  assert.deepEqual(S.parseSubRoleDate('Aug 2026 – Present'), { startedOn: 'Aug 2026', endedOn: '', current: true });
  assert.deepEqual(S.parseSubRoleDate('Aug 2026 - Present'), { startedOn: 'Aug 2026', endedOn: '', current: true });
  assert.deepEqual(S.parseSubRoleDate('Sep 2024 — Nov 2024'), { startedOn: 'Sep 2024', endedOn: 'Nov 2024', current: false });
  assert.deepEqual(S.parseSubRoleDate('Ongoing'), { startedOn: 'Ongoing', endedOn: '', current: false });
  assert.deepEqual(S.parseSubRoleDate('Present'), { startedOn: '', endedOn: '', current: true });
  assert.deepEqual(S.parseSubRoleDate(undefined), { startedOn: '', endedOn: '', current: false });
});

test('a written date reads back the same', () => {
  for (const range of [
    { startedOn: 'Aug 2026', endedOn: '', current: true },
    { startedOn: '', endedOn: '', current: true },
    { startedOn: 'Aug 2025', endedOn: 'Jul 2026', current: false },
    { startedOn: '', endedOn: 'Jul 2026', current: false },
    { startedOn: 'Aug 2025', endedOn: '', current: false },
    { startedOn: '', endedOn: '', current: false },
  ]) assert.deepEqual(S.parseSubRoleDate(S.formatSubRoleDate(range)), range);
});

test('the present sub-role comes first and the entry is not changed', () => {
  const entry = contour();
  assert.deepEqual(ids(S.orderSubRoles(entry)), ['role-2', 'role-1']);
  assert.deepEqual(ids(entry.roles), ['role-1', 'role-2']);
});

test('without a present sub-role, or in a past company, the order stays', () => {
  assert.deepEqual(ids(S.orderSubRoles({ ...contour(), current: false })), ['role-1', 'role-2']);
  assert.equal(S.presentSubRole({ ...contour(), current: false }), null);
  assert.deepEqual(S.orderSubRoles({ current: true }), []);
});

test('marking one present moves it first and ends the other', () => {
  const next = S.setPresentSubRole(contour(), 0);
  assert.deepEqual(next.roles.map((r) => [r.id, r.date]), [['role-1', 'Aug 2025 - Present'], ['role-2', 'Aug 2026']]);
});

test('marking none takes Present away and keeps the other dates', () => {
  const next = S.setPresentSubRole(contour(), -1);
  assert.deepEqual(next.roles.map((r) => r.date), ['Aug 2025 - Jul 2026', 'Aug 2026']);
  assert.equal(S.setPresentSubRole({ current: true, bullets: [] }, -1).roles, undefined);
});
