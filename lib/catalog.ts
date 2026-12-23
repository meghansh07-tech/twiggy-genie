// Immutable reference data seeded from the Twiggy dataset. Mutable state (users, carts, orders) lives in Postgres.
import restaurantsJson from "@/data/restaurants.json";
import dishesJson from "@/data/dishes.json";

export interface Restaurant {
  id: string; name: string; city: string; cuisine: string; description: string; lat: number; lng: number;
  rating: number; open_hours: string; is_open: boolean; price_band: number;
}
export interface Dish {
  id: string; restaurant_id: string; name: string; veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean;
  spice_level: number; allergens: string[]; price: number; prep_minutes: number; rating: number;
}
export const restaurants = restaurantsJson as Restaurant[];
export const dishes = dishesJson as Dish[];
export const restaurantById = new Map(restaurants.map((r) => [r.id, r]));
export const dishById = new Map(dishes.map((d) => [d.id, d]));
export const dishesByRestaurant = new Map<string, Dish[]>();
for (const d of dishes) {
  const l = dishesByRestaurant.get(d.restaurant_id) ?? [];
  l.push(d);
  dishesByRestaurant.set(d.restaurant_id, l);
}
export const CITIES: Record<string, { lat: number; lng: number }> = {
  Bengaluru: { lat: 12.9716, lng: 77.5946 }, Mumbai: { lat: 19.076, lng: 72.8777 },
  Delhi: { lat: 28.6139, lng: 77.209 }, Hyderabad: { lat: 17.385, lng: 78.4867 },
  Chennai: { lat: 13.0827, lng: 80.2707 }, Pune: { lat: 18.5204, lng: 73.8567 },
};
export const ALLERGENS = ["dairy", "gluten", "soy", "peanut", "tree_nut", "egg", "shellfish"] as const;
