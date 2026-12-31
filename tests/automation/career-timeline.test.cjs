const test = require('node:test');
const assert = require('node:assert');
const { careerTimeline } = require('../../public/shared-schema.js');

const NOW = new Date(2026, 11, 31);
const job = (id, startedOn, endedOn) => ({ id, startedOn, endedOn, current: !endedOn });

test('blocks follow the months and carry the turns of the year once', () => {
  const rows = careerTimeline([job('a', 'Aug 2025'), job('b', 'Sep 2024', 'Jul 2025'), job('c', 'Jul 2023', 'Aug 2024'), job('d', 'Apr 2020', 'Jun 2023')], NOW);
  assert.deepStrictEqual(rows.map((r) => r.start), ['Aug ’25', 'Sep ’24', 'Jul ’23', 'Apr ’20']);
  assert.deepStrictEqual(rows.map((r) => r.years.map((y) => y.year)), [[2026], [2025], [2024], [2023, 2022, 2021]]);
  assert.ok(rows[0].height > rows[1].height && rows[3].height > rows[0].height);
  assert.ok(Math.abs(rows[0].years[0].at - 12 / 17) < 1e-9);
});

test('a year label that would touch the start label is left out', () => {
  const [row] = careerTimeline([job('a', 'Dec 2025')], NOW);
  assert.deepStrictEqual(row.years, []);
  assert.strictEqual(row.start, 'Dec ’25');
});

test('overlapping jobs name a year only once', () => {
  const years = careerTimeline([job('a', 'Mar 2022'), job('b', 'Jun 2021', 'Dec 2025')], NOW).flatMap((r) => r.years.map((y) => y.year));
  assert.strictEqual(new Set(years).size, years.length);
});

test('dates that cannot be read, or that run backwards, still get a block', () => {
  for (const e of [job('a', '', ''), job('a', 'soon', 'later'), job('a', 'Aug 2025', 'Jan 2020'), { id: 'a' }]) {
    const [row] = careerTimeline([e], NOW);
    assert.ok(row.height > 0);
    assert.deepStrictEqual([row.start, row.years], ['', []]);
  }
  assert.deepStrictEqual(careerTimeline(null), []);
});
