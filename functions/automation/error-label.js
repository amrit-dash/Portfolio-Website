// What may be logged about an unexpected error. Its message can quote repository text or a
// model's answer, so only the code or class name is used, and only when it looks like one.
function labelOf(error) {
  const { code, name } = error || {};
  return [code, name].map((value) => String(value ?? '')).find((value) => /^[\w/-]{1,60}$/.test(value)) || 'unknown';
}

module.exports = { labelOf };
