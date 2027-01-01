const test = require('node:test');
const assert = require('node:assert');
const { careerTimeline } = require('../../public/shared-schema.js');

const NOW = new Date(2026, 11, 31);
const job = (id, startedOn, endedOn) => ({ id, startedOn, endedOn, current: !endedOn });

test('blocks follow the months and carry the turns of the year once', () => {
  const rows = careerTimeline([job('a', 'Aug 2025'), job('b', 'Sep 2024', 'Jul 2025'), job('c', 'Jul 2023', 'Aug 2024'), job('d', 'Apr 2020', 'Jun 2023')], NOW);
  assert.deepStrictEqual(rows.map((r) => r.years.map((y) => y.year)), [[2026], [2025], [2024], [2023, 2022, 2021, 2020]]);
  assert.ok(rows[0].size > rows[1].size && rows[3].size > rows[0].size);
  assert.ok(Math.abs(rows[1].years[0].at - 7 / 11) < 1e-9);
});

test('years that would touch are left out', () => {
  assert.deepStrictEqual(careerTimeline([job('a', 'Dec 2025')], NOW)[0].years.map((y) => y.year), [2026]);
  const [long] = careerTimeline([job('a', 'Mar 2001')], NOW);
  long.years.forEach((y, i) => assert.ok(!i || (y.at - long.years[i - 1].at) * long.size - y.up + long.years[i - 1].up >= 24));
  assert.ok(long.years.length > 3);
  assert.strictEqual(long.years[0].year, 2026);
  assert.strictEqual(long.years[long.years.length - 1].year, 2001);
});

test('a new year starts just below now and moves down every day', () => {
  const placeOf = (year, now) => {
    const [row] = careerTimeline([job('a', 'Aug 2025'), job('b', 'Sep 2024', 'Jul 2025')], now);
    const mark = row.years.find((y) => y.year === year);
    return mark && 61 + mark.at * row.size - mark.up; // pixels below "now"
  };
  assert.strictEqual(placeOf(2027, new Date(2026, 11, 31)), undefined);
  assert.strictEqual(Math.round(placeOf(2027, new Date(2027, 0, 1))), 28);
  let last = 27.9;
  for (let day = 1; day < 365; day++) {
    const place = placeOf(2027, new Date(2027, 0, day));
    assert.ok(place > last && place - last < 1, `day ${day}: ${last} to ${place}`);
    last = place;
  }
});

test('of two years that come too close, the first year of all stays', () => {
  const yearsOf = (from, to) => careerTimeline([job('a', from, to)], NOW)[0].years.map((y) => y.year);
  assert.deepStrictEqual(yearsOf('Nov 2020', 'Jun 2023'), [2023, 2022, 2020]);
});

test('no year touches another on any first of a month for 30 years', () => {
  for (let m = 0; m < 360; m++) {
    const rows = careerTimeline([job('a', 'Aug 2025'), job('b', 'Sep 2024', 'Jul 2025'), job('c', 'Apr 2020', 'Aug 2024')], new Date(2027, m, 1));
    let top = 0;
    let last = -Infinity;
    rows.forEach((row) => {
      row.years.forEach((y) => { const at = top + y.at * row.size - y.up; assert.ok(at - last >= 24 - 1e-9); last = at; });
      top += row.size;
    });
    assert.strictEqual(rows[0].years[0].year, 2027 + Math.floor(m / 12));
  }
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
