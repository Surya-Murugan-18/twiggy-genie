import { CheckCircle2, Loader2, XCircle, ChevronDown, ChevronRight } from 'lucide-react';
import { useState } from 'react';
import type { ToolTraceItem } from '../types';

const TOOL_LABELS: Record<string, string> = {
  search_restaurants: 'Searching restaurants',
  get_menu: 'Retrieving menu',
  add_to_cart: 'Updating cart',
  view_cart: 'Checking cart',
  preview_order: 'Calculating order preview',
  place_order: 'Placing order',
  track_order: 'Tracking order',
  cancel_order: 'Cancelling order',
};

interface ToolTraceTimelineProps {
  traces: ToolTraceItem[];
}

export function ToolTraceTimeline({ traces }: ToolTraceTimelineProps) {
  const [expanded, setExpanded] = useState(true);

  if (traces.length === 0) return null;

  return (
    <div
      className="mb-2 rounded-xl border border-stone-200 bg-stone-50/80 overflow-hidden"
      aria-label="Assistant tool activity"
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="w-full flex items-center justify-between px-3 py-1.5 text-xs font-medium text-stone-600 hover:bg-stone-100 transition"
      >
        <span className="flex items-center gap-1.5">
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5" />
          )}
          Activity ({traces.length} {traces.length === 1 ? 'step' : 'steps'})
        </span>
      </button>

      {expanded && (
        <ol className="divide-y divide-stone-100 border-t border-stone-200/70">
          {traces.map((trace, idx) => {
            const label = TOOL_LABELS[trace.tool] ?? trace.tool;
            return (
              <li
                key={trace.callId}
                className="flex items-start gap-2.5 px-3 py-2 text-xs"
              >
                <span className="mt-0.5 shrink-0">
                  {trace.status === 'running' && (
                    <Loader2 className="h-3.5 w-3.5 text-orange-600 animate-spin" />
                  )}
                  {trace.status === 'ok' && (
                    <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" />
                  )}
                  {trace.status === 'error' && (
                    <XCircle className="h-3.5 w-3.5 text-red-600" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-stone-800">
                      {idx + 1}. {label}
                    </span>
                    {trace.durationMs !== undefined && (
                      <span className="text-[11px] text-stone-400 tabular-nums">
                        {trace.durationMs}ms
                      </span>
                    )}
                  </div>
                  <p
                    className={`mt-0.5 break-words ${
                      trace.status === 'error' ? 'text-red-600' : 'text-stone-500'
                    }`}
                  >
                    {trace.summary}
                  </p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
