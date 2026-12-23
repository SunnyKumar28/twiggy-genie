import { z } from 'zod';

export const cities = {
  Bengaluru: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707],
  Pune: [18.5204, 73.8567],
} as const;
export const city = z.enum(['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune']);
export const diet = z.enum(['veg', 'jain', 'eggetarian', 'nonveg']);
const aliases: Record<string, string> = {
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  milk: 'dairy',
  lactose: 'dairy',
  eggs: 'egg',
  soya: 'soy',
  wheat: 'gluten',
  'tree nuts': 'tree_nut',
  'tree nut': 'tree_nut',
  tree_nuts: 'tree_nut',
  prawns: 'shellfish',
  shrimp: 'shellfish',
};
export const allergen = z
  .string()
  .trim()
  .toLowerCase()
  .transform((value) => (Object.hasOwn(aliases, value) ? aliases[value] : value))
  .pipe(z.enum(['peanut', 'dairy', 'egg', 'soy', 'gluten', 'tree_nut', 'shellfish']));
export const allergens = z.array(allergen).max(24);
const money = z.number().int().positive().max(100_000);
const location = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
export const evalProfile = z.object({ diet, allergens, city, budget: money });
export const profile = evalProfile.extend({
  address: z.string().trim().min(3).max(250),
  location: location.optional(),
});
export type Profile = z.output<typeof profile>;
export const constraints = z.object({
  diet: diet.optional(),
  allergens: allergens.optional(),
  exclude_dishes: z.array(z.string().trim().toLowerCase().min(2).max(80)).max(20).optional(),
  max_total: money.optional(),
  max_eta: z.number().int().positive().max(300).optional(),
});
export const filter = constraints.extend({
  city: city.optional(),
  query: z.string().trim().min(1).max(100).optional(),
  dish: z.string().trim().min(1).max(100).optional(),
  cuisine: z.string().max(100).optional(),
  max_price: money.optional(),
  min_rating: z.number().min(0).max(5).optional(),
  min_spice: z.number().int().min(0).max(5).optional(),
  max_spice: z.number().int().min(0).max(5).optional(),
  restaurant_id: z.string().max(32).optional(),
  limit: z.number().int().min(1).max(25).optional(),
});
export type Constraints = z.output<typeof constraints>;
export const dish = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: z.enum(['veg', 'egg', 'nonveg']),
  jain_friendly: z.boolean(),
  spice_level: z.number().int().min(0).max(5),
  allergens,
  price: money,
  prep_minutes: z.number().int().positive(),
  rating: z.number(),
});
export const restaurant = z.object({
  id: z.string(),
  name: z.string(),
  city,
  cuisine: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number(),
});
export const dishResult = dish.extend({ eta_minutes: z.number() });
export const restaurantResult = restaurant
  .omit({ lat: true, lng: true })
  .extend({ dishes: z.array(dishResult) });
export const line = dishResult.extend({ quantity: z.number().int().positive() });
export const cartResult = z.object({
  lines: z.array(line),
  total: z.number(),
  eta_minutes: z.number(),
  address: z.string(),
  revision: z.number(),
  budget: money,
  status: z.enum(['ready', 'over_budget', 'blocked']),
});
export const previewResult = cartResult.extend({ confirmation_id: z.string(), expires_at: z.number() });
export const orderResult = z.object({
  order_id: z.string(),
  status: z.enum(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED']),
  placed_at: z.number(),
  quote: cartResult,
});
export const placementResult = z.object({
  order: orderResult.optional(),
  second_confirmation: previewResult.optional(),
});
export const edit = z.object({
  dish_id: z.string().max(32),
  quantity: z.number().int().min(1).max(50).default(1),
  action: z.enum(['add', 'set', 'remove', 'swap']).default('add'),
  replace_dish_id: z.string().max(32).optional(),
  switch_restaurant: z.boolean().optional(),
  constraints: constraints.optional(),
});
