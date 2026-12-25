import { ShieldAlert, CheckCircle, Clock, X, Loader2 } from 'lucide-react';
import type { ApprovalPromptState, PublicPreviewDto } from '../types';

interface OrderPreviewCardProps {
  preview: PublicPreviewDto;
  approvalPrompt: ApprovalPromptState | null;
  invalidated: boolean;
  busy: boolean;
  onApproveNormal: () => void;
  onApproveHighValue: () => void;
  onDecline: () => void;
}

export function OrderPreviewCard({
  preview,
  approvalPrompt,
  invalidated,
  busy,
  onApproveNormal,
  onApproveHighValue,
  onDecline,
}: OrderPreviewCardProps) {
  const isHighValueStep = approvalPrompt?.stage === 'HIGH_VALUE_APPROVAL';

  return (
    <div
      className={`rounded-2xl border p-4 shadow-sm ${
        invalidated
          ? 'bg-stone-50 border-stone-300'
          : isHighValueStep
            ? 'bg-amber-50 border-amber-300'
            : 'bg-white border-orange-200'
      }`}
      role="region"
      aria-label={isHighValueStep ? 'High-value order approval' : 'Order preview'}
    >
      <div className="flex items-start justify-between gap-3 mb-3">
        <div>
          <span
            className={`inline-block text-[11px] font-semibold uppercase tracking-wide px-2 py-0.5 rounded-full mb-1 ${
              invalidated
                ? 'bg-stone-200 text-stone-700'
                : isHighValueStep
                  ? 'bg-amber-200 text-amber-900'
                  : 'bg-orange-100 text-orange-800'
            }`}
          >
            {invalidated
              ? 'Preview outdated'
              : isHighValueStep
                ? 'Additional high-value approval required'
                : 'Order preview — awaiting your approval'}
          </span>
          <h3 className="text-sm font-semibold text-stone-900">
            {preview.restaurant_name}
          </h3>
        </div>
        <div className="flex items-center gap-1 text-xs text-stone-600 shrink-0">
          <Clock className="h-3.5 w-3.5" />
          <span>{preview.eta_minutes} min ETA</span>
        </div>
      </div>

      {invalidated && (
        <div className="mb-3 rounded-lg bg-amber-100 border border-amber-300 px-3 py-2 text-xs text-amber-900">
          Your cart or safety profile changed after this preview. Ask Genie for a fresh order preview before approving.
        </div>
      )}

      <ul className="divide-y divide-stone-100 border-y border-stone-200/80 mb-3 text-sm">
        {preview.items.map((item) => (
          <li
            key={item.dish_id}
            className="flex items-center justify-between py-2 gap-2"
          >
            <span className="text-stone-800">
              <span className="font-medium">{item.quantity}×</span> {item.name}
            </span>
            <span className="text-stone-700 tabular-nums">
              ₹{item.line_total}
              <span className="text-xs text-stone-400 ml-1">
                (₹{item.unit_price})
              </span>
            </span>
          </li>
        ))}
      </ul>

      <dl className="space-y-1 text-sm mb-3">
        <div className="flex justify-between text-stone-600">
          <dt>Subtotal</dt>
          <dd className="tabular-nums">₹{preview.subtotal}</dd>
        </div>
        <div className="flex justify-between text-stone-600">
          <dt>Delivery fee</dt>
          <dd className="tabular-nums">₹{preview.delivery_fee}</dd>
        </div>
        <div className="flex justify-between font-semibold text-stone-900 pt-1 border-t border-stone-200/80">
          <dt>Final total</dt>
          <dd className="tabular-nums">₹{preview.total}</dd>
        </div>
      </dl>

      {preview.requires_high_value_approval && !invalidated && (
        <div className="mb-3 flex items-start gap-2 rounded-lg bg-amber-100/90 border border-amber-300 px-3 py-2 text-xs text-amber-900">
          <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
          <span>
            {isHighValueStep
              ? 'This order exceeds ₹2,000. Your first approval is recorded. Confirm explicitly below to request a single-use server-side high-value approval and place the order.'
              : 'This order exceeds ₹2,000. Two separate explicit approvals are required: normal preview approval first, then high-value approval.'}
          </span>
        </div>
      )}

      {!invalidated && (
        <div className="flex flex-wrap gap-2">
          {isHighValueStep ? (
            <button
              type="button"
              disabled={busy}
              onClick={onApproveHighValue}
              className="flex-1 min-w-[200px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 disabled:bg-amber-300 text-white text-sm font-medium px-4 py-2 transition"
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <ShieldAlert className="h-4 w-4" />
              )}
              Approve High-Value Order (₹{preview.total})
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={onApproveNormal}
              className="flex-1 min-w-[180px] inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:bg-emerald-300 text-white text-sm font-medium px-4 py-2 transition"
            >
              {busy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <CheckCircle className="h-4 w-4" />
              )}
              {preview.requires_high_value_approval
                ? 'Confirm Preview (Step 1 of 2)'
                : `Approve & Place Order (₹${preview.total})`}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={onDecline}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-stone-300 bg-white hover:bg-stone-50 text-stone-700 text-sm font-medium px-3 py-2 transition"
          >
            <X className="h-4 w-4" />
            Decline / Edit
          </button>
        </div>
      )}
    </div>
  );
}
