import {
  ShoppingBag,
  Minus,
  Plus,
  Trash2,
  RefreshCw,
  Clock,
  AlertTriangle,
  Sparkles,
} from 'lucide-react';
import type { CartDto } from '../types';

interface CartPanelProps {
  cart: CartDto | null;
  loading: boolean;
  error: string | null;
  previewInvalidatedBanner: boolean;
  onRefresh: () => void;
  onUpdateQty: (itemId: string, quantity: number) => void;
  onRemoveItem: (itemId: string) => void;
  onClearCart: () => void;
  onRequestPreview: () => void;
}

export function CartPanel({
  cart,
  loading,
  error,
  previewInvalidatedBanner,
  onRefresh,
  onUpdateQty,
  onRemoveItem,
  onClearCart,
  onRequestPreview,
}: CartPanelProps) {
  const hasItems = Boolean(cart && cart.items.length > 0);

  return (
    <aside
      className="flex flex-col h-full bg-white border-l border-stone-200"
      aria-label="Live cart"
    >
      <div className="flex items-center justify-between px-4 py-3.5 border-b border-stone-200">
        <div className="flex items-center gap-2">
          <ShoppingBag className="h-4 w-4 text-orange-600" />
          <h2 className="text-sm font-semibold text-stone-900">Your Cart</h2>
          {cart && cart.item_count > 0 && (
            <span className="text-xs font-medium bg-orange-100 text-orange-700 px-1.5 py-0.5 rounded-full">
              {cart.item_count}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            aria-label="Refresh cart"
            className="p-1.5 rounded-lg text-stone-500 hover:text-stone-900 hover:bg-stone-100 transition"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          {hasItems && (
            <button
              type="button"
              onClick={onClearCart}
              disabled={loading}
              aria-label="Clear cart"
              className="text-xs text-red-600 hover:bg-red-50 px-2 py-1 rounded-lg transition"
            >
              Clear
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto chat-scroll p-4 space-y-3">
        {previewInvalidatedBanner && (
          <div
            role="status"
            className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-800"
          >
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
            <span>Cart updated. Your earlier preview was invalidated — request a fresh preview before ordering.</span>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-xs text-red-700"
          >
            {error}
          </div>
        )}

        {!hasItems ? (
          <div className="py-12 text-center">
            <div className="mx-auto mb-3 h-11 w-11 rounded-full bg-stone-100 flex items-center justify-center">
              <ShoppingBag className="h-5 w-5 text-stone-400" />
            </div>
            <p className="text-sm font-medium text-stone-700">Your cart is empty</p>
            <p className="text-xs text-stone-500 mt-1">
              Ask Genie to find dishes or browse restaurants to add items.
            </p>
          </div>
        ) : (
          <>
            {cart?.restaurant && (
              <div className="rounded-xl bg-stone-50 border border-stone-200 px-3 py-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-stone-800">
                    {cart.restaurant.name}
                  </span>
                  {cart.estimated_eta_minutes !== null && (
                    <span className="inline-flex items-center gap-1 text-[11px] text-stone-600">
                      <Clock className="h-3 w-3" />
                      {cart.estimated_eta_minutes} min
                    </span>
                  )}
                </div>
                <p className="text-[11px] text-stone-500">{cart.restaurant.city}</p>
              </div>
            )}

            <ul className="divide-y divide-stone-100">
              {cart?.items.map((item) => (
                <li key={item.id} className="py-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-stone-900 truncate">
                        {item.name}
                      </p>
                      <p className="text-xs text-stone-500 mt-0.5 tabular-nums">
                        ₹{item.unit_price} each · {item.veg_type}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onRemoveItem(item.id)}
                      disabled={loading}
                      aria-label={`Remove ${item.name}`}
                      className="p-1 text-stone-400 hover:text-red-600 transition"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <div className="inline-flex items-center rounded-lg border border-stone-200 bg-stone-50">
                      <button
                        type="button"
                        onClick={() => onUpdateQty(item.id, item.quantity - 1)}
                        disabled={loading}
                        aria-label={`Decrease quantity of ${item.name}`}
                        className="p-1.5 text-stone-600 hover:text-stone-900"
                      >
                        <Minus className="h-3 w-3" />
                      </button>
                      <span className="px-2.5 text-xs font-semibold tabular-nums">
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => onUpdateQty(item.id, item.quantity + 1)}
                        disabled={loading}
                        aria-label={`Increase quantity of ${item.name}`}
                        className="p-1.5 text-stone-600 hover:text-stone-900"
                      >
                        <Plus className="h-3 w-3" />
                      </button>
                    </div>
                    <span className="text-sm font-medium text-stone-900 tabular-nums">
                      ₹{item.line_total}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      {hasItems && cart && (
        <div className="p-4 border-t border-stone-200 bg-stone-50 space-y-2.5">
          <dl className="space-y-1 text-xs">
            <div className="flex justify-between text-stone-600">
              <dt>Subtotal</dt>
              <dd className="tabular-nums">₹{cart.subtotal}</dd>
            </div>
            <div className="flex justify-between text-stone-600">
              <dt>Delivery fee</dt>
              <dd className="tabular-nums">₹{cart.delivery_fee}</dd>
            </div>
            <div className="flex justify-between text-sm font-semibold text-stone-900 pt-1.5 border-t border-stone-200">
              <dt>Total</dt>
              <dd className="tabular-nums">₹{cart.total}</dd>
            </div>
          </dl>

          {cart.requires_high_value_approval && (
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1.5">
              Total exceeds ₹2,000 — two separate approvals will be required to place this order.
            </p>
          )}

          {cart.budget.default_budget !== null && (
            <p className="text-[11px] text-stone-500">
              Budget limit: ₹{cart.budget.default_budget}{' '}
              {cart.budget.within_budget ? '(within limit)' : '(exceeded)'}
            </p>
          )}

          <button
            type="button"
            onClick={onRequestPreview}
            disabled={loading}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 disabled:bg-orange-300 text-white text-sm font-medium py-2 transition"
          >
            <Sparkles className="h-4 w-4" />
            Preview Order with Genie
          </button>
        </div>
      )}
    </aside>
  );
}
