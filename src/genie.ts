import { z } from 'zod';
import { connectMcp } from './mcp.ts';
import { understand } from './intent.ts';
import { dishIsExcluded } from './catalogue.ts';
import {
  cartResult,
  orderResult,
  placementResult,
  previewResult,
  restaurantResult,
  type Constraints,
} from './schema.ts';

export type Emit = (event: string, data: unknown) => void;
type Cart = z.output<typeof cartResult>;
type Preview = z.output<typeof previewResult>;
type Order = z.output<typeof orderResult>;
type Choice = z.output<typeof restaurantResult>['dishes'][number];
const restaurantList = z.object({ restaurants: z.array(restaurantResult) });
type Pending =
  | { kind: 'budget'; cart: Cart }
  | { kind: 'preview' | 'high'; quote: Preview }
  | { kind: 'cancel'; id: string };
export type Conversation = {
  pending?: Pending;
  limits: Constraints;
  history: string;
  choices: Choice[];
  order?: Order;
  running: boolean;
  touched: number;
};
export const conversation = (): Conversation => ({
  limits: {},
  history: '',
  choices: [],
  running: false,
  touched: Date.now(),
});
const affirmative = /^(yes|yep|yeah|confirm|haan|han|हाँ)(?:[.! ]*)$/i;
const orderStatusText: Record<Order['status'], string> = {
  PLACED: 'placed',
  ACCEPTED: 'accepted',
  PREPARING: 'being prepared',
  OUT_FOR_DELIVERY: 'out for delivery',
  DELIVERED: 'delivered',
  CANCELLED: 'cancelled',
};

function isTrackingQuestion(text: string) {
  return (
    /\b(?:track (?:my |the )?order|order status|status of (?:my |the )?order|delivery status|where(?:'s| is) (?:my order|the order|it)|has (?:my |the )?order (?:arrived|been delivered)|(?:time|minutes?) (?:left|remaining)|(?:kab tak|kitna time)\b)/i.test(
      text,
    ) ||
    (/\b(?:how long|how much time|when|eta)\b/i.test(text) &&
      /\b(?:order|arrive|deliver(?:y|ed)?|reach|take|ready)\b/i.test(text))
  );
}

export async function runGenie(options: {
  url: string;
  bearer: string;
  text: string;
  state: Conversation;
  emit: Emit;
  orders: () => Promise<Order[]>;
  now?: () => number;
}) {
  const { url, bearer, text, state, emit, orders, now = Date.now } = options;
  const client = await connectMcp(url, bearer);
  const say = (message: string) => emit('text', message);
  async function call<S extends z.ZodType>(
    name: string,
    args: Record<string, unknown>,
    schema: S,
  ): Promise<z.output<S>> {
    emit('tool', { name, status: 'running' });
    const result = await client.callTool({ name, arguments: args });
    const raw = result.content as { type: string; text?: string }[] | undefined;
    if (result.isError) {
      emit('tool', { name, status: 'failed' });
      const error = JSON.parse(raw?.[0]?.text ?? '{}');
      throw new Error(error.message ?? 'The tool could not complete this action.');
    }
    const data = schema.parse(result.structuredContent);
    emit('tool', { name, status: 'done' });
    return data;
  }
  const view = () => call('view_cart', {}, cartResult);
  async function dishesAt(restaurantId: string, dish: string) {
    const { restaurants } = await call(
      'get_menu',
      { ...state.limits, restaurant_id: restaurantId, dish },
      restaurantList,
    );
    return restaurants[0]?.is_open ? restaurants[0].dishes : [];
  }
  async function preview(approvedRevision?: number) {
    const cart = await view();
    emit('cart', cart);
    if (!cart.lines.length) return say('Your cart is empty. What would you like to order?');
    if (cart.lines.some((line) => dishIsExcluded(line.name, state.limits.exclude_dishes))) {
      return say('Your cart still contains a dish you asked to exclude. Remove it before checking out.');
    }
    if (cart.status === 'over_budget' && approvedRevision === undefined) {
      state.pending = { kind: 'budget', cart };
      return say(
        'Your total is ₹' +
          cart.total +
          ', above your ₹' +
          cart.budget +
          ' default budget. Shall I use this total for this cart?',
      );
    }
    const quote = await call(
      'preview_order',
      {
        approve_budget: approvedRevision !== undefined,
        expected_revision: approvedRevision ?? cart.revision,
      },
      previewResult,
    );
    state.pending = { kind: 'preview', quote };
    emit('preview', publicQuote(quote));
    say(
      'Your cart contains ' +
        quote.lines.map((line) => line.quantity + ' × ' + line.name).join(', ') +
        '. Your total is ₹' +
        quote.total +
        ' with an estimated delivery time of ' +
        quote.eta_minutes +
        ' minutes. Place this order?',
    );
  }
  try {
    const message = text.trim();
    const pending = state.pending;
    if (isTrackingQuestion(message)) {
      emit('planner', { source: 'local' });
      const reference =
        message.match(/\b([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})\b/i)?.[1] ??
        message.match(/\border\s*#?\s*([a-f0-9]{8})\b/i)?.[1];
      if (
        !reference &&
        pending &&
        'quote' in pending &&
        !/\b(?:track|status|where|placed|already)\b/i.test(message)
      ) {
        emit('preview', publicQuote(pending.quote));
        return say(
          `The dishes in this preview have an estimated delivery time of ${pending.quote.eta_minutes} minutes after you place the order.`,
        );
      }
      const recent = await orders();
      const matches = reference
        ? recent.filter((order) => order.order_id.toLowerCase().startsWith(reference.toLowerCase()))
        : [];
      if (reference && matches.length !== 1)
        return say(
          'I couldn’t identify an order with that number in your order history. Could you check it?',
        );
      const selected = reference
        ? matches[0]
        : (recent.find((order) => order.order_id === state.order?.order_id) ?? recent[0]);
      if (!selected)
        return say(
          'I couldn’t find a placed order in your account yet. I can estimate delivery for a dish before you order.',
        );
      const order = await call('track_order', { order_id: selected.order_id }, orderResult);
      state.order = order;
      emit('order', order);
      const label = `Order #${order.order_id.slice(0, 8)} is ${orderStatusText[order.status]}.`;
      if (['DELIVERED', 'CANCELLED'].includes(order.status)) return say(label);
      const minutes = Math.ceil((order.placed_at + order.quote.eta_minutes * 60_000 - now()) / 60_000);
      return say(
        minutes > 0
          ? `${label} Based on the checkout estimate, about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} remain.`
          : `${label} The checkout estimate has passed, and there’s no updated delivery time yet.`,
      );
    }
    state.pending = undefined;
    if (affirmative.test(message)) {
      if (!pending) return say('There’s no pending approval. Say “checkout” to review your cart.');
      if (pending.kind === 'cancel') {
        state.order = await call('cancel_order', { order_id: pending.id }, orderResult);
        emit('order', state.order);
        return say('Your order was cancelled.');
      }
      if (pending.kind === 'budget') {
        const current = await view();
        if (current.revision !== pending.cart.revision)
          return say('Your cart changed. Say “checkout” to review the new total.');
        return await preview(pending.cart.revision);
      }
      const result = await call(
        'place_order',
        { confirmation_id: pending.quote.confirmation_id },
        placementResult,
      );
      if (result.second_confirmation) {
        state.pending = { kind: 'high', quote: result.second_confirmation };
        emit('preview', publicQuote(result.second_confirmation));
        return say(
          'This order costs ₹' +
            result.second_confirmation.total +
            '. Please confirm again before I place it.',
        );
      }
      if (!result.order) throw new Error('The order was not returned.');
      state.order = result.order;
      state.limits = {};
      state.choices = [];
      emit('order', result.order);
      emit('cart', await view());
      return say('Your order is placed. You can follow its status here.');
    }
    if (/^(no|no thanks|not yet|nahi)[.! ]*$/i.test(message) && pending)
      return say('Approval declined. Your cart is still available.');
    const chosenId = message.match(/^add (D[0-9]{4})$/i)?.[1]?.toUpperCase();
    if (chosenId && state.choices.some((item) => item.id === chosenId)) {
      await call('add_to_cart', { dish_id: chosenId, constraints: state.limits }, cartResult);
      return await preview();
    }
    // A side dish refers to the cart or to the dishes already shown.
    const side = message
      .match(/^(?:(?:and|along)\s+)?with\s+(?!(?:no|less|more|extra|fewer)\b)(.+)/i)?.[1]
      ?.replace(/[.!?]+$/, '')
      .replace(/\s+(?:please|too|as well)$/i, '')
      .trim();
    if (side) {
      emit('planner', { source: 'local' });
      const cart = await view();
      emit('cart', cart);
      if (cart.lines.length) {
        const matches = (await dishesAt(cart.lines[0].restaurant_id, side)).filter(
          (item) => item.price + cart.total <= (state.limits.max_total ?? Infinity),
        );
        if (!matches.length) {
          return say(
            `I couldn’t find “${side}” at your cart’s restaurant within your filters. Your cart is unchanged.`,
          );
        }
        state.choices = matches.slice(0, 5);
        emit('choices', state.choices);
        return say(`I found “${side}” at your cart’s restaurant. Choose an option to add it.`);
      }
      if (!state.choices.length) return say(`Which dish would you like to have with “${side}”?`);
      const sidePrices = new Map<string, number>();
      for (const id of new Set(state.choices.map((choice) => choice.restaurant_id))) {
        const matches = await dishesAt(id, side);
        if (matches.length) sidePrices.set(id, Math.min(...matches.map((item) => item.price)));
      }
      const pairings = state.choices.filter(
        (choice) =>
          choice.price + (sidePrices.get(choice.restaurant_id) ?? Infinity) <=
          (state.limits.max_total ?? Number.MAX_SAFE_INTEGER),
      );
      if (!pairings.length) {
        emit('choices', state.choices);
        return say(
          `I couldn’t find “${side}” at the restaurants shown. You can still choose one of those dishes or ask for another side.`,
        );
      }
      state.choices = pairings;
      emit('choices', pairings);
      return say(
        `These options have “${side}” on the same menu. Choose a main dish first, then choose your side.`,
      );
    }
    state.choices = [];
    const intent = await understand(
      message,
      state.history,
      (usage) => emit('usage', usage),
      (source) => emit('planner', { source }),
    );
    state.history = (state.history + '\n' + message).slice(-1000);
    if (intent.action === 'question') {
      emit('decision', { action: 'clarify' });
      return say(intent.question ?? 'What would you like to order?');
    }
    if (intent.action === 'cancel') {
      if (!state.order) return say('Which order would you like to cancel?');
      state.pending = { kind: 'cancel', id: state.order.order_id };
      return say('Cancel your latest order?');
    }
    if (intent.action === 'cart') {
      const cart = await view();
      emit('cart', cart);
      return say(cart.lines.length ? 'Your cart totals ₹' + cart.total + '.' : 'Your cart is empty.');
    }
    if (intent.action === 'checkout') return await preview();
    const incoming = intent.limits ?? {};
    const previous = state.limits;
    state.limits = {
      ...previous,
      ...incoming,
      allergens: [...new Set([...(previous.allergens ?? []), ...(incoming.allergens ?? [])])],
    };
    const exclusions = [
      ...new Set([...(previous.exclude_dishes ?? []), ...(incoming.exclude_dishes ?? [])]),
    ];
    if (exclusions.length > 20) {
      state.limits = previous;
      return say('That adds too many exclusions to this order. Which foods should I rule out first?');
    }
    if (exclusions.length) state.limits.exclude_dishes = exclusions;
    if (previous.max_total && incoming.max_total)
      state.limits.max_total = Math.min(previous.max_total, incoming.max_total);
    if (previous.max_eta && incoming.max_eta)
      state.limits.max_eta = Math.min(previous.max_eta, incoming.max_eta);
    const cart = await view();
    if (intent.action === 'add' && cart.lines.some((line) => dishIsExcluded(line.name, exclusions))) {
      emit('cart', cart);
      return say(
        'Your cart still contains a dish you asked to exclude. Remove it, then I can look for a match.',
      );
    }
    if (intent.action === 'quantity') {
      if (cart.lines.length !== 1) {
        emit('decision', { action: 'clarify' });
        return say(
          cart.lines.length ? 'Which dish should I change?' : 'Which dish would you like me to add?',
        );
      }
      await call(
        'add_to_cart',
        {
          dish_id: cart.lines[0].id,
          quantity: intent.quantity,
          action: 'set',
          constraints: state.limits,
        },
        cartResult,
      );
      return await preview();
    }
    if (intent.action === 'usual') {
      const last = (await orders()).find((order) => order.status === 'DELIVERED');
      if (!last) return say('You don’t have a delivered order to repeat yet.');
      if (cart.lines.length)
        return say('Your cart already has items. Finish or clear it to repeat your usual.');
      if (last.quote.lines.length !== 1)
        return say('Your last order had several dishes. Which one would you like again?');
      const line = last.quote.lines[0];
      await call(
        'add_to_cart',
        { dish_id: line.id, quantity: line.quantity, constraints: state.limits },
        cartResult,
      );
      return await preview();
    }
    if (intent.action === 'swap' && cart.lines.length !== 1) {
      emit('decision', { action: 'clarify' });
      return say('Which dish should I swap?');
    }
    const old = intent.action === 'swap' ? cart.lines[0] : undefined;
    const search = { ...intent.search, ...state.limits };
    if (old) {
      search.restaurant_id = old.restaurant_id;
      if (search.dish && old.name.toLowerCase().includes(search.dish.toLowerCase())) delete search.dish;
      search.max_spice = Math.min(search.max_spice ?? 5, old.spice_level - 1);
      if (search.max_spice < 0) return say('This dish is already at the mildest spice level.');
    }
    const quantity = old?.quantity ?? intent.quantity ?? 1;
    const available =
      state.limits.max_total === undefined
        ? undefined
        : state.limits.max_total - cart.total + (old ? old.price * old.quantity : 0);
    if (available !== undefined && available < quantity)
      return say('There’s no room left within your total budget.');
    if (available !== undefined)
      search.max_price = Math.min(search.max_price ?? Infinity, Math.floor(available / quantity));
    const result = await call('search_restaurants', search, restaurantList);
    const choices = result.restaurants.flatMap((restaurant) =>
      restaurant.dishes.filter((item) => item.id !== old?.id),
    );
    state.choices = choices.slice(0, 5);
    if (!choices.length) {
      emit('decision', { action: 'no_match' });
      if (search.dish) {
        return say(
          `I couldn’t find any dishes matching “${search.dish}” within your filters. Would you like to try a different dish?`,
        );
      }
      return say(
        'I couldn’t find a match that meets your restrictions. Would you like to try a different dish or restaurant?',
      );
    }
    if (intent.action === 'find') {
      emit('choices', state.choices);
      return say(
        `Choose a dish to add to your cart. I found ${choices.length === 1 ? 'one option' : 'options'}${search.dish ? ` matching “${search.dish}”` : ''}.`,
      );
    }
    const preferred =
      choices.find(
        (item) =>
          item.price * quantity + cart.total - (old ? old.price * old.quantity : 0) <= cart.budget,
      ) ?? choices[0];
    await call(
      'add_to_cart',
      {
        dish_id: preferred.id,
        quantity,
        constraints: state.limits,
        ...(old ? { action: 'swap', replace_dish_id: old.id } : {}),
      },
      cartResult,
    );
    await preview();
  } catch (error) {
    say(error instanceof Error ? error.message : 'Something went wrong. Try again.');
    emit('decision', { action: 'error' });
  } finally {
    await client.close();
  }
}
function publicQuote(quote: Preview) {
  const { confirmation_id: _, ...visible } = quote;
  return visible;
}
