import assert from 'node:assert/strict';
import { test } from 'node:test';
import { understand } from '../src/intent.ts';

test('a spicy request does not become a restaurant-name search', async (t) => {
  const originalKey = process.env.LLM_API_KEY;
  process.env.LLM_API_KEY = 'mock-test-key';
  t.after(() => {
    if (originalKey === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = originalKey;
  });

  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      usage: { prompt_tokens: 20, completion_tokens: 10 },
      choices: [
        {
          message: {
            tool_calls: [
              {
                function: {
                  arguments: JSON.stringify({
                    action: 'add',
                    search: { query: 'spicy', dish: 'spicy', max_price: 300, max_spice: 5 },
                    quantity: 1,
                  }),
                },
              },
            ],
          },
        },
      ],
    }),
  );

  const result = await understand(
    'Order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian',
    '',
    () => {},
  );
  assert.equal(result.action, 'add');
  assert.equal(result.search?.query, undefined);
  assert.equal(result.search?.dish, undefined);
  assert.equal(result.search?.min_spice, 4);
  assert.deepEqual(result.limits, { diet: 'veg', allergens: ['peanut'], max_total: 300, max_eta: 30 });
});

test('explicit chicken survives a model plan that drops or substitutes the food', async (t) => {
  const originalKey = process.env.LLM_API_KEY;
  process.env.LLM_API_KEY = 'mock-test-key';
  t.after(() => {
    if (originalKey === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = originalKey;
  });

  let modelDish: string | undefined;
  let modelCuisine: string | undefined;
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      choices: [
        {
          message: {
            tool_calls: [
              {
                function: {
                  arguments: JSON.stringify({
                    action: 'add',
                    search: { dish: modelDish, cuisine: modelCuisine, min_spice: 2 },
                  }),
                },
              },
            ],
          },
        },
      ],
    }),
  );

  for (modelDish of [undefined, 'masala dosa']) {
    const intent = await understand('some chicken dish spicy', '', () => {});
    assert.equal(intent.action, 'find');
    assert.equal(intent.search?.dish, 'chicken');
    assert.equal(intent.search?.min_spice, 4);
  }

  const exact = await understand('order Chettinad Chicken', '', () => {});
  assert.equal(exact.action, 'add');
  assert.equal(exact.search?.dish, 'chettinad chicken');
  const excluded = await understand(
    'I want to order something spicy but not dosa or chicken items.',
    '',
    () => {},
  );
  assert.equal(excluded.search?.dish, undefined);
  assert.equal(excluded.search?.min_spice, 4);
  assert.deepEqual(excluded.limits?.exclude_dishes, ['dosa', 'chicken']);
  const mild = await understand('suggest a little spicy chicken', '', () => {});
  assert.equal(mild.search?.min_spice, 2);
  assert.equal(mild.search?.max_spice, 3);
  modelCuisine = 'Jain';
  const jain = await understand('get me a light jain lunch', '', () => {});
  assert.equal(jain.search?.dish, undefined);
  assert.equal(jain.search?.cuisine, undefined);
  assert.equal(jain.limits?.diet, 'jain');
});

test('Genie rejects an invented dish and reports provider authentication fallback', async (t) => {
  const originalKey = process.env.LLM_API_KEY;
  process.env.LLM_API_KEY = 'mock-test-key';
  t.after(() => {
    if (originalKey === undefined) delete process.env.LLM_API_KEY;
    else process.env.LLM_API_KEY = originalKey;
  });
  let rejected = false;
  t.mock.method(globalThis, 'fetch', async () =>
    rejected
      ? new Response(null, { status: 401 })
      : Response.json({
          choices: [
            {
              message: {
                tool_calls: [
                  {
                    function: {
                      arguments: JSON.stringify({ action: 'add', search: { dish: 'dabeli' } }),
                    },
                  },
                ],
              },
            },
          ],
        }),
  );
  const sources: string[] = [];
  const result = await understand(
    'hmm, thinking',
    'spicy chicken dish',
    () => {},
    (source) => sources.push(source),
  );
  assert.equal(result.action, 'question');
  rejected = true;
  const fallback = await understand(
    'spicy chicken dish',
    '',
    () => {},
    (source) => sources.push(source),
  );
  assert.equal(fallback.search?.dish, 'chicken');
  assert.deepEqual(sources, ['local', 'fallback']);
});
