import { useState, type FormEvent } from 'react';
import { ShieldCheck, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { ApiClientError, profileApi } from '../lib/api';
import type { Diet, UserProfile } from '../types';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Pune', 'Chennai'] as const;
const DIETS: Array<{ value: Diet; label: string }> = [
  { value: 'veg', label: 'Vegetarian' },
  { value: 'jain', label: 'Jain' },
  { value: 'eggetarian', label: 'Eggetarian' },
  { value: 'nonveg', label: 'Non-Veg' },
];
const ALLERGENS = [
  'peanut',
  'tree_nut',
  'dairy',
  'gluten',
  'soy',
  'egg',
  'shellfish',
] as const;

interface ProfilePanelProps {
  token: string;
  user: UserProfile;
  onUpdated: (user: UserProfile) => void;
  onUnauthorized: () => void;
  onSafetyUpdated: () => void;
}

export function ProfilePanel({
  token,
  user,
  onUpdated,
  onUnauthorized,
  onSafetyUpdated,
}: ProfilePanelProps) {
  const [name, setName] = useState(user.name);
  const [city, setCity] = useState(user.city);
  const [deliveryAddress, setDeliveryAddress] = useState(user.deliveryAddress);
  const [diet, setDiet] = useState<Diet>(user.diet);
  const [allergens, setAllergens] = useState<string[]>(user.allergens);
  const [budgetRaw, setBudgetRaw] = useState(
    user.defaultBudget !== null ? String(user.defaultBudget) : '',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) =>
      prev.includes(a) ? prev.filter((item) => item !== a) : [...prev, a],
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSavedMsg(null);

    const trimmedBudget = budgetRaw.trim();
    const defaultBudget = trimmedBudget
      ? Number.parseInt(trimmedBudget, 10)
      : null;
    if (
      trimmedBudget &&
      (defaultBudget === null || !Number.isInteger(defaultBudget) || defaultBudget <= 0)
    ) {
      setError('Default budget must be a positive whole number in ₹.');
      return;
    }

    const safetyChanged =
      city !== user.city ||
      deliveryAddress.trim() !== user.deliveryAddress ||
      diet !== user.diet ||
      defaultBudget !== user.defaultBudget ||
      JSON.stringify([...allergens].sort()) !== JSON.stringify([...user.allergens].sort());

    setSaving(true);
    try {
      const res = await profileApi.update(
        token,
        {
          name: name.trim(),
          city,
          deliveryAddress: deliveryAddress.trim(),
          diet,
          allergens,
          defaultBudget,
        },
        onUnauthorized,
      );
      onUpdated(res.user);
      if (safetyChanged) {
        onSafetyUpdated();
      }
      setSavedMsg(
        safetyChanged
          ? 'Profile saved. Any pending order preview was invalidated for safety.'
          : 'Profile saved successfully.',
      );
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Unable to save profile.',
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto p-6">
      <div className="mb-6">
        <h2 className="text-xl font-semibold text-stone-900">Profile & Safety Preferences</h2>
        <p className="text-sm text-stone-500 mt-1">
          Diet, allergens, and default budget are strictly enforced on the backend for every order.
        </p>
      </div>

      <div className="bg-white rounded-2xl border border-stone-200 p-6 shadow-sm">
        {error && (
          <div
            role="alert"
            className="mb-4 flex items-start gap-2 rounded-lg bg-red-50 border border-red-200 px-3 py-2.5 text-sm text-red-700"
          >
            <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
        {savedMsg && (
          <div
            role="status"
            className="mb-4 flex items-start gap-2 rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2.5 text-sm text-emerald-800"
          >
            <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
            <span>{savedMsg}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="prof-name" className="block text-xs font-medium text-stone-700 mb-1">
                Name
              </label>
              <input
                id="prof-name"
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label htmlFor="prof-email" className="block text-xs font-medium text-stone-700 mb-1">
                Email
              </label>
              <input
                id="prof-email"
                type="email"
                disabled
                value={user.email}
                className="w-full rounded-lg border border-stone-200 bg-stone-50 px-3 py-2 text-sm text-stone-500"
              />
            </div>
          </div>

          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="prof-city" className="block text-xs font-medium text-stone-700 mb-1">
                City
              </label>
              <select
                id="prof-city"
                value={city}
                onChange={(e) => setCity(e.target.value)}
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm bg-white"
              >
                {CITIES.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="prof-diet" className="block text-xs font-medium text-stone-700 mb-1">
                Diet preference
              </label>
              <select
                id="prof-diet"
                value={diet}
                onChange={(e) => setDiet(e.target.value as Diet)}
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm bg-white"
              >
                {DIETS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="prof-address" className="block text-xs font-medium text-stone-700 mb-1">
              Delivery address
            </label>
            <input
              id="prof-address"
              type="text"
              required
              minLength={3}
              value={deliveryAddress}
              onChange={(e) => setDeliveryAddress(e.target.value)}
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
            />
            <p className="text-[11px] text-stone-400 mt-1">
              Delivery coordinates: {user.deliveryLat.toFixed(4)}, {user.deliveryLng.toFixed(4)}
            </p>
          </div>

          <div>
            <label htmlFor="prof-budget" className="block text-xs font-medium text-stone-700 mb-1">
              Hard default budget limit (₹, leave empty for no profile cap)
            </label>
            <input
              id="prof-budget"
              type="number"
              min={1}
              step={1}
              value={budgetRaw}
              onChange={(e) => setBudgetRaw(e.target.value)}
              placeholder="No limit"
              className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
            />
          </div>

          <fieldset>
            <legend className="block text-xs font-medium text-stone-700 mb-2">
              Restricted allergens
            </legend>
            <div className="flex flex-wrap gap-2">
              {ALLERGENS.map((allergen) => {
                const active = allergens.includes(allergen);
                return (
                  <button
                    key={allergen}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleAllergen(allergen)}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium border transition ${
                      active
                        ? 'bg-red-50 border-red-300 text-red-700'
                        : 'bg-stone-50 border-stone-200 text-stone-600 hover:bg-stone-100'
                    }`}
                  >
                    {allergen.replace('_', ' ')}
                  </button>
                );
              })}
            </div>
          </fieldset>

          <div className="pt-2 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2 text-xs text-stone-500">
              <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
              <span>Changing safety settings invalidates any pending preview.</span>
            </div>
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-2 rounded-lg bg-orange-600 hover:bg-orange-700 disabled:bg-orange-300 text-white text-sm font-medium px-5 py-2 transition shrink-0"
            >
              {saving && <Loader2 className="h-4 w-4 animate-spin" />}
              Save preferences
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
