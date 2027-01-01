const test = require('node:test');
const assert = require('node:assert/strict');
const { backdropOf } = require('../../public/shared-schema.js');

// `share` of 100 pixels in one colour, the rest see-through.
const image = ([r, g, b], share) => Array.from({ length: 100 }, (_, i) => (i < share ? [r, g, b, 255] : [0, 0, 0, 0])).flat();

test('an image without a background gets the one of white and black that it stands out on', () => {
  assert.equal(backdropOf(image([255, 255, 255], 30)), '#000000');
  assert.equal(backdropOf(image([90, 216, 150], 30)), '#000000'); // a light green line drawing
  assert.equal(backdropOf(image([10, 10, 10], 30)), '#ffffff');
  assert.equal(backdropOf(image([26, 80, 200], 30)), '#ffffff');
});

test('an image with a background of its own, or with nothing in it, gets none', () => {
  assert.equal(backdropOf(image([255, 0, 0], 100)), null);
  assert.equal(backdropOf(image([255, 0, 0], 99)), null);
  assert.equal(backdropOf(image([0, 0, 0], 0)), null);
});
