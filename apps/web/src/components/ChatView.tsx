import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  Send,
  Square,
  Plus,
  MessageSquare,
  Sparkles,
  RotateCcw,
  CheckCircle2,
  ArrowRight,
  HelpCircle,
} from 'lucide-react';
import { ToolTraceTimeline } from './ToolTraceTimeline';
import { OrderPreviewCard } from './OrderPreviewCard';
import { AssistantMarkdown } from './AssistantMarkdown';
import type {
  ApprovalPromptState,
  ChatMessageItem,
  ConversationSummary,
  OrderPlacedCardData,
  PublicPreviewDto,
} from '../types';

const SUGGESTED_PROMPTS = [
  'Find vegetarian South Indian restaurants near me',
  'Order something spicy under ₹300, no peanuts',
  'Show me restaurants with delivery under 30 minutes',
  'Find Jain food options',
];

interface ChatViewProps {
  conversations: ConversationSummary[];
  activeConversationId: string | null;
  messages: ChatMessageItem[];
  streaming: boolean;
  preview: PublicPreviewDto | null;
  approvalPrompt: ApprovalPromptState | null;
  previewInvalidated: boolean;
  lastPlacedOrder: OrderPlacedCardData | null;
  userCity: string;
  userDiet: string;
  userAllergens: string[];
  onSelectConversation: (id: string) => void;
  onNewConversation: () => void;
  onSendMessage: (text: string) => void;
  onStopStream: () => void;
  onApproveNormal: () => void;
  onApproveHighValue: () => void;
  onDeclineApproval: () => void;
  onTrackOrder: (orderId: string) => void;
}

export function ChatView({
  conversations,
  activeConversationId,
  messages,
  streaming,
  preview,
  approvalPrompt,
  previewInvalidated,
  lastPlacedOrder,
  userCity,
  userDiet,
  userAllergens,
  onSelectConversation,
  onNewConversation,
  onSendMessage,
  onStopStream,
  onApproveNormal,
  onApproveHighValue,
  onDeclineApproval,
  onTrackOrder,
}: ChatViewProps) {
  const [draft, setDraft] = useState('');
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, preview, approvalPrompt, lastPlacedOrder, streaming]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || streaming) return;
    setDraft('');
    onSendMessage(text);
  };

  return (
    <div className="flex h-full min-h-0">
      {/* Conversation Sidebar */}
      <aside
        className="hidden lg:flex w-64 shrink-0 flex-col bg-stone-100/70 border-r border-stone-200"
        aria-label="Conversations"
      >
        <div className="p-3 border-b border-stone-200">
          <button
            type="button"
            onClick={onNewConversation}
            className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-stone-900 hover:bg-stone-800 text-white text-xs font-medium py-2 transition"
          >
            <Plus className="h-3.5 w-3.5" />
            New conversation
          </button>
        </div>

        <div className="flex-1 overflow-y-auto chat-scroll p-2 space-y-1">
          {conversations.length === 0 ? (
            <p className="text-xs text-stone-400 px-2 py-4 text-center">
              No conversations yet.
            </p>
          ) : (
            conversations.map((conv) => (
              <button
                key={conv.id}
                type="button"
                onClick={() => onSelectConversation(conv.id)}
                className={`w-full text-left flex items-center gap-2 px-2.5 py-2 rounded-lg text-xs transition ${conv.id === activeConversationId
                  ? 'bg-white text-stone-900 font-medium shadow-sm border border-stone-200'
                  : 'text-stone-600 hover:bg-stone-200/60'
                  }`}
              >
                <MessageSquare className="h-3.5 w-3.5 shrink-0 text-stone-400" />
                <span className="truncate">{conv.title}</span>
              </button>
            ))
          )}
        </div>
      </aside>

      {/* Main Chat Area */}
      <section className="flex-1 flex flex-col min-w-0 h-full bg-stone-50">
        <div className="flex-1 overflow-y-auto chat-scroll px-4 sm:px-6 py-5">
          <div className="max-w-3xl mx-auto space-y-4">
            {messages.length === 0 && !streaming && (
              <div className="py-10 text-center">
                <div className="mx-auto mb-4 h-12 w-12 rounded-2xl bg-orange-100 flex items-center justify-center">
                  <Sparkles className="h-6 w-6 text-orange-600" />
                </div>
                <h2 className="text-lg font-semibold text-stone-900">
                  What are you craving in {userCity}?
                </h2>
                <p className="text-sm text-stone-500 mt-1 max-w-md mx-auto">
                  Your profile: <strong className="text-stone-700">{userDiet}</strong>
                  {userAllergens.length > 0 && (
                    <> · blocking <strong className="text-red-600">{userAllergens.join(', ')}</strong></>
                  )}

                </p>
                <p className="text-sm text-stone-500 leading-relaxed">
                  Discover restaurants, explore menus and manage orders
                  through MCP-powered AI.
                </p>
                <div className="mt-6 grid sm:grid-cols-2 gap-2 max-w-xl mx-auto">
                  {SUGGESTED_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => onSendMessage(prompt)}
                      className="text-left rounded-xl border border-stone-200 bg-white hover:border-orange-300 hover:bg-orange-50/40 px-3.5 py-2.5 text-xs text-stone-700 transition"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] sm:max-w-[78%] ${msg.role === 'user' ? 'items-end' : 'items-start'
                    }`}
                >
                  {msg.role === 'assistant' && (
                    <ToolTraceTimeline traces={msg.toolTraces} />
                  )}

                  <div
                    className={`rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${msg.role === 'user'
                      ? 'bg-orange-600 text-white rounded-br-sm whitespace-pre-wrap'
                      : msg.isError
                        ? 'bg-red-50 text-red-800 border border-red-200 rounded-bl-sm whitespace-pre-wrap'
                        : 'bg-white text-stone-800 border border-stone-200 rounded-bl-sm shadow-sm'
                      }`}
                  >
                    {msg.role === 'assistant' && !msg.isError ? (
                      msg.content ? (
                        <AssistantMarkdown content={msg.content} />
                      ) : streaming ? (
                        'Thinking...'
                      ) : (
                        ''
                      )
                    ) : (
                      msg.content || (streaming ? 'Thinking...' : '')
                    )}
                  </div>

                  {msg.clarificationQuestion && (
                    <div className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-orange-700">
                      <HelpCircle className="h-3 w-3" />
                      <span>Genie needs clarification before ordering</span>
                    </div>
                  )}

                  {msg.isError && msg.retryText && (
                    <button
                      type="button"
                      onClick={() => onSendMessage(msg.retryText!)}
                      className="mt-1.5 inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:underline"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Retry message
                    </button>
                  )}
                </div>
              </div>
            ))}

            {preview && (
              <div className="max-w-lg">
                <OrderPreviewCard
                  preview={preview}
                  approvalPrompt={approvalPrompt}
                  invalidated={previewInvalidated}
                  busy={streaming}
                  onApproveNormal={onApproveNormal}
                  onApproveHighValue={onApproveHighValue}
                  onDecline={onDeclineApproval}
                />
              </div>
            )}

            {lastPlacedOrder && (
              <div
                className="max-w-lg rounded-2xl bg-emerald-50 border border-emerald-200 p-4 flex items-center justify-between gap-3"
                role="status"
              >
                <div className="flex items-start gap-2.5">
                  <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
                  <div>
                    <p className="text-sm font-semibold text-emerald-900">
                      Order placed!
                    </p>
                    <p className="text-xs text-emerald-800">
                      {lastPlacedOrder.restaurant_name} · ₹{lastPlacedOrder.total} · Est.{' '}
                      {lastPlacedOrder.eta_minutes} min
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onTrackOrder(lastPlacedOrder.order_id)}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium px-3 py-1.5 shrink-0"
                >
                  Track
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        </div>

        {/* Composer */}
        <form
          onSubmit={handleSubmit}
          className="border-t border-stone-200 bg-white px-4 sm:px-6 py-3"
        >
          <div className="max-w-3xl mx-auto flex items-end gap-2">
            <label htmlFor="chat-input" className="sr-only">
              Message Genie
            </label>
            <textarea
              id="chat-input"
              rows={1}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  if (draft.trim() && !streaming) {
                    const text = draft.trim();
                    setDraft('');
                    onSendMessage(text);
                  }
                }
              }}
              placeholder="Ask Genie to find dishes, edit your cart, or preview an order..."
              className="flex-1 resize-none rounded-xl border border-stone-300 px-3.5 py-2.5 text-sm max-h-32"
            />
            {streaming ? (
              <button
                type="button"
                onClick={onStopStream}
                aria-label="Stop response"
                className="inline-flex items-center justify-center h-10 w-10 rounded-xl bg-stone-800 hover:bg-stone-900 text-white transition shrink-0"
              >
                <Square className="h-4 w-4" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!draft.trim()}
                aria-label="Send message"
                className="inline-flex items-center justify-center h-10 w-10 rounded-xl bg-orange-600 hover:bg-orange-700 disabled:bg-stone-200 disabled:text-stone-400 text-white transition shrink-0"
              >
                <Send className="h-4 w-4" />
              </button>
            )}
          </div>
        </form>
      </section>
    </div>
  );
}
