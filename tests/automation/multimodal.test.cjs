// What each image provider is asked for, with a fake fetch.
const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { generateImage, PROMPT_LIMIT } = require('../../functions/agent/multimodal');

const GEMINI = 'gemini-nano-banana-3';
const OPENAI = 'gpt-image-2.6-flare';
const DATA = Buffer.from('picture').toString('base64');
const RETIRED = [
  'gemini-2.5-flash-image-preview', 'gemini-2.0-flash-preview-image-generation', 'imagen-3.0-generate-002',
  'imagen-4.0-generate-001', 'dall-e-2', 'dall-e-3',
];

const realFetch = globalThis.fetch;
let calls, answer;
beforeEach(() => {
  calls = [];
  answer = (url) => Response.json(url.includes('openai')
    ? { data: [{ b64_json: DATA }] }
    : { candidates: [{ content: { parts: [{ text: 'Here' }, { inlineData: { data: DATA } }] } }] });
  globalThis.fetch = async (url, init) => { calls.push({ url, ...init, body: JSON.parse(init.body) }); return answer(url); };
});
afterEach(() => { globalThis.fetch = realFetch; });

const gemini = (model) => ({ gemini: { key: 'g-key', model }, prompt: 'A house.' });
const openai = (model) => ({ openai: { key: 'o-key', model }, prompt: 'A house.' });
const geminiUrl = (model) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=g-key`;

test('Gemini is asked for a picture with its default model', async () => {
  const made = await generateImage(gemini(null));
  assert.deepEqual([made.buffer.toString(), made.provider, made.model], ['picture', 'gemini', GEMINI]);
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].url, calls[0].method, calls[0].body], [geminiUrl(GEMINI), 'POST', {
    contents: [{ role: 'user', parts: [{ text: 'A house.' }] }], generationConfig: { responseModalities: ['IMAGE'] },
  }]);
});

test('OpenAI is asked for a picture without response_format', async () => {
  const made = await generateImage(openai(null));
  assert.deepEqual([made.buffer.toString(), made.provider, made.model], ['picture', 'openai', OPENAI]);
  assert.equal(calls.length, 1);
  assert.deepEqual([calls[0].url, calls[0].headers.Authorization], ['https://api.openai.com/v1/images/generations', 'Bearer o-key']);
  assert.deepEqual(calls[0].body, { model: OPENAI, prompt: 'A house.', n: 1, size: '1024x1024' });
});

test('a saved model that was shut down is replaced by the default', async () => {
  for (const model of RETIRED) {
    assert.equal((await generateImage(gemini(model))).model, GEMINI);
    assert.equal((await generateImage(openai(model))).model, OPENAI);
    const [first, second] = calls.splice(0);
    assert.deepEqual([first.url, second.body.model], [geminiUrl(GEMINI), OPENAI]);
  }
});

test('any other saved model is used as it is', async () => {
  assert.equal((await generateImage(gemini('gemini-other-image'))).model, 'gemini-other-image');
  assert.equal((await generateImage(openai('gpt-image-other'))).model, 'gpt-image-other');
  assert.deepEqual([calls[0].url, calls[1].body.model], [geminiUrl('gemini-other-image'), 'gpt-image-other']);
});

test('long prompts are cut at the limit of the provider', async () => {
  const prompt = 'x'.repeat(40000);
  await generateImage({ ...gemini(null), prompt });
  await generateImage({ ...openai(null), prompt });
  assert.deepEqual([calls[0].body.contents[0].parts[0].text.length, calls[1].body.prompt.length], [2000, 32000]);
  assert.deepEqual(PROMPT_LIMIT, { gemini: 2000, openai: 32000 });
});

test('no message names a model that was shut down', async () => {
  await assert.rejects(generateImage({ prompt: 'A house.' }), (error) => /No image-generation key/.test(error.message) && !/dall/i.test(error.message));
  answer = () => Response.json({ error: { message: 'refused' } }, { status: 400 });
  await assert.rejects(generateImage({ ...gemini(null), ...openai(null) }), (error) => /^Gemini: refused; OpenAI: refused$/.test(error.message));
});
