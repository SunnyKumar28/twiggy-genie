import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { cities, dish, restaurant, type Constraints, type Profile } from './schema.ts';

const read = (name: string) =>
  JSON.parse(readFileSync(new URL('../data/' + name + '.json', import.meta.url), 'utf8'));
export const restaurants = z.array(restaurant).parse(read('restaurants'));
export const dishes = z.array(dish).parse(read('dishes'));
export const restaurantById = new Map(restaurants.map((row) => [row.id, row]));
export const dishById = new Map(dishes.map((row) => [row.id, row]));
if (
  restaurantById.size !== 120 ||
  dishById.size !== 3000 ||
  new Set(restaurants.map((row) => row.city)).size !== 6 ||
  restaurants.filter((row) => !row.is_open).length !== 9 ||
  restaurants.some((row) => dishes.filter((item) => item.restaurant_id === row.id).length !== 25)
) {
  throw new Error('Unexpected catalogue size or restaurant references');
}

type Dish = z.output<typeof dish>;
export function dishIsExcluded(name: string, exclusions: string[] = []) {
  const words = (value: string) =>
    ' ' +
    value
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim() +
    ' ';
  const normalized = words(name);
  return exclusions.some((value) => {
    const term = words(value);
    return term.trim() !== '' && normalized.includes(term);
  });
}
function allows(diet: Profile['diet'], item: Dish) {
  if (diet === 'jain') return item.veg_type === 'veg' && item.jain_friendly;
  if (diet === 'veg') return item.veg_type === 'veg';
  if (diet === 'eggetarian') return item.veg_type !== 'nonveg';
  return true;
}
export function safe(item: Dish, profile: Profile, limits: Constraints = {}) {
  return (
    allows(profile.diet, item) &&
    allows(limits.diet ?? 'nonveg', item) &&
    !dishIsExcluded(item.name, limits.exclude_dishes) &&
    !item.allergens.some(
      (value) => profile.allergens.includes(value) || limits.allergens?.includes(value),
    )
  );
}

export function eta(item: Dish, profile: Profile) {
  const restaurant = restaurantById.get(item.restaurant_id)!;
  const [lat, lng] = cities[profile.city];
  const origin = profile.location ?? { lat, lng };
  const radians = (degrees: number) => (degrees * Math.PI) / 180;
  const a =
    Math.sin(radians(restaurant.lat - origin.lat) / 2) ** 2 +
    Math.cos(radians(origin.lat)) *
      Math.cos(radians(restaurant.lat)) *
      Math.sin(radians(restaurant.lng - origin.lng) / 2) ** 2;
  const distance = 6371 * 2 * Math.asin(Math.sqrt(Math.min(1, a)));
  return item.prep_minutes + Math.ceil(distance * 3);
}
