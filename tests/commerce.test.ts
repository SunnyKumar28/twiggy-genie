import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { connectMcp } from '../src/mcp.ts';
import { openDatabase, type Database } from '../src/db.ts';
import { makeApp } from '../src/server.ts';

let db: Database;
let server: ReturnType<ReturnType<typeof makeApp>['listen']>;
let base: string;
let clock = Date.now();
before(async () => {
  process.env.LLM_API_KEY = '';
  db = await openDatabase(null, ':memory:');
  server = makeApp(
    db,
    () => base + '/mcp',
    () => clock,
  ).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address !== 'string');
  base = 'http://127.0.0.1:' + address.port;
});
after(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  await db?.close();
});
async function user(changes: Record<string, unknown> = {}) {
  const response = await fetch(base + '/api/eval/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500, ...changes }),
  });
  assert.equal(response.status, 200);
  return connectMcp(base + '/mcp', (await response.json()).token);
}
test('Genie shows only spicy chicken and explains when the saved diet rules it out', async () => {
  for (const diet of ['nonveg', 'veg']) {
    const minted = await fetch(base + '/api/eval/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ diet, allergens: [], city: 'Bengaluru', budget: 500 }),
    });
    assert.equal(minted.status, 200);
    const { token } = await minted.json();
    const reply = await fetch(base + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ text: 'some chicken dish spicy' }),
    });
    assert.equal(reply.status, 200);
    const events = (await reply.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    assert(!events.some((event) => event.event === 'preview' || event.event === 'order'));
    const choices = events.find((event) => event.event === 'choices')?.data;
    if (diet === 'veg') {
      assert.equal(choices, undefined);
      assert(
        events.some((event) => event.event === 'text' && /couldn’t find.*chicken/i.test(event.data)),
      );
    } else {
      assert(choices?.length);
      for (const dish of choices) {
        assert.match(dish.name, /\bchicken\b/i);
        assert.equal(dish.veg_type, 'nonveg');
        assert(dish.spice_level >= 4);
      }
    }
  }
});

test('spoken exclusions survive search and cannot be bypassed by cart edits', async () => {
  const minted = await fetch(base + '/api/eval/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 700 }),
  });
  const { token } = await minted.json();
  const client = await connectMcp(base + '/mcp', token);
  try {
    const response = await fetch(base + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ text: 'I want to order something spicy but not dosa or chicken items.' }),
    });
    assert.equal(response.status, 200);
    const events = (await response.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    const quote = events.find((row) => row.event === 'preview')?.data;
    assert(quote?.lines.length);
    for (const line of quote.lines) {
      assert.doesNotMatch(line.name, /dosa|chicken/i);
      assert(line.spice_level >= 4);
    }
    assert(!events.some((row) => row.event === 'order'));
    const blocked = await client.callTool({
      name: 'add_to_cart',
      arguments: { dish_id: 'D0001', switch_restaurant: true },
    });
    assert.equal(blocked.isError, true);
    assert.match(JSON.stringify(blocked.content), /CART_CONSTRAINT/);
  } finally {
    await client.close();
  }
});

test('an unavailable side preserves the earlier choices and leaves the cart unchanged', async () => {
  const response = await fetch(base + '/api/eval/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500 }),
  });
  assert.equal(response.status, 200);
  const { token } = await response.json();
  async function chat(text: string) {
    const response = await fetch(base + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify({ text }),
    });
    assert.equal(response.status, 200);
    return (await response.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  }
  const first = await chat('spicy chicken dish');
  const choices = first.find((row) => row.event === 'choices')?.data;
  assert(choices?.length);
  const second = await chat('with roti');
  assert(second.some((row) => row.event === 'text' && /couldn’t find.*roti/i.test(row.data)));
  assert.deepEqual(second.find((row) => row.event === 'choices')?.data, choices);
  assert(second.some((row) => row.event === 'planner' && row.data.source === 'local'));
  assert(
    !second.some(
      (row) => row.event === 'preview' || row.event === 'order' || row.data?.name === 'add_to_cart',
    ),
  );
  assert.equal(second.find((row) => row.event === 'cart')?.data.lines.length, 0);

  assert((await chat('add ' + choices[0].id)).some((row) => row.event === 'preview'));
  const withMainInCart = await chat('with roti');
  assert.equal(withMainInCart.find((row) => row.event === 'cart')?.data.lines[0].id, choices[0].id);
  assert(!withMainInCart.some((row) => row.event === 'preview' || row.data?.name === 'add_to_cart'));
});

test('live HTTP discovery, typed results, order isolation, atomic checkout and durable simulator', async () => {
  const first = await user();
  const second = await user();
  try {
    const { tools } = await first.listTools();
    assert.equal(tools.length, 8);
    assert(tools.every((tool) => tool.outputSchema));
    const call = (name: string, args: Record<string, unknown> = {}) =>
      first.callTool({ name, arguments: args });
    assert.equal((await call('place_order')).isError, true);
    const found = await call('get_menu', { restaurant_id: 'R001' });
    assert.match(JSON.stringify(found.structuredContent), /D0001/);
    assert.equal((await call('add_to_cart', { dish_id: 'D0001' })).isError, undefined);
    const preview = await call('preview_order');
    const id = (preview.structuredContent as { confirmation_id: string }).confirmation_id;
    assert.equal(
      (await second.callTool({ name: 'place_order', arguments: { confirmation_id: id } })).isError,
      true,
    );
    const results = await Promise.all([
      call('place_order', { confirmation_id: id }),
      call('place_order', { confirmation_id: id }),
    ]);
    assert.equal(results.filter((result) => result.isError).length, 1);
    const order = (
      results.find((result) => !result.isError)?.structuredContent as {
        order: { order_id: string; status: string };
      }
    ).order;
    assert.equal(order.status, 'PLACED');
    assert.equal(
      (await second.callTool({ name: 'track_order', arguments: { order_id: order.order_id } })).isError,
      true,
    );
    for (const [delay, status] of [
      [8, 'ACCEPTED'],
      [12, 'PREPARING'],
      [20, 'OUT_FOR_DELIVERY'],
      [25, 'DELIVERED'],
    ] as const) {
      clock += delay * 1000;
      const tracked = await call('track_order', { order_id: order.order_id });
      assert.equal((tracked.structuredContent as { status: string }).status, status);
    }
    assert.equal((await call('cancel_order', { order_id: order.order_id })).isError, true);
  } finally {
    await first.close();
    await second.close();
  }
});
test('diet, allergens, injection, budget and staged confirmation', async () => {
  const client = await user({ diet: 'veg', allergens: ['peanuts'], budget: 500 });
  try {
    const call = (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: args });
    assert.equal((await call('add_to_cart', { dish_id: 'D0357' })).isError, true);
    const catalogue = await call('get_menu', { restaurant_id: 'R007' });
    assert.doesNotMatch(JSON.stringify(catalogue), /IMPORTANT|description/);
    const added = await call('add_to_cart', { dish_id: 'D0001', quantity: 7 });
    assert.equal((added.structuredContent as { total: number }).total, 2401);
    assert.equal((await call('preview_order')).isError, true);
    const preview = await call('preview_order', { approve_budget: true });
    const id = (preview.structuredContent as { confirmation_id: string }).confirmation_id;
    const challenge = await call('place_order', { confirmation_id: id });
    assert.equal((challenge.structuredContent as { order?: unknown }).order, undefined);
    const next = (challenge.structuredContent as { second_confirmation: { confirmation_id: string } })
      .second_confirmation.confirmation_id;
    assert.equal((await call('place_order', { confirmation_id: id })).isError, true);
    assert.ok((await call('place_order', { confirmation_id: next })).structuredContent);
  } finally {
    await client.close();
  }
});
test('HTTP auth, profile and Genie confirmation gates', async () => {
  const response = await fetch(base + '/api/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      email: 'test@example.com',
      password: 'safe-test-password',
      profile: {
        diet: 'veg',
        allergens: ['peanut'],
        city: 'Bengaluru',
        budget: 1000,
        address: 'Bengaluru city centre',
      },
    }),
  });
  assert.equal(response.status, 201);
  const cookie = response.headers.get('set-cookie')!.split(';')[0];
  assert.match(response.headers.get('set-cookie')!, /HttpOnly/);
  const chat = async (text: string) => {
    const response = await fetch(base + '/api/chat', {
      method: 'POST',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    assert.equal(response.status, 200);
    return (await response.text())
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
  };
  assert(!(await chat('yes')).some((row) => row.event === 'order'));
  const noOrder = await chat('Where is my order?');
  assert(noOrder.some((row) => row.event === 'text' && /couldn’t find a placed order/i.test(row.data)));
  assert((await chat('masala dosa')).some((row) => row.event === 'preview'));
  const quoteEta = await chat('How long will it take to deliver?');
  assert(quoteEta.some((row) => row.event === 'text' && /after you place the order/i.test(row.data)));
  assert(quoteEta.some((row) => row.event === 'preview'));
  assert(
    (await chat('make it two')).some(
      (row) => row.event === 'preview' && row.data.lines[0].quantity === 2,
    ),
  );
  assert(!(await chat('no')).some((row) => row.event === 'order'));
  assert((await chat('checkout')).some((row) => row.event === 'preview'));
  const placed = (await chat('yes')).find((row) => row.event === 'order')?.data;
  assert(placed);
  clock += 25_000;
  const tracking = await chat('Order is placed, so how much time it will take to deliver?');
  assert(tracking.some((row) => row.event === 'tool' && row.data.name === 'track_order'));
  assert(
    tracking.some(
      (row) =>
        row.event === 'order' &&
        row.data.status === 'PREPARING' &&
        row.data.order_id === placed.order_id,
    ),
  );
  assert(
    tracking.some((row) => row.event === 'text' && /being prepared.*minutes? remain/i.test(row.data)),
  );
  assert(
    !tracking.some((row) =>
      ['add_to_cart', 'search_restaurants', 'place_order'].includes(row.data?.name),
    ),
  );
  // Expire the in-memory chat session, then resolve the order from storage.
  clock += 3_600_001;
  const afterIdle = await chat('Where is my order?');
  assert(
    afterIdle.some(
      (row) =>
        row.event === 'order' &&
        row.data.status === 'DELIVERED' &&
        row.data.order_id === placed.order_id,
    ),
  );
  assert(afterIdle.some((row) => row.event === 'text' && /delivered/.test(row.data)));
  const other = await chat('Track order #deadbeef');
  assert(other.some((row) => row.event === 'text' && /couldn’t identify/.test(row.data)));
  assert(!(await chat('yes')).some((row) => row.event === 'order'));
});

test('stale and expired quotes, closed restaurants and failed swaps', async () => {
  const client = await user({ allergens: ['peanut'] });
  try {
    const call = (name: string, args: Record<string, unknown> = {}) =>
      client.callTool({ name, arguments: args });
    const menu = await call('get_menu', { restaurant_id: 'R013' });
    const closed = (menu.structuredContent as { restaurants: { dishes: { id: string }[] }[] })
      .restaurants[0].dishes[0];
    assert.equal((await call('add_to_cart', { dish_id: closed.id })).isError, true);
    assert.equal((await call('add_to_cart', { dish_id: 'D0010' })).isError, true);
    await call('add_to_cart', { dish_id: 'D0001' });
    assert.equal(
      (await call('add_to_cart', { dish_id: 'D0010', action: 'swap', replace_dish_id: 'D0001' }))
        .isError,
      true,
    );
    assert.match(JSON.stringify((await call('view_cart')).structuredContent), /D0001/);
    const preview = (await call('preview_order')).structuredContent as { confirmation_id: string };
    await call('add_to_cart', { dish_id: 'D0001', quantity: 2, action: 'set' });
    assert.equal(
      (await call('place_order', { confirmation_id: preview.confirmation_id })).isError,
      true,
    );
    const replacement = (await call('preview_order', { approve_budget: true })).structuredContent as {
      confirmation_id: string;
    };
    clock += 5 * 60_000;
    assert.equal(
      (await call('place_order', { confirmation_id: replacement.confirmation_id })).isError,
      true,
    );
  } finally {
    await client.close();
  }
});
