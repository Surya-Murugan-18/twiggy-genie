import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Package,
  RefreshCw,
  XCircle,
  FastForward,
  CheckCircle2,
  Clock,
  AlertCircle,
  Loader2,
} from 'lucide-react';
import { ApiClientError, ordersApi } from '../lib/api';
import { streamSse } from '../lib/sse';
import type { OrderDto, OrderStatus } from '../types';

const LIFECYCLE_STEPS: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

const CANCELLABLE: ReadonlySet<OrderStatus> = new Set([
  'PLACED',
  'ACCEPTED',
  'PREPARING',
]);

interface OrdersPanelProps {
  token: string;
  initialOrderId: string | null;
  onUnauthorized: () => void;
}

export function OrdersPanel({
  token,
  initialOrderId,
  onUnauthorized,
}: OrdersPanelProps) {
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(initialOrderId);
  const [loading, setLoading] = useState(false);
  const [actionBusy, setActionBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [liveConnected, setLiveConnected] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await ordersApi.list(token, onUnauthorized);
      setOrders(res.orders);
      setSelectedId((prev) => prev ?? res.orders[0]?.order_id ?? null);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load orders.');
    } finally {
      setLoading(false);
    }
  }, [token, onUnauthorized]);

  useEffect(() => {
    void loadOrders();
  }, [loadOrders]);

  useEffect(() => {
    if (initialOrderId) setSelectedId(initialOrderId);
  }, [initialOrderId]);

  const selectedOrder = orders.find((o) => o.order_id === selectedId) ?? null;

  // Subscribe to real SSE status events for the active non-terminal order
  useEffect(() => {
    abortRef.current?.abort();
    if (!selectedOrder) {
      setLiveConnected(false);
      return;
    }
    if (
      selectedOrder.status === 'DELIVERED' ||
      selectedOrder.status === 'CANCELLED'
    ) {
      setLiveConnected(false);
      return;
    }

    const controller = new AbortController();
    abortRef.current = controller;
    setLiveConnected(true);

    streamSse(`/api/orders/${encodeURIComponent(selectedOrder.order_id)}/events`, {
      method: 'GET',
      token,
      signal: controller.signal,
      onUnauthorized,
      onEvent: (ev) => {
        if (ev.event === 'status') {
          void ordersApi
            .get(token, selectedOrder.order_id, onUnauthorized)
            .then((res) => {
              setOrders((prev) =>
                prev.map((o) =>
                  o.order_id === res.order.order_id ? res.order : o,
                ),
              );
            })
            .catch(() => {
              // ignore transient refresh error
            });
        }
      },
    })
      .catch(() => {
        // stream closed or aborted
      })
      .finally(() => {
        if (abortRef.current === controller) {
          setLiveConnected(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [selectedOrder?.order_id, selectedOrder?.status, token, onUnauthorized]);

  const handleCancel = async (orderId: string) => {
    setActionBusy(true);
    setError(null);
    try {
      const res = await ordersApi.cancel(token, orderId, 'Cancelled from web app', onUnauthorized);
      setOrders((prev) => prev.map((o) => (o.order_id === orderId ? res.order : o)));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to cancel order.');
    } finally {
      setActionBusy(false);
    }
  };

  const handleAdvance = async (orderId: string) => {
    setActionBusy(true);
    setError(null);
    try {
      const res = await ordersApi.advance(token, orderId, onUnauthorized);
      setOrders((prev) => prev.map((o) => (o.order_id === orderId ? res.order : o)));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to advance order.');
    } finally {
      setActionBusy(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto p-6">
      <div className="flex items-center justify-between mb-5">
        <div>
          <h2 className="text-xl font-semibold text-stone-900">Your Orders</h2>
          <p className="text-sm text-stone-500 mt-0.5">
            Live lifecycle updates streamed from PostgreSQL via Server-Sent Events.
          </p>
        </div>
        <button
          type="button"
          onClick={loadOrders}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-sm font-medium px-3 py-1.5 text-stone-700"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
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

      {loading && orders.length === 0 ? (
        <div className="flex items-center justify-center py-12 text-stone-500 text-sm gap-2">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading orders...
        </div>
      ) : orders.length === 0 ? (
        <div className="bg-white rounded-2xl border border-stone-200 p-12 text-center">
          <Package className="h-8 w-8 text-stone-300 mx-auto mb-2" />
          <p className="text-sm font-medium text-stone-700">No orders yet</p>
          <p className="text-xs text-stone-500 mt-1">
            Start a chat with Genie to place your first order.
          </p>
        </div>
      ) : (
        <div className="grid md:grid-cols-[280px_1fr] gap-5">
          <div className="space-y-2">
            {orders.map((order) => (
              <button
                key={order.order_id}
                type="button"
                onClick={() => setSelectedId(order.order_id)}
                className={`w-full text-left rounded-xl border p-3 transition ${
                  order.order_id === selectedId
                    ? 'bg-orange-50 border-orange-300'
                    : 'bg-white border-stone-200 hover:border-stone-300'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-stone-900 truncate">
                    {order.restaurant_name}
                  </span>
                  <span className="text-xs font-semibold tabular-nums">
                    ₹{order.total}
                  </span>
                </div>
                <div className="mt-1 flex items-center justify-between text-[11px]">
                  <span
                    className={`font-semibold uppercase ${
                      order.status === 'CANCELLED'
                        ? 'text-red-600'
                        : order.status === 'DELIVERED'
                          ? 'text-emerald-700'
                          : 'text-orange-700'
                    }`}
                  >
                    {order.status.replaceAll('_', ' ')}
                  </span>
                  <span className="text-stone-400">
                    {new Date(order.created_at).toLocaleTimeString([], {
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              </button>
            ))}
          </div>

          {selectedOrder && (
            <div className="bg-white rounded-2xl border border-stone-200 p-5 shadow-sm space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="text-lg font-semibold text-stone-900">
                      {selectedOrder.restaurant_name}
                    </h3>
                    {liveConnected && (
                      <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide bg-emerald-50 text-emerald-700 px-2 py-0.5 rounded-full">
                        <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                        Live updates
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-stone-500 mt-0.5 font-mono">
                    {selectedOrder.order_id}
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 text-xs text-stone-600">
                  <Clock className="h-3.5 w-3.5" />
                  Est. {selectedOrder.eta_minutes} min delivery
                </span>
              </div>

              {selectedOrder.status === 'CANCELLED' ? (
                <div className="flex items-center gap-2 rounded-xl bg-red-50 border border-red-200 px-4 py-3 text-sm text-red-700">
                  <XCircle className="h-4 w-4 shrink-0" />
                  <span>
                    Order cancelled
                    {selectedOrder.cancellation_reason
                      ? `: ${selectedOrder.cancellation_reason}`
                      : '.'}
                  </span>
                </div>
              ) : (
                <ol
                  className="grid grid-cols-5 gap-2"
                  aria-label="Order status progress"
                >
                  {LIFECYCLE_STEPS.map((step, idx) => {
                    const currentIdx = LIFECYCLE_STEPS.indexOf(selectedOrder.status);
                    const done = idx <= currentIdx;
                    return (
                      <li key={step} className="text-center">
                        <div
                          className={`mx-auto h-7 w-7 rounded-full flex items-center justify-center text-xs font-semibold ${
                            done
                              ? 'bg-emerald-600 text-white'
                              : 'bg-stone-100 text-stone-400'
                          }`}
                        >
                          {done ? <CheckCircle2 className="h-4 w-4" /> : idx + 1}
                        </div>
                        <p
                          className={`mt-1.5 text-[10px] font-medium leading-tight ${
                            done ? 'text-stone-900' : 'text-stone-400'
                          }`}
                        >
                          {step.replaceAll('_', ' ')}
                        </p>
                      </li>
                    );
                  })}
                </ol>
              )}

              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-stone-500 mb-2">
                  Items
                </h4>
                <ul className="divide-y divide-stone-100 border-y border-stone-200 text-sm">
                  {selectedOrder.items.map((item) => (
                    <li key={item.dish_id} className="flex justify-between py-2">
                      <span>
                        <strong>{item.quantity}×</strong> {item.name}
                      </span>
                      <span className="tabular-nums">₹{item.line_total}</span>
                    </li>
                  ))}
                </ul>
                <dl className="mt-2 space-y-1 text-sm">
                  <div className="flex justify-between text-stone-500">
                    <dt>Subtotal</dt>
                    <dd className="tabular-nums">₹{selectedOrder.subtotal}</dd>
                  </div>
                  <div className="flex justify-between text-stone-500">
                    <dt>Delivery fee</dt>
                    <dd className="tabular-nums">₹{selectedOrder.delivery_fee}</dd>
                  </div>
                  <div className="flex justify-between font-semibold text-stone-900">
                    <dt>Total</dt>
                    <dd className="tabular-nums">₹{selectedOrder.total}</dd>
                  </div>
                </dl>
              </div>

              <div>
                <h4 className="text-xs font-semibold uppercase tracking-wide text-stone-500 mb-2">
                  Status Timeline
                </h4>
                <ul className="space-y-1.5 text-xs text-stone-600">
                  {selectedOrder.timeline.map((ev, idx) => (
                    <li key={`${ev.status}-${idx}`} className="flex justify-between gap-2">
                      <span>
                        <strong className="text-stone-800">
                          {ev.status.replaceAll('_', ' ')}
                        </strong>{' '}
                        — {ev.note}
                      </span>
                      <span className="text-stone-400 shrink-0">
                        {new Date(ev.timestamp).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="flex flex-wrap gap-2 pt-2 border-t border-stone-100">
                {CANCELLABLE.has(selectedOrder.status) && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => handleCancel(selectedOrder.order_id)}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-white hover:bg-red-50 text-red-700 text-xs font-medium px-3 py-2 transition"
                  >
                    <XCircle className="h-3.5 w-3.5" />
                    Cancel order
                  </button>
                )}
                {selectedOrder.status !== 'DELIVERED' &&
                  selectedOrder.status !== 'CANCELLED' && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => handleAdvance(selectedOrder.order_id)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-stone-300 bg-stone-50 hover:bg-stone-100 text-stone-700 text-xs font-medium px-3 py-2 transition"
                    >
                      <FastForward className="h-3.5 w-3.5" />
                      Simulate next status
                    </button>
                  )}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
