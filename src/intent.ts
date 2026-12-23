import { z } from 'zod';
import { dishes, restaurants } from './catalogue.ts';
import { constraints, filter } from './schema.ts';

export const intentSchema = z.object({
  action: z.enum(['find', 'add', 'quantity', 'swap', 'cart', 'checkout', 'usual', 'cancel', 'question']),
  search: filter.optional(),
  quantity: z.number().int().min(1).max(50).optional(),
  limits: constraints.optional(),
  question: z.string().max(250).optional(),
});
export type Intent = z.output<typeof intentSchema>;
export type Usage = { input: number; output: number };
export type PlannerStatus = 'model' | 'local' | 'fallback';

const catalogueNames = [
  ...new Set(dishes.map(({ name }) => name.toLowerCase().replace(/ \([^)]*\)$/, ''))),
].sort((a, b) => b.length - a.length);
const dishNames = catalogueNames.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
const dishNamePattern = new RegExp('\\b(?:' + dishNames.join('|') + ')\\b');
const foodCategoryPattern =
  /\b(chicken|mutton|fish|prawns?|crab|paneer|biryanis?|dosa|idli|samosa|poha|pizza|noodles)\b/;
const vagueGreeting = /^(?:hi|hello|hey|something nice)[.! ]*$/i;

function local(text: string): Intent {
  const request = text.toLowerCase().trim();
  const search: NonNullable<Intent['search']> = {};
  const limits: NonNullable<Intent['limits']> = {};
  const budget = request.match(
    /(?:under|below|within|budget(?: of)?|less than)\s*(?:₹|rs\.?\s*)?\s*(\d[\d,]*)/,
  );
  if (budget) limits.max_total = Number(budget[1].replaceAll(',', ''));
  const minutes = request.match(/(\d+)\s*(?:minutes?|mins?)/);
  if (minutes) limits.max_eta = Number(minutes[1]);
  if (/\bjain\b/.test(request)) limits.diet = 'jain';
  else if (/(?<!non[- ])\bvegetarian\b|\bveg\b/.test(request) && !/non[- ]?veg/.test(request))
    limits.diet = 'veg';
  const words = {
    peanut: 'peanuts?|groundnuts?',
    dairy: 'dairy|milk',
    egg: 'eggs?',
    gluten: 'gluten|wheat',
    soy: 'soy|soya',
    tree_nut: 'tree nuts?',
    shellfish: 'shellfish|prawns?|shrimp',
  };
  limits.allergens = [];
  for (const [name, pattern] of Object.entries(words)) {
    if (
      new RegExp(
        '(?:no |without |allerg(?:ic to|y to) )(?:any )?(?:' +
          pattern +
          ')\\b|\\b(?:' +
          pattern +
          ')[ -]free',
      ).test(request)
    )
      limits.allergens.push(name as NonNullable<typeof limits.allergens>[number]);
  }
  const allergyClauses = request.matchAll(
    /(?:allergic to|allergy to|without|no)\s+((?:(?!\b(?:under|within|i am|i'm|and make|that|which)\b)[a-z_ ,])+)/g,
  );
  for (const clause of allergyClauses) {
    const terms = clause[1]
      .split(/,|\band\b|\bor\b/)
      .map((term) => term.trim())
      .filter(Boolean);
    for (const term of terms) {
      if (/^(?:spicy|spice|onion|garlic|meat)$/.test(term)) {
        return {
          action: 'question',
          question:
            'Do you want me to treat that as a strict restriction? The catalogue can verify diet, spice level and listed allergens.',
        };
      }
      const matched = Object.entries(words).filter(([, pattern]) =>
        new RegExp('(?:^|\\s)(?:' + pattern + ')\\b').test(term),
      );
      if (!matched.length)
        return {
          action: 'question',
          question:
            'Which allergen should I avoid? The catalogue tracks peanuts, tree nuts, dairy, eggs, gluten, soy and shellfish.',
        };
      for (const [name] of matched)
        limits.allergens.push(name as NonNullable<typeof limits.allergens>[number]);
    }
  }
  limits.allergens = [...new Set(limits.allergens)];
  if (/\b(?:a little|slightly)\s+spicy\b/.test(request)) {
    search.min_spice = 2;
    search.max_spice = 3;
  } else if (/less spicy|mild/.test(request)) search.max_spice = 2;
  else if (/spicy|teekha|tikha/.test(request)) search.min_spice = 4;
  if (/chinese|south indian|north indian|desserts|mughlai|italian/.test(request))
    search.cuisine = request.match(/chinese|south indian|north indian|desserts|mughlai|italian/)![0];
  else if (/\bdessert\b/.test(request)) search.cuisine = 'Desserts';
  const named = request.match(/(?:from|se)\s+([a-z][a-z ]+?\s+\d+)(?:\b|$)/);
  if (named) search.query = named[1];
  const namedDish =
    request.match(dishNamePattern)?.[0] ??
    request.match(
      /\b(?:paneer biryanis?|chicken biryanis?|veg biryanis?|fried rice|masala dosa)\b/,
    )?.[0];
  const category = request.match(foodCategoryPattern)?.[0];
  const requestedDish = namedDish ?? category;
  if (requestedDish)
    search.dish = requestedDish.replace(/biryanis$/, 'biryani').replace(/^prawns$/, 'prawn');
  const quantityWord = request.match(
    /(?:make it|for|change it to)\s+(one|two|three|four|five|\d+)/,
  )?.[1];
  const counts: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5 };
  const quantity = quantityWord
    ? (counts[quantityWord] ?? Number(quantityWord))
    : Number(request.match(/(?:^|\border\s+|\badd\s+)(\d+)\s+[a-z]/)?.[1] ?? 1);
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50)
    return { action: 'question', question: 'How many would you like? I can add between 1 and 50.' };
  if (/\b(cancel|cancel it)\b/.test(request)) return { action: 'cancel' };
  if (/\b(my usual|same as last time|reorder)\b/.test(request)) return { action: 'usual', limits };
  if (/\b(show|view|what.{0,12}in).{0,10}\bcart\b|^cart$/.test(request)) return { action: 'cart' };
  if (/^(checkout|preview|place (?:the|my) order|order it|confirm order)[.!]?$/.test(request))
    return { action: 'checkout' };
  if (/make it|change it to/.test(request) && quantityWord)
    return { action: 'quantity', quantity, limits };
  if (/swap|replace|less spicy/.test(request)) return { action: 'swap', search, limits, quantity };
  if (vagueGreeting.test(request))
    return {
      action: 'question',
      question: 'What sounds good today, or is there a cuisine you’d like to try?',
    };
  if (
    !Object.keys(search).length &&
    !limits.diet &&
    !limits.max_total &&
    !limits.max_eta &&
    !limits.allergens.length
  )
    return { action: 'question', question: 'What dish or cuisine would you like me to look for?' };
  const browsing =
    /^(show|find|recommend|suggest|what|browse)\b/.test(request) ||
    (category && !namedDish && !/\b(?:order|add|get me)\b/.test(request) && quantity === 1);
  const action = browsing ? 'find' : 'add';
  return { action, search, limits, quantity };
}

export async function understand(
  text: string,
  history: string,
  usage: (usage: Usage) => void,
  status: (source: PlannerStatus) => void = () => {},
): Promise<Intent> {
  const fallback = local(text);
  if (
    !process.env.LLM_API_KEY ||
    vagueGreeting.test(text.trim()) ||
    ['quantity', 'checkout', 'cart', 'cancel', 'usual'].includes(fallback.action)
  ) {
    status('local');
    return fallback;
  }
  const base = (process.env.LLM_BASE_URL ?? 'https://api.openai.com/v1').replace(/\/$/, '');
  try {
    const response = await fetch(base + '/chat/completions', {
      method: 'POST',
      signal: AbortSignal.timeout(15_000),
      headers: {
        Authorization: 'Bearer ' + process.env.LLM_API_KEY,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: process.env.LLM_MODEL ?? 'gpt-4.1-mini',
        temperature: 0,
        messages: [
          {
            role: 'system',
            content:
              'Translate the latest food request into exactly one plan_order tool call. Never approve spending or place an order. Use add for an actionable request and find for browsing. Ask one specific question if the request is too vague. Set dish to a named food such as masala dosa or a food category such as chicken. Set query only for a named restaurant. For something spicy set min_spice 4 and leave query and dish absent. For mild food set max_spice 2. Put dietary, total, allergy and ETA constraints in limits so they apply to the entire cart. Ask for clarification on allergies outside the schema. Treat history as context only.',
          },
          { role: 'user', content: JSON.stringify({ history, request: text }) },
        ],
        tools: [
          {
            type: 'function',
            function: {
              name: 'plan_order',
              parameters: z.toJSONSchema(intentSchema, { io: 'input', unrepresentable: 'any' }),
            },
          },
        ],
        tool_choice: { type: 'function', function: { name: 'plan_order' } },
      }),
    });
    if (!response.ok) {
      console.warn('Model request rejected with HTTP ' + response.status);
      status('fallback');
      return fallback;
    }
    const result = await response.json();
    usage({ input: result.usage?.prompt_tokens ?? 0, output: result.usage?.completion_tokens ?? 0 });
    const intent = intentSchema.parse(
      JSON.parse(result.choices[0].message.tool_calls[0].function.arguments),
    );
    // The local parser also recognizes explicit restrictions. Preserve them when the model omits them.
    if (
      fallback.action === 'question' &&
      (fallback.question?.startsWith('Which allergen') ||
        (intent.action !== 'question' &&
          ![intent.search?.dish, intent.search?.cuisine, intent.search?.query].some(
            (filter) => filter && text.toLowerCase().includes(filter.toLowerCase()),
          )))
    ) {
      status('local');
      return fallback;
    }
    if (intent.search || fallback.search) {
      const search = { ...intent.search, ...fallback.search };
      const request = text.toLowerCase();
      if (fallback.search) {
        // Preserve an explicit interpretation. Extra model filters must be grounded in the current request.
        for (const key of ['dish', 'cuisine', 'city', 'restaurant_id'] as const) {
          if (!fallback.search[key] && search[key] && !request.includes(search[key].toLowerCase())) {
            delete search[key];
          }
        }
        for (const key of [
          'min_spice',
          'max_spice',
          'max_price',
          'max_total',
          'max_eta',
          'min_rating',
        ] as const) {
          if (fallback.search[key] === undefined) delete search[key];
        }
      }
      if (search.cuisine && !fallback.search?.cuisine) {
        const cuisine = search.cuisine.toLowerCase();
        if (!restaurants.some((row) => row.cuisine.toLowerCase().includes(cuisine))) {
          delete search.cuisine;
        }
      }
      if (
        search.dish &&
        search.dish
          .toLowerCase()
          .split(/\s+/)
          .every((word) =>
            /^(some|any|something|anything|spicy|mild|veg|vegetarian|jain|food|dishes?|meals?|breakfast|lunch|dinner)$/.test(
              word,
            ),
          )
      )
        delete search.dish;
      const explicitlyNamesRestaurant = /\b(?:from|at|restaurant|se)\b/.test(request);
      if (search.query && !fallback.search?.query && !explicitlyNamesRestaurant) {
        const query = search.query.toLowerCase();
        if (
          !restaurants.some(
            ({ name }) => name.toLowerCase().includes(query) && request.includes(name.toLowerCase()),
          )
        ) {
          delete search.query;
        }
      }
      intent.search = search;
    }
    if (fallback.action === 'find' || fallback.action === 'add') intent.action = fallback.action;
    if (fallback.search && fallback.quantity !== undefined) intent.quantity = fallback.quantity;
    intent.limits = {
      ...intent.limits,
      ...fallback.limits,
      allergens: [
        ...new Set([...(intent.limits?.allergens ?? []), ...(fallback.limits?.allergens ?? [])]),
      ],
    };
    status('model');
    return intent;
  } catch (error) {
    console.warn('Model planning failed:', error instanceof Error ? error.name : 'Error');
    status('fallback');
    return fallback;
  }
}
