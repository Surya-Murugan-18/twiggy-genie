import { useState, type FormEvent } from 'react';
import { UtensilsCrossed, AlertCircle, ShieldCheck, Loader2 } from 'lucide-react';
import { ApiClientError } from '../lib/api';
import type { Diet } from '../types';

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

interface AuthScreenProps {
  sessionExpiredMessage: string | null;
  onLogin: (email: string, password: string) => Promise<void>;
  onSignup: (data: {
    name: string;
    email: string;
    password: string;
    city: string;
    deliveryAddress: string;
    diet: Diet;
    allergens: string[];
    defaultBudget?: number | null;
  }) => Promise<void>;
}

export function AuthScreen({
  sessionExpiredMessage,
  onLogin,
  onSignup,
}: AuthScreenProps) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [city, setCity] = useState<string>('Bengaluru');
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [budgetRaw, setBudgetRaw] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) =>
      prev.includes(a) ? prev.filter((item) => item !== a) : [...prev, a],
    );
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (mode === 'login') {
        await onLogin(email.trim(), password);
      } else {
        const parsedBudget = budgetRaw.trim()
          ? Number.parseInt(budgetRaw.trim(), 10)
          : null;
        if (
          budgetRaw.trim() &&
          (parsedBudget === null || !Number.isInteger(parsedBudget) || parsedBudget <= 0)
        ) {
          setError('Default budget must be a positive whole number in ₹.');
          setSubmitting(false);
          return;
        }
        await onSignup({
          name: name.trim(),
          email: email.trim(),
          password,
          city,
          deliveryAddress: deliveryAddress.trim(),
          diet,
          allergens,
          defaultBudget: parsedBudget,
        });
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Something went wrong. Please try again.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-orange-50 via-stone-50 to-amber-50 flex items-center justify-center p-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-lg border border-stone-200 overflow-hidden">
        <div className="bg-stone-900 px-6 py-5 text-white">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-orange-500 flex items-center justify-center">
              <UtensilsCrossed className="h-5 w-5 text-white" />
            </div>
            <div>
              <h1 className="text-lg font-semibold leading-tight">Twiggy Genie</h1>
              <p className="text-xs text-stone-300">
                Safe AI-powered food ordering over MCP
              </p>
            </div>
          </div>
        </div>

        <div className="p-6">
          <div
            className="grid grid-cols-2 gap-1 p-1 bg-stone-100 rounded-xl mb-5"
            role="tablist"
            aria-label="Authentication mode"
          >
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'login'}
              onClick={() => {
                setMode('login');
                setError(null);
              }}
              className={`py-2 text-sm font-medium rounded-lg transition ${
                mode === 'login'
                  ? 'bg-white text-stone-900 shadow-sm'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              Sign in
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'signup'}
              onClick={() => {
                setMode('signup');
                setError(null);
              }}
              className={`py-2 text-sm font-medium rounded-lg transition ${
                mode === 'signup'
                  ? 'bg-white text-stone-900 shadow-sm'
                  : 'text-stone-600 hover:text-stone-900'
              }`}
            >
              Create account
            </button>
          </div>

          {sessionExpiredMessage && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2.5 text-sm text-amber-800"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{sessionExpiredMessage}</span>
            </div>
          )}

          {error && (
            <div
              role="alert"
              className="mb-4 flex items-start gap-2 rounded-lg bg-red-50 border border-red-200 px-3 py-2.5 text-sm text-red-700"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-3.5">
            {mode === 'signup' && (
              <div>
                <label htmlFor="auth-name" className="block text-xs font-medium text-stone-700 mb-1">
                  Full name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Aarav Sharma"
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-email" className="block text-xs font-medium text-stone-700 mb-1">
                Email address
              </label>
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
              />
            </div>

            <div>
              <label htmlFor="auth-password" className="block text-xs font-medium text-stone-700 mb-1">
                Password
              </label>
              <input
                id="auth-password"
                type="password"
                required
                minLength={mode === 'signup' ? 8 : 1}
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'signup' ? 'At least 8 characters' : 'Your password'}
                className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
              />
            </div>

            {mode === 'signup' && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="auth-city" className="block text-xs font-medium text-stone-700 mb-1">
                      City
                    </label>
                    <select
                      id="auth-city"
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
                    <label htmlFor="auth-diet" className="block text-xs font-medium text-stone-700 mb-1">
                      Diet preference
                    </label>
                    <select
                      id="auth-diet"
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
                  <label htmlFor="auth-address" className="block text-xs font-medium text-stone-700 mb-1">
                    Delivery address
                  </label>
                  <input
                    id="auth-address"
                    type="text"
                    required
                    minLength={3}
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                    placeholder="12 MG Road, Indiranagar"
                    className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  />
                </div>

                <div>
                  <label htmlFor="auth-budget" className="block text-xs font-medium text-stone-700 mb-1">
                    Default budget limit (₹, optional)
                  </label>
                  <input
                    id="auth-budget"
                    type="number"
                    min={1}
                    step={1}
                    value={budgetRaw}
                    onChange={(e) => setBudgetRaw(e.target.value)}
                    placeholder="e.g. 500 (hard limit enforced by backend)"
                    className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm"
                  />
                </div>

                <fieldset>
                  <legend className="block text-xs font-medium text-stone-700 mb-1.5">
                    Allergens to strictly block
                  </legend>
                  <div className="flex flex-wrap gap-1.5">
                    {ALLERGENS.map((allergen) => {
                      const active = allergens.includes(allergen);
                      return (
                        <button
                          key={allergen}
                          type="button"
                          onClick={() => toggleAllergen(allergen)}
                          aria-pressed={active}
                          className={`px-2.5 py-1 rounded-full text-xs font-medium border transition ${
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
              </>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full flex items-center justify-center gap-2 rounded-lg bg-orange-600 hover:bg-orange-700 disabled:bg-orange-300 text-white font-medium text-sm py-2.5 transition"
            >
              {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
              {mode === 'login' ? 'Sign in' : 'Create account'}
            </button>
          </form>

          <div className="mt-5 pt-4 border-t border-stone-100 flex items-center gap-2 text-xs text-stone-500">
            <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>
              Dietary, allergen, and budget restrictions are enforced by the backend on every order.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
