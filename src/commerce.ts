import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { z } from 'zod';
import type { Database, Query } from './db.ts';
import { dishes, restaurants, dishById, restaurantById, eta, safe } from './catalogue.ts';
import type { cartResult, Constraints, edit, filter, orderResult, Profile } from './schema.ts';

export class Problem extends Error {
  constructor(
    public code: string,
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}
export const token = () => randomBytes(32).toString('base64url');
export const digest = (value: string) => createHash('sha256').update(value).digest('hex');
type Cart = { lines: { id: string; quantity: number }[]; constraints: Constraints };
type Account = { id: string; profile: Profile; cart: Cart; revision: number };
type Quote = z.output<typeof cartResult>;
type Order = { id: string; quote: Quote; created: string; cancelled: boolean };
type Search = z.output<typeof filter>;
type Edit = z.output<typeof edit>;
const empty: Cart = { lines: [], constraints: {} };

export async function account(db: Query, owner: string, lock = false) {
  const {
    rows: [row],
  } = await db.query<Account>(
    'SELECT id, profile, cart, revision FROM accounts WHERE id=$1' + (lock ? ' FOR UPDATE' : ''),
    [owner],
  );
  if (!row) throw new Problem('UNAUTHORIZED', 'Sign in first.', 401);
  return row;
}

function quote(user: Account): Quote {
  const lines = user.cart.lines.map(({ id, quantity }) => {
    const item = dishById.get(id)!;
    return { ...item, quantity, eta_minutes: eta(item, user.profile) };
  });
  const limits = user.cart.constraints;
  const total = lines.reduce((sum, item) => sum + item.quantity * item.price, 0);
  const eta_minutes = Math.max(0, ...lines.map((item) => item.eta_minutes));
  const blocked =
    lines.some((item) => {
      const restaurant = restaurantById.get(item.restaurant_id)!;
      return (
        !restaurant.is_open || restaurant.city !== user.profile.city || !safe(item, user.profile, limits)
      );
    }) ||
    total > (limits.max_total ?? Infinity) ||
    eta_minutes > (limits.max_eta ?? Infinity);
  return {
    lines,
    total,
    eta_minutes,
    address: user.profile.address,
    revision: user.revision,
    budget: user.profile.budget,
    status: blocked ? 'blocked' : total > user.profile.budget ? 'over_budget' : 'ready',
  };
}

function resultingOrder(row: Order, now: number): z.output<typeof orderResult> {
  const seconds = (now - Number(row.created)) / 1000;
  const status = row.cancelled
    ? 'CANCELLED'
    : seconds < 8
      ? 'PLACED'
      : seconds < 20
        ? 'ACCEPTED'
        : seconds < 40
          ? 'PREPARING'
          : seconds < 65
            ? 'OUT_FOR_DELIVERY'
            : 'DELIVERED';
  return { order_id: row.id, status, placed_at: Number(row.created), quote: row.quote };
}

export function commerce(db: Database, now = Date.now) {
  async function search(owner: string, input: Search, menu = false) {
    const { profile } = await account(db, owner);
    const city = input.city ?? profile.city;
    const searchProfile = city === profile.city ? profile : { ...profile, city, location: undefined };
    const maxPrice = Math.min(input.max_price ?? Infinity, input.max_total ?? Infinity);
    return restaurants
      .filter(
        (row) =>
          row.city === city &&
          (row.is_open || menu) &&
          (!input.restaurant_id || row.id === input.restaurant_id) &&
          (!input.cuisine || row.cuisine.toLowerCase().includes(input.cuisine.toLowerCase())) &&
          (!input.query || row.name.toLowerCase().includes(input.query.toLowerCase())) &&
          row.rating >= (input.min_rating ?? 0),
      )
      .map(({ lat, lng, ...row }) => ({
        ...row,
        dishes: dishes
          .filter(
            (item) =>
              item.restaurant_id === row.id &&
              safe(item, profile, input) &&
              (!input.dish || item.name.toLowerCase().includes(input.dish.toLowerCase())) &&
              item.price <= maxPrice &&
              item.spice_level >= (input.min_spice ?? 0) &&
              item.spice_level <= (input.max_spice ?? 5),
          )
          .map((item) => ({ ...item, eta_minutes: eta(item, searchProfile) }))
          .filter((item) => item.eta_minutes <= (input.max_eta ?? Infinity))
          .sort((a, b) => a.eta_minutes - b.eta_minutes || b.rating - a.rating || a.price - b.price)
          .slice(0, menu ? 25 : 5),
      }))
      .filter((row) => menu || row.dishes.length > 0)
      .sort(
        (a, b) =>
          (a.dishes[0]?.eta_minutes ?? Infinity) - (b.dishes[0]?.eta_minutes ?? Infinity) ||
          b.rating - a.rating,
      )
      .slice(0, input.limit ?? 10);
  }
  async function challenge(tx: Query, owner: string, current: Quote, stage: number) {
    const confirmation_id = token();
    const expires_at = now() + 5 * 60_000;
    await tx.query(
      'INSERT INTO confirmations (digest,owner,revision,expires,stage,quote_digest) VALUES ($1,$2,$3,$4,$5,$6)',
      [
        digest(confirmation_id),
        owner,
        current.revision,
        expires_at,
        stage,
        digest(JSON.stringify(current)),
      ],
    );
    return { ...current, confirmation_id, expires_at };
  }
  async function lookupOrder(tx: Query, owner: string, id: string, lock = false) {
    const {
      rows: [row],
    } = await tx.query<Order>(
      'SELECT * FROM orders WHERE owner=$1 AND id=$2' + (lock ? ' FOR UPDATE' : ''),
      [owner, id],
    );
    if (!row) throw new Problem('ORDER_NOT_FOUND', 'Order not found.', 404);
    return row;
  }
  return {
    search,
    async view(owner: string) {
      return quote(await account(db, owner));
    },
    async edit(owner: string, input: Edit) {
      return db.transaction(async (tx) => {
        const user = await account(tx, owner, true);
        const item = dishById.get(input.dish_id);
        if (!item) throw new Problem('DISH_NOT_FOUND', 'Dish not found.', 404);
        const previous = user.cart.lines;
        let lines = [...previous];
        if (input.action === 'swap') {
          if (!lines.some((line) => line.id === input.replace_dish_id))
            throw new Problem('LINE_NOT_FOUND', 'The dish to replace is missing.');
          lines = lines.filter((line) => line.id !== input.replace_dish_id);
        }
        const differentRestaurant = lines.some(
          (line) => dishById.get(line.id)!.restaurant_id !== item.restaurant_id,
        );
        if (input.action !== 'remove' && differentRestaurant) {
          if (!input.switch_restaurant)
            throw new Problem(
              'RESTAURANT_SWITCH',
              'Confirm switching restaurants before clearing the cart.',
            );
          lines = [];
        }
        const existing = lines.find((line) => line.id === item.id);
        const quantity =
          input.action === 'add' ? (existing?.quantity ?? 0) + input.quantity : input.quantity;
        if (quantity > 50) throw new Problem('QUANTITY_LIMIT', 'Choose at most 50 of one dish.');
        lines = lines.filter((line) => line.id !== item.id);
        if (input.action !== 'remove') lines.push({ id: item.id, quantity });
        const old = user.cart.constraints;
        const next = input.constraints ?? {};
        const limits: Constraints = {
          ...old,
          ...next,
          allergens: [...new Set([...(old.allergens ?? []), ...(next.allergens ?? [])])],
        };
        if (old.exclude_dishes || next.exclude_dishes) {
          limits.exclude_dishes = [
            ...new Set([...(old.exclude_dishes ?? []), ...(next.exclude_dishes ?? [])]),
          ];
          if (limits.exclude_dishes.length > 20)
            throw new Problem('CART_CONSTRAINT', 'Too many dish exclusions for this cart.');
        }
        if (old.diet && next.diet) {
          const priority = ['nonveg', 'eggetarian', 'veg', 'jain'];
          limits.diet = priority.indexOf(old.diet) > priority.indexOf(next.diet) ? old.diet : next.diet;
        }
        if (old.max_total && next.max_total) limits.max_total = Math.min(old.max_total, next.max_total);
        if (old.max_eta && next.max_eta) limits.max_eta = Math.min(old.max_eta, next.max_eta);
        const cart = lines.length ? { lines, constraints: limits } : empty;
        const current = quote({ ...user, cart, revision: user.revision + 1 });
        if (current.status === 'blocked' && input.action !== 'remove')
          throw new Problem(
            'CART_CONSTRAINT',
            'This edit conflicts with diet, allergens, availability, budget cap or ETA.',
          );
        await tx.query('UPDATE accounts SET cart=$2, revision=revision+1 WHERE id=$1', [
          owner,
          JSON.stringify(cart),
        ]);
        return current;
      });
    },
    async preview(owner: string, approveBudget = false, expectedRevision?: number) {
      return db.transaction(async (tx) => {
        const current = quote(await account(tx, owner, true));
        if (!current.lines.length || current.status === 'blocked')
          throw new Problem('CART_UNAVAILABLE', 'Fix the cart before checkout.');
        if (expectedRevision !== undefined && expectedRevision !== current.revision)
          throw new Problem('CART_CHANGED', 'Your cart changed. Review the new total before approving.');
        if (current.status === 'over_budget' && !approveBudget)
          throw new Problem(
            'BUDGET_APPROVAL_REQUIRED',
            'The total exceeds the default budget. Ask the user before previewing.',
          );
        await tx.query('DELETE FROM confirmations WHERE owner=$1', [owner]);
        return challenge(tx, owner, current, 1);
      });
    },
    async place(owner: string, id: string) {
      return db.transaction(async (tx) => {
        const current = quote(await account(tx, owner, true));
        const {
          rows: [approval],
        } = await tx.query<{ revision: number; expires: string; stage: number; quote_digest: string }>(
          'SELECT revision, expires, stage, quote_digest FROM confirmations WHERE owner=$1 AND digest=$2',
          [owner, digest(id)],
        );
        if (
          !approval ||
          approval.revision !== current.revision ||
          Number(approval.expires) <= now() ||
          approval.quote_digest !== digest(JSON.stringify(current))
        )
          throw new Problem(
            'INVALID_CONFIRMATION',
            'Preview your current cart to get a fresh confirmation.',
          );
        if (!current.lines.length || current.status === 'blocked')
          throw new Problem('CART_UNAVAILABLE', 'Fix the cart before checkout.');
        await tx.query('DELETE FROM confirmations WHERE owner=$1', [owner]);
        if (current.total > 2000 && approval.stage === 1)
          return { second_confirmation: await challenge(tx, owner, current, 2) };
        const order = { id: randomUUID(), quote: current, created: String(now()), cancelled: false };
        await tx.query('INSERT INTO orders (id,owner,quote,created) VALUES ($1,$2,$3,$4)', [
          order.id,
          owner,
          JSON.stringify(current),
          order.created,
        ]);
        await tx.query('UPDATE accounts SET cart=$2,revision=revision+1 WHERE id=$1', [
          owner,
          JSON.stringify(empty),
        ]);
        return { order: resultingOrder(order, now()) };
      });
    },
    async track(owner: string, id: string) {
      return resultingOrder(await lookupOrder(db, owner, id), now());
    },
    async cancel(owner: string, id: string) {
      return db.transaction(async (tx) => {
        const row = await lookupOrder(tx, owner, id, true);
        const { status } = resultingOrder(row, now());
        if (!['PLACED', 'ACCEPTED', 'CANCELLED'].includes(status))
          throw new Problem('TOO_LATE', 'This order is already being prepared.');
        await tx.query('UPDATE orders SET cancelled=true WHERE owner=$1 AND id=$2', [owner, id]);
        return resultingOrder({ ...row, cancelled: true }, now());
      });
    },
    async orders(owner: string, limit = 20, offset = 0) {
      const { rows } = await db.query<Order>(
        'SELECT * FROM orders WHERE owner=$1 ORDER BY created DESC, id DESC LIMIT $2 OFFSET $3',
        [owner, limit, offset],
      );
      return rows.map((row) => resultingOrder(row, now()));
    },
  };
}
export type Commerce = ReturnType<typeof commerce>;
