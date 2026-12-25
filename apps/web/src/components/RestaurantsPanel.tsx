import { useCallback, useEffect, useState } from 'react';
import {
  Search,
  Star,
  Clock,
  ArrowLeft,
  Plus,
  ShieldAlert,
  AlertCircle,
  Loader2,
  Flame,
} from 'lucide-react';
import { ApiClientError, restaurantsApi } from '../lib/api';
import type { DishDto, RestaurantDto } from '../types';

const CUISINES = [
  '',
  'South Indian',
  'North Indian',
  'Chinese',
  'Biryani',
  'Street Food',
  'Healthy',
  'Desserts',
  'Seafood',
];

interface RestaurantsPanelProps {
  token: string;
  userCity: string;
  onAddDish: (dishId: string) => Promise<void>;
  onUnauthorized: () => void;
}

export function RestaurantsPanel({
  token,
  userCity,
  onAddDish,
  onUnauthorized,
}: RestaurantsPanelProps) {
  const [query, setQuery] = useState('');
  const [cuisine, setCuisine] = useState('');
  const [vegOnly, setVegOnly] = useState(false);
  const [maxEta, setMaxEta] = useState('');
  const [restaurants, setRestaurants] = useState<RestaurantDto[]>([]);
  const [selected, setSelected] = useState<RestaurantDto | null>(null);
  const [menu, setMenu] = useState<DishDto[]>([]);
  const [loading, setLoading] = useState(false);
  const [addingDishId, setAddingDishId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadRestaurants = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await restaurantsApi.list(
        token,
        {
          q: query.trim() || undefined,
          city: userCity,
          cuisine: cuisine || undefined,
          vegetarian: vegOnly || undefined,
          maxEta: maxEta ? Number.parseInt(maxEta, 10) : undefined,
        },
        onUnauthorized,
      );
      setRestaurants(res.restaurants);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Could not load restaurants.',
      );
    } finally {
      setLoading(false);
    }
  }, [token, userCity, query, cuisine, vegOnly, maxEta, onUnauthorized]);

  useEffect(() => {
    void loadRestaurants();
  }, [loadRestaurants]);

  const openMenu = async (restaurant: RestaurantDto) => {
    setSelected(restaurant);
    setLoading(true);
    setError(null);
    try {
      const res = await restaurantsApi.menu(token, restaurant.id, onUnauthorized);
      setSelected(res.restaurant);
      setMenu(res.dishes);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Could not load menu.');
    } finally {
      setLoading(false);
    }
  };

  const handleAdd = async (dishId: string) => {
    setAddingDishId(dishId);
    setError(null);
    try {
      await onAddDish(dishId);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Could not add item to cart.',
      );
    } finally {
      setAddingDishId(null);
    }
  };

  if (selected) {
    return (
      <div className="max-w-4xl mx-auto p-6">
        <button
          type="button"
          onClick={() => {
            setSelected(null);
            setMenu([]);
            setError(null);
          }}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-stone-600 hover:text-stone-900 mb-4"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to restaurants
        </button>

        <div className="bg-white rounded-2xl border border-stone-200 p-5 mb-5 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-xl font-semibold text-stone-900">{selected.name}</h2>
                <span
                  className={`text-[11px] font-semibold px-2 py-0.5 rounded-full ${
                    selected.is_open
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-red-100 text-red-700'
                  }`}
                >
                  {selected.is_open ? 'Open' : 'Closed'}
                </span>
              </div>
              <p className="text-xs text-stone-500 mt-0.5">
                {selected.cuisine} · {selected.city} · {selected.open_hours}
              </p>
              <p className="text-xs text-stone-400 mt-2 italic">
                Vendor description (untrusted text): {selected.description}
              </p>
            </div>
            <div className="flex items-center gap-3 text-xs text-stone-700">
              <span className="inline-flex items-center gap-1 font-medium">
                <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500" />
                {selected.rating.toFixed(1)}
              </span>
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3.5 w-3.5 text-stone-400" />
                {selected.estimated_eta_minutes} min
              </span>
            </div>
          </div>
        </div>

        {error && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2 rounded-lg bg-red-50 border border-red-200 px-3 py-2.5 text-sm text-red-700"
          >
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-12 text-stone-500 text-sm gap-2">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading menu...
          </div>
        ) : (
          <div className="grid sm:grid-cols-2 gap-3">
            {menu.map((dish) => (
              <div
                key={dish.id}
                className="bg-white rounded-xl border border-stone-200 p-4 flex flex-col justify-between gap-3"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-semibold text-stone-900">{dish.name}</h3>
                    <span className="text-sm font-semibold text-stone-900 tabular-nums">
                      ₹{dish.price}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 mt-1.5 text-[11px]">
                    <span
                      className={`px-1.5 py-0.5 rounded font-medium ${
                        dish.veg_type === 'veg'
                          ? 'bg-emerald-50 text-emerald-700'
                          : dish.veg_type === 'egg'
                            ? 'bg-amber-50 text-amber-700'
                            : 'bg-red-50 text-red-700'
                      }`}
                    >
                      {dish.veg_type}
                    </span>
                    {dish.jain_friendly && (
                      <span className="px-1.5 py-0.5 rounded bg-lime-50 text-lime-700 font-medium">
                        Jain
                      </span>
                    )}
                    <span className="inline-flex items-center gap-0.5 text-stone-500">
                      <Flame className="h-3 w-3 text-orange-500" />
                      {dish.spice_level}/5
                    </span>
                    <span className="text-stone-500">{dish.prep_minutes}m prep</span>
                  </div>
                  {dish.allergens.length > 0 && (
                    <p className="text-[11px] text-stone-500 mt-1.5">
                      Allergens: {dish.allergens.join(', ')}
                    </p>
                  )}
                  {!dish.is_safe_for_user && (
                    <p className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-red-600">
                      <ShieldAlert className="h-3 w-3" />
                      Blocked by your profile ({dish.restriction_reasons.join(', ')})
                    </p>
                  )}
                </div>

                <button
                  type="button"
                  disabled={addingDishId === dish.id}
                  onClick={() => handleAdd(dish.id)}
                  className={`inline-flex items-center justify-center gap-1.5 rounded-lg text-xs font-medium py-1.5 px-3 transition ${
                    dish.is_safe_for_user && selected.is_open
                      ? 'bg-orange-600 hover:bg-orange-700 text-white'
                      : 'bg-stone-100 hover:bg-stone-200 text-stone-700'
                  }`}
                >
                  {addingDishId === dish.id ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Plus className="h-3.5 w-3.5" />
                  )}
                  Add to cart
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto p-6">
      <div className="mb-5">
        <h2 className="text-xl font-semibold text-stone-900">
          Restaurants in {userCity}
        </h2>
        <p className="text-sm text-stone-500 mt-0.5">
          Live catalog powered by Twiggy Commerce API with Haversine delivery ETA.
        </p>
      </div>

      <div className="bg-white rounded-2xl border border-stone-200 p-4 mb-5 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="h-4 w-4 text-stone-400 absolute left-3 top-2.5" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search restaurant or dish..."
            aria-label="Search restaurant or dish"
            className="w-full rounded-lg border border-stone-300 pl-9 pr-3 py-1.5 text-sm"
          />
        </div>
        <select
          value={cuisine}
          onChange={(e) => setCuisine(e.target.value)}
          aria-label="Filter by cuisine"
          className="rounded-lg border border-stone-300 px-3 py-1.5 text-sm bg-white"
        >
          {CUISINES.map((c) => (
            <option key={c || 'all'} value={c}>
              {c || 'All cuisines'}
            </option>
          ))}
        </select>
        <input
          type="number"
          min={1}
          value={maxEta}
          onChange={(e) => setMaxEta(e.target.value)}
          placeholder="Max ETA (min)"
          aria-label="Maximum delivery ETA in minutes"
          className="w-32 rounded-lg border border-stone-300 px-3 py-1.5 text-sm"
        />
        <label className="inline-flex items-center gap-2 text-sm text-stone-700 cursor-pointer">
          <input
            type="checkbox"
            checked={vegOnly}
            onChange={(e) => setVegOnly(e.target.checked)}
            className="rounded border-stone-300 text-orange-600"
          />
          Veg options
        </label>
      </div>

      {error && (
        <div
          role="alert"
          className="mb-4 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm text-red-700"
        >
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex items-center justify-center py-12 text-stone-500 text-sm gap-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading restaurants...
        </div>
      ) : restaurants.length === 0 ? (
        <div className="bg-white rounded-2xl border border-stone-200 p-12 text-center text-sm text-stone-500">
          No restaurants matched those filters.
        </div>
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {restaurants.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => openMenu(r)}
              className="text-left bg-white rounded-2xl border border-stone-200 hover:border-orange-300 hover:shadow-md p-4 transition flex flex-col gap-2"
            >
              <div className="flex items-start justify-between gap-2">
                <h3 className="text-sm font-semibold text-stone-900">{r.name}</h3>
                <span
                  className={`text-[10px] font-semibold uppercase px-2 py-0.5 rounded-full shrink-0 ${
                    r.is_open
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-red-100 text-red-700'
                  }`}
                >
                  {r.is_open ? 'Open' : 'Closed'}
                </span>
              </div>
              <p className="text-xs text-stone-500">{r.cuisine}</p>
              <div className="mt-auto pt-2 border-t border-stone-100 flex items-center justify-between text-xs text-stone-600">
                <span className="inline-flex items-center gap-1 font-medium text-stone-800">
                  <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500" />
                  {r.rating.toFixed(1)}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5 text-stone-400" />
                  {r.estimated_eta_minutes} min · {r.distance_km} km
                </span>
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
