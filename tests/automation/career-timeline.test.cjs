const test = require('node:test');
const assert = require('node:assert');
const { careerTimeline } = require('../../public/shared-schema.js');

const NOW = new Date(2026, 11, 31);
const job = (id, startedOn, endedOn) => ({ id, startedOn, endedOn, current: !endedOn });

test('blocks follow the months and carry the turns of the year once', () => {
  const rows = careerTimeline([job('a', 'Aug 2025'), job('b', 'Sep 2024', 'Jul 2025'), job('c', 'Jul 2023', 'Aug 2024'), job('d', 'Apr 2020', 'Jun 2023')], NOW);
  assert.deepStrictEqual(rows.map((r) => r.years.map((y) => y.year)), [[2026], [2025], [2024], [2023, 2022, 2021, 2020]]);
  assert.ok(rows[0].size > rows[1].size && rows[3].size > rows[0].size);
  assert.ok(Math.abs(rows[0].years[0].at - 12 / 17) < 1e-9);
});

test('years that would touch are left out', () => {
  assert.deepStrictEqual(careerTimeline([job('a', 'Dec 2025')], NOW)[0].years.map((y) => y.year), [2026]);
  const [long] = careerTimeline([job('a', 'Mar 2001')], NOW);
  long.years.forEach((y, i) => assert.ok(!i || (y.at - long.years[i - 1].at) * long.size >= 24));
  assert.ok(long.years.length > 3);
});

test('overlapping jobs name a year only once', () => {
  const years = careerTimeline([job('a', 'Mar 2022'), job('b', 'Jun 2021', 'Dec 2025')], NOW).flatMap((r) => r.years.map((y) => y.year));
  assert.strictEqual(new Set(years).size, years.length);
});

test('dates that cannot be read, or that run backwards, still get a block', () => {
  for (const e of [job('a', '', ''), job('a', 'soon', 'later'), job('a', 'Aug 2025', 'Jan 2020'), { id: 'a' }]) {
    const [row] = careerTimeline([e], NOW);
    assert.ok(row.size > 0);
    assert.deepStrictEqual(row.years, []);
  }
  assert.deepStrictEqual(careerTimeline(null), []);
});
