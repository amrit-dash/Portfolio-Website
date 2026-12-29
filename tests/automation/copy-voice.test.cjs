const { test } = require('node:test');
const assert = require('node:assert/strict');
const { plainDashes } = require('../../functions/copy-voice');
const { validateDraft } = require('../../functions/automation/drafter');

test('long dashes become hyphens, line breaks and hyphens stay', () => {
  assert.equal(plainDashes('Fast — and free'), 'Fast - and free');
  assert.equal(plainDashes('a—b, 2017–2021, 1 — 4'), 'a - b, 2017-2021, 1 - 4');
  assert.equal(plainDashes('- one\n- end-to-end'), '- one\n- end-to-end');
});

test('a drafted project has no long dash', () => {
  const raw = JSON.stringify({ title: 'Tool', cat: 'Web', type: '.app', desc: 'A tool — for notes.', tags: [], skills: [] });
  const draft = validateDraft({ raw, repo: { name: 'tool', url: 'https://github.com/a/tool' }, expertise: [] });
  assert.equal(draft.proposal.desc, 'A tool - for notes.');
});
