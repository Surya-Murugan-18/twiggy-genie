import { useCallback, useEffect, useRef, useState } from 'react';
import {
  UtensilsCrossed,
  MessageSquare,
  Store,
  Package,
  User,
  LogOut,
  ShoppingBag,
  Loader2,
  X,
} from 'lucide-react';
import { useAuth } from './hooks/useAuth';
import {
  ApiClientError,
  cartApi,
  conversationsApi,
  mapPersistedToolCalls,
} from './lib/api';
import { streamSse } from './lib/sse';
import { AuthScreen } from './components/AuthScreen';
import { ChatView } from './components/ChatView';
import { CartPanel } from './components/CartPanel';
import { RestaurantsPanel } from './components/RestaurantsPanel';
import { OrdersPanel } from './components/OrdersPanel';
import { ProfilePanel } from './components/ProfilePanel';
import type {
  ApprovalPromptState,
  CartDto,
  ChatMessageItem,
  ConversationSummary,
  OrderPlacedCardData,
  PublicPreviewDto,
  ToolTraceItem,
} from './types';

type Tab = 'chat' | 'restaurants' | 'orders' | 'profile';

export function App() {
  const auth = useAuth();
  const [tab, setTab] = useState<Tab>('chat');
  const [mobileCartOpen, setMobileCartOpen] = useState(false);

  const [cart, setCart] = useState<CartDto | null>(null);
  const [cartLoading, setCartLoading] = useState(false);
  const [cartError, setCartError] = useState<string | null>(null);
  const [previewInvalidated, setPreviewInvalidated] = useState(false);

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConvId, setActiveConvId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [streaming, setStreaming] = useState(false);
  const [preview, setPreview] = useState<PublicPreviewDto | null>(null);
  const [approvalPrompt, setApprovalPrompt] = useState<ApprovalPromptState | null>(null);
  const [lastPlacedOrder, setLastPlacedOrder] = useState<OrderPlacedCardData | null>(null);
  const [trackedOrderId, setTrackedOrderId] = useState<string | null>(null);

  const streamAbortRef = useRef<AbortController | null>(null);

  const refreshCart = useCallback(async () => {
    if (!auth.token) return;
    setCartLoading(true);
    setCartError(null);
    try {
      const res = await cartApi.get(auth.token, auth.handleUnauthorized);
      setCart(res.cart);
    } catch (err) {
      setCartError(
        err instanceof ApiClientError ? err.message : 'Unable to refresh cart.',
      );
    } finally {
      setCartLoading(false);
    }
  }, [auth.token, auth.handleUnauthorized]);

  const refreshConversations = useCallback(async () => {
    if (!auth.token) return;
    try {
      const res = await conversationsApi.list(auth.token, auth.handleUnauthorized);
      setConversations(res.conversations);
    } catch {
      // handled silently on list refresh
    }
  }, [auth.token, auth.handleUnauthorized]);

  // Reset all client state cleanly when switching users or logging out
  useEffect(() => {
    streamAbortRef.current?.abort();
    setCart(null);
    setCartError(null);
    setConversations([]);
    setActiveConvId(null);
    setMessages([]);
    setPreview(null);
    setApprovalPrompt(null);
    setPreviewInvalidated(false);
    setLastPlacedOrder(null);
    setTrackedOrderId(null);
    setTab('chat');

    if (auth.token && auth.user) {
      void refreshCart();
      void refreshConversations();
    }
  }, [auth.token, auth.user?.id, refreshCart, refreshConversations]);

  const selectConversation = async (id: string) => {
    if (!auth.token) return;
    streamAbortRef.current?.abort();
    setStreaming(false);
    setActiveConvId(id);
    setLastPlacedOrder(null);
    setPreviewInvalidated(false);
    try {
      const res = await conversationsApi.get(auth.token, id, auth.handleUnauthorized);
      const mapped: ChatMessageItem[] = res.conversation.messages
        .filter((m): m is typeof m & { role: 'user' | 'assistant' } =>
          m.role === 'user' || m.role === 'assistant',
        )
        .map((m) => ({
          id: m.id,
          role: m.role,
          content: m.content,
          toolTraces: mapPersistedToolCalls(m.tool_calls),
          createdAt: m.created_at,
        }));
      setMessages(mapped);

      // Restore pending preview metadata safely (no raw tokens ever stored!)
      const lastAssistant = [...res.conversation.messages]
        .reverse()
        .find((m) => m.role === 'assistant');
      const state = lastAssistant?.metadata?.state as
        | { phase?: string; pending_preview?: PublicPreviewDto | null }
        | undefined;
      if (state?.pending_preview) {
        setPreview(state.pending_preview);
        setApprovalPrompt({
          stage:
            state.phase === 'AWAITING_HIGH_VALUE_APPROVAL'
              ? 'HIGH_VALUE_APPROVAL'
              : 'ORDER_CONFIRMATION',
          total: state.pending_preview.total,
          message: 'Please confirm to proceed.',
        });
      } else {
        setPreview(null);
        setApprovalPrompt(null);
      }
    } catch {
      setMessages([]);
    }
  };

  const handleNewConversation = () => {
    streamAbortRef.current?.abort();
    setStreaming(false);
    setActiveConvId(null);
    setMessages([]);
    setPreview(null);
    setApprovalPrompt(null);
    setPreviewInvalidated(false);
    setLastPlacedOrder(null);
    setTab('chat');
  };

  const runChatStream = async (
    text: string,
    action?:
      | { type: 'APPROVE_ORDER' }
      | { type: 'APPROVE_HIGH_VALUE' }
      | { type: 'CANCEL_APPROVAL' },
  ) => {
    if (!auth.token || streaming) return;

    const userMsgId = `u_${Date.now()}`;
    const assistantMsgId = `a_${Date.now() + 1}`;

    setMessages((prev) => [
      ...prev,
      {
        id: userMsgId,
        role: 'user',
        content: text,
        toolTraces: [],
        createdAt: new Date().toISOString(),
      },
      {
        id: assistantMsgId,
        role: 'assistant',
        content: '',
        toolTraces: [],
        createdAt: new Date().toISOString(),
      },
    ]);

    setStreaming(true);
    setTab('chat');
    if (action?.type === 'CANCEL_APPROVAL') {
      setPreview(null);
      setApprovalPrompt(null);
      setPreviewInvalidated(false);
    }

    const controller = new AbortController();
    streamAbortRef.current = controller;

    let hadError = false;
    let errorMessage = '';
    let resolvedConvId = activeConvId;

    const updateAssistant = (updater: (msg: ChatMessageItem) => ChatMessageItem) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === assistantMsgId ? updater(m) : m)),
      );
    };

    try {
      await streamSse('/api/chat/stream', {
        token: auth.token,
        signal: controller.signal,
        onUnauthorized: auth.handleUnauthorized,
        body: {
          ...(resolvedConvId ? { conversationId: resolvedConvId } : {}),
          message: text,
          ...(action ? { action } : {}),
        },
        onEvent: ({ event, data }) => {
          switch (event) {
            case 'message_start': {
              const cid = data.conversationId as string | undefined;
              if (cid) {
                resolvedConvId = cid;
                setActiveConvId(cid);
              }
              break;
            }
            case 'assistant_delta': {
              const delta = String(data.delta ?? '');
              updateAssistant((m) => ({
                ...m,
                content: m.content + delta,
              }));
              break;
            }
            case 'tool_call_start': {
              const callId = String(data.callId ?? '');
              const tool = String(data.tool ?? '');
              updateAssistant((m) => {
                if (m.toolTraces.some((t) => t.callId === callId)) return m;
                const nextTrace: ToolTraceItem = {
                  callId,
                  tool,
                  status: 'running',
                  summary: 'Running...',
                };
                return { ...m, toolTraces: [...m.toolTraces, nextTrace] };
              });
              break;
            }
            case 'tool_call_result': {
              const callId = String(data.callId ?? '');
              const tool = String(data.tool ?? '');
              const ok = Boolean(data.ok);
              const durationMs =
                typeof data.durationMs === 'number' ? data.durationMs : undefined;
              const summary = String(data.summary ?? '');
              const errorCode =
                typeof data.errorCode === 'string' ? data.errorCode : undefined;

              updateAssistant((m) => {
                const exists = m.toolTraces.some((t) => t.callId === callId);
                const updatedTrace: ToolTraceItem = {
                  callId,
                  tool,
                  status: ok ? 'ok' : 'error',
                  durationMs,
                  summary,
                  ...(errorCode ? { errorCode } : {}),
                };
                return {
                  ...m,
                  toolTraces: exists
                    ? m.toolTraces.map((t) =>
                        t.callId === callId ? updatedTrace : t,
                      )
                    : [...m.toolTraces, updatedTrace],
                };
              });

              if (ok && (tool === 'add_to_cart' || tool === 'view_cart' || tool === 'place_order')) {
                void refreshCart();
                if (tool === 'add_to_cart' && preview) {
                  setPreviewInvalidated(true);
                }
              }
              break;
            }
            case 'clarification_required': {
              updateAssistant((m) => ({
                ...m,
                clarificationQuestion: String(data.question ?? ''),
              }));
              break;
            }
            case 'preview_ready': {
              const p = data.preview as PublicPreviewDto | undefined;
              if (p) {
                setPreview(p);
                setPreviewInvalidated(false);
                setLastPlacedOrder(null);
              }
              break;
            }
            case 'approval_required': {
              const stage =
                data.stage === 'HIGH_VALUE_APPROVAL'
                  ? 'HIGH_VALUE_APPROVAL'
                  : 'ORDER_CONFIRMATION';
              setApprovalPrompt({
                stage,
                total: Number(data.total ?? 0),
                message: String(data.message ?? ''),
              });
              break;
            }
            case 'order_placed': {
              setLastPlacedOrder({
                order_id: String(data.order_id ?? ''),
                status: String(data.status ?? 'PLACED'),
                restaurant_name: String(data.restaurant_name ?? ''),
                total: Number(data.total ?? 0),
                delivery_fee: Number(data.delivery_fee ?? 0),
                eta_minutes: Number(data.eta_minutes ?? 0),
              });
              setPreview(null);
              setApprovalPrompt(null);
              setPreviewInvalidated(false);
              void refreshCart();
              break;
            }
            case 'error': {
              hadError = true;
              errorMessage = String(data.message ?? 'An error occurred.');
              break;
            }
            case 'message_complete': {
              const fullText = String(data.assistantMessage ?? '');
              const st = data.state as
                | { phase?: string; pending_preview?: PublicPreviewDto | null }
                | undefined;
              updateAssistant((m) => ({
                ...m,
                content: fullText || m.content,
                ...(hadError ? { isError: true, retryText: text } : {}),
              }));
              if (st && !st.pending_preview) {
                setPreview(null);
                setApprovalPrompt(null);
              }
              void refreshConversations();
              break;
            }
          }
        },
      });
    } catch (err) {
      if (controller.signal.aborted) {
        updateAssistant((m) => ({
          ...m,
          content: m.content || 'Response stopped.',
        }));
      } else {
        const msg =
          err instanceof Error ? err.message : errorMessage || 'Connection interrupted.';
        updateAssistant((m) => ({
          ...m,
          content: m.content || msg,
          isError: true,
          retryText: text,
        }));
      }
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
      }
      setStreaming(false);
    }
  };

  const handleCartMutation = async (
    fn: () => Promise<{ cart: CartDto; confirmation_invalidated: boolean }>,
  ) => {
    setCartLoading(true);
    setCartError(null);
    try {
      const res = await fn();
      setCart(res.cart);
      if (res.confirmation_invalidated || preview) {
        setPreviewInvalidated(true);
        setApprovalPrompt(null);
      }
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : 'Cart update failed.';
      setCartError(msg);
      throw err;
    } finally {
      setCartLoading(false);
    }
  };

  if (auth.loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-stone-50 text-stone-500 gap-2 text-sm">
        <Loader2 className="h-4 w-4 animate-spin text-orange-600" />
        Loading Twiggy Genie...
      </div>
    );
  }

  if (!auth.token || !auth.user) {
    return (
      <AuthScreen
        sessionExpiredMessage={auth.sessionExpiredMessage}
        onLogin={auth.login}
        onSignup={auth.signup}
      />
    );
  }

  const navItems: Array<{ id: Tab; label: string; icon: typeof MessageSquare }> = [
    { id: 'chat', label: 'Genie', icon: MessageSquare },
    { id: 'restaurants', label: 'Restaurants', icon: Store },
    { id: 'orders', label: 'Orders', icon: Package },
    { id: 'profile', label: 'Profile', icon: User },
  ];

  return (
    <div className="h-screen flex flex-col bg-stone-50 overflow-hidden">
      {/* Header */}
      <header className="h-14 shrink-0 bg-white border-b border-stone-200 px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="h-8 w-8 rounded-lg bg-orange-600 flex items-center justify-center">
            <UtensilsCrossed className="h-4 w-4 text-white" />
          </div>
          <span className="font-semibold text-sm text-stone-900 hidden sm:inline">
            Twiggy Genie
          </span>
        </div>

        <nav className="flex items-center gap-1" aria-label="Main navigation">
          {navItems.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => setTab(id)}
              aria-current={tab === id ? 'page' : undefined}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition ${
                tab === id
                  ? 'bg-orange-100 text-orange-800'
                  : 'text-stone-600 hover:bg-stone-100 hover:text-stone-900'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">{label}</span>
            </button>
          ))}
        </nav>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setMobileCartOpen(true)}
            aria-label="Open cart"
            className="xl:hidden relative p-2 rounded-lg text-stone-600 hover:bg-stone-100"
          >
            <ShoppingBag className="h-4 w-4" />
            {cart && cart.item_count > 0 && (
              <span className="absolute -top-0.5 -right-0.5 h-4 min-w-[16px] px-1 rounded-full bg-orange-600 text-white text-[10px] font-semibold flex items-center justify-center">
                {cart.item_count}
              </span>
            )}
          </button>
          <span className="hidden md:inline text-xs text-stone-500">
            {auth.user.name}
          </span>
          <button
            type="button"
            onClick={auth.logout}
            aria-label="Sign out"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium text-stone-600 hover:bg-stone-100 hover:text-stone-900 transition"
          >
            <LogOut className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Sign out</span>
          </button>
        </div>
      </header>

      {/* Main Content + Desktop Live Cart */}
      <div className="flex-1 flex min-h-0">
        <main className="flex-1 min-w-0 overflow-y-auto">
          {tab === 'chat' && (
            <ChatView
              conversations={conversations}
              activeConversationId={activeConvId}
              messages={messages}
              streaming={streaming}
              preview={preview}
              approvalPrompt={approvalPrompt}
              previewInvalidated={previewInvalidated}
              lastPlacedOrder={lastPlacedOrder}
              userCity={auth.user.city}
              userDiet={auth.user.diet}
              userAllergens={auth.user.allergens}
              onSelectConversation={selectConversation}
              onNewConversation={handleNewConversation}
              onSendMessage={(text) => void runChatStream(text)}
              onStopStream={() => streamAbortRef.current?.abort()}
              onApproveNormal={() =>
                void runChatStream('Yes, place the order.', {
                  type: 'APPROVE_ORDER',
                })
              }
              onApproveHighValue={() =>
                void runChatStream('Yes, I approve the high-value order.', {
                  type: 'APPROVE_HIGH_VALUE',
                })
              }
              onDeclineApproval={() =>
                void runChatStream('No, cancel that preview.', {
                  type: 'CANCEL_APPROVAL',
                })
              }
              onTrackOrder={(orderId) => {
                setTrackedOrderId(orderId);
                setTab('orders');
              }}
            />
          )}

          {tab === 'restaurants' && (
            <RestaurantsPanel
              token={auth.token}
              userCity={auth.user.city}
              onUnauthorized={auth.handleUnauthorized}
              onAddDish={async (dishId) => {
                await handleCartMutation(() =>
                  cartApi.addItem(
                    auth.token!,
                    { dishId, quantity: 1 },
                    auth.handleUnauthorized,
                  ),
                );
              }}
            />
          )}

          {tab === 'orders' && (
            <OrdersPanel
              token={auth.token}
              initialOrderId={trackedOrderId}
              onUnauthorized={auth.handleUnauthorized}
            />
          )}

          {tab === 'profile' && (
            <ProfilePanel
              token={auth.token}
              user={auth.user}
              onUpdated={auth.setUser}
              onUnauthorized={auth.handleUnauthorized}
              onSafetyUpdated={() => {
                setPreviewInvalidated(true);
                setApprovalPrompt(null);
                void refreshCart();
              }}
            />
          )}
        </main>

        {/* Desktop Live Cart Rail */}
        <div className="hidden xl:block w-80 shrink-0 h-full">
          <CartPanel
            cart={cart}
            loading={cartLoading}
            error={cartError}
            previewInvalidatedBanner={previewInvalidated}
            onRefresh={() => void refreshCart()}
            onUpdateQty={(itemId, qty) =>
              void handleCartMutation(() =>
                qty <= 0
                  ? cartApi.removeItem(auth.token!, itemId, auth.handleUnauthorized)
                  : cartApi.updateItem(auth.token!, itemId, qty, auth.handleUnauthorized),
              )
            }
            onRemoveItem={(itemId) =>
              void handleCartMutation(() =>
                cartApi.removeItem(auth.token!, itemId, auth.handleUnauthorized),
              )
            }
            onClearCart={() =>
              void handleCartMutation(() =>
                cartApi.clear(auth.token!, auth.handleUnauthorized),
              )
            }
            onRequestPreview={() => void runChatStream('Preview my order.')}
          />
        </div>
      </div>

      {/* Mobile Cart Drawer */}
      {mobileCartOpen && (
        <div className="xl:hidden fixed inset-0 z-50 flex justify-end bg-black/40">
          <div className="w-full max-w-sm h-full bg-white shadow-xl flex flex-col">
            <div className="flex justify-end p-2 border-b border-stone-200">
              <button
                type="button"
                onClick={() => setMobileCartOpen(false)}
                aria-label="Close cart"
                className="p-1.5 rounded-lg text-stone-600 hover:bg-stone-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="flex-1 min-h-0">
              <CartPanel
                cart={cart}
                loading={cartLoading}
                error={cartError}
                previewInvalidatedBanner={previewInvalidated}
                onRefresh={() => void refreshCart()}
                onUpdateQty={(itemId, qty) =>
                  void handleCartMutation(() =>
                    qty <= 0
                      ? cartApi.removeItem(auth.token!, itemId, auth.handleUnauthorized)
                      : cartApi.updateItem(auth.token!, itemId, qty, auth.handleUnauthorized),
                  )
                }
                onRemoveItem={(itemId) =>
                  void handleCartMutation(() =>
                    cartApi.removeItem(auth.token!, itemId, auth.handleUnauthorized),
                  )
                }
                onClearCart={() =>
                  void handleCartMutation(() =>
                    cartApi.clear(auth.token!, auth.handleUnauthorized),
                  )
                }
                onRequestPreview={() => {
                  setMobileCartOpen(false);
                  void runChatStream('Preview my order.');
                }}
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
