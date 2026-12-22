import { useCallback, useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ToastData } from '@/components/NotificationToast';
import { useAuthModal } from '@/contexts/AuthModalContext';
import { useLanguage } from '@/contexts/LanguageContext';
import type { TranslationKey } from '@/i18n/translations';
import {
  toWilloError,
  willoApi,
  type WilloAction,
  type WilloError,
  type WilloErrorKind,
  type WilloRole,
  type WilloTtsProvider,
} from '@/services/willo';

export const WILLO_LAST_CONVERSATION_KEY = 'willo-last-conversation-id';
export const WILLO_SEND_TIMESTAMPS_KEY = 'willo-send-timestamps';
/** Miroir de settings.WILLO_MAX_MESSAGES_PER_HOUR (backend). */
export const WILLO_HOURLY_LIMIT = 60;

const HOUR_MS = 60 * 60 * 1000;
// Sans horodatage local exploitable après un 429, on bloque l'envoi ce temps-là
const RATE_LIMIT_FALLBACK_MS = 10 * 60 * 1000;

export type WilloMessageStatus = 'sent' | 'pending' | 'failed';

export interface WilloChatMessage {
  id: string;
  role: WilloRole;
  content: string;
  createdAt: string;
  /** Messages du client : `pending` pendant l'envoi, `failed` → bouton Réessayer. */
  status: WilloMessageStatus;
  actions: WilloAction[];
  /**
   * Message client envoyé via le micro : la réponse de l'assistant est lue à
   * voix haute (TTS). Non persisté serveur : local à la session courante.
   */
  wasVoice?: boolean;
}

const TOAST_KEY_BY_KIND: Partial<Record<WilloErrorKind, TranslationKey>> = {
  rate_limited: 'willo.error.ratelimit',
  unavailable: 'willo.error.unavailable',
  bad_request: 'willo.error.badrequest',
  network: 'willo.error.network',
  forbidden: 'willo.error.conversationLost',
  not_found: 'willo.error.conversationLost',
};

// ─── Quota horaire local ─────────────────────────────────────────────────────
// Le serveur ne renvoie pas le quota restant : on compte les envois de la
// dernière heure sur cet appareil (approximation acceptée, cf. étape 3).

async function readRecentSends(now: number): Promise<number[]> {
  let stored: unknown = [];
  try {
    stored = JSON.parse((await AsyncStorage.getItem(WILLO_SEND_TIMESTAMPS_KEY)) ?? '[]');
  } catch {
    stored = [];
  }
  const all = Array.isArray(stored) ? stored.filter((v): v is number => typeof v === 'number') : [];
  const recent = all.filter((ts) => now - ts < HOUR_MS);
  if (recent.length !== all.length) {
    await AsyncStorage.setItem(WILLO_SEND_TIMESTAMPS_KEY, JSON.stringify(recent));
  }
  return recent;
}

/** Envois restants sur l'heure glissante ; purge au passage les horodatages expirés. */
export async function getRemainingHour(now = Date.now()): Promise<number> {
  const recent = await readRecentSends(now);
  return Math.max(0, WILLO_HOURLY_LIMIT - recent.length);
}

async function recordSend(now = Date.now()): Promise<number> {
  const recent = [...(await readRecentSends(now)), now];
  await AsyncStorage.setItem(WILLO_SEND_TIMESTAMPS_KEY, JSON.stringify(recent));
  return Math.max(0, WILLO_HOURLY_LIMIT - recent.length);
}

/** Moment où un envoi se libère : le plus ancien envoi local sort de l'heure. */
async function rateLimitEndsAt(now = Date.now()): Promise<number> {
  const recent = await readRecentSends(now);
  return recent.length > 0 ? Math.min(...recent) + HOUR_MS : now + RATE_LIMIT_FALLBACK_MS;
}

// ─── Hook ────────────────────────────────────────────────────────────────────

let localIdSeq = 0;
const nextLocalId = () => `local-${Date.now()}-${++localIdSeq}`;

/**
 * État et envoi des messages de l'écran Willo (one-shot, pas de streaming).
 *
 * Au montage : quota local + reprise de la dernière conversation
 * (`willo-last-conversation-id`). La requête en cours n'est jamais annulée au
 * démontage : la réponse est sauvegardée côté serveur et l'id de
 * conversation persisté, l'écran la retrouvera à la prochaine ouverture.
 */
export function useWilloChat() {
  const { t } = useLanguage();
  const { showLoginModal } = useAuthModal();

  const [messages, setMessages] = useState<WilloChatMessage[]>([]);
  const [isTyping, setIsTyping] = useState(false);
  const [isLoadingHistory, setIsLoadingHistory] = useState(true);
  const [conversationId, setConversationId] = useState<number | null>(null);
  const [error, setError] = useState<WilloError | null>(null);
  const [remainingHour, setRemainingHour] = useState(WILLO_HOURLY_LIMIT);
  const [rateLimitedUntil, setRateLimitedUntil] = useState<number | null>(null);
  const [toast, setToast] = useState<ToastData | null>(null);
  const [ttsProvider, setTtsProvider] = useState<WilloTtsProvider>('native');
  // Id du dernier message assistant dont le tour client a été envoyé en vocal :
  // l'écran lit à voix haute ce message-là quand il arrive, puis le flag est
  // consommé (pas de relecture automatique au montage ou au recharger d'une
  // conversation).
  const [pendingSpeakMessageId, setPendingSpeakMessageId] = useState<string | null>(null);

  // Valeurs lues par les callbacks asynchrones (toujours la dernière)
  const conversationIdRef = useRef<number | null>(null);
  const messagesRef = useRef<WilloChatMessage[]>([]);
  const inFlightRef = useRef(false);
  const retryRef = useRef<(messageId: string) => Promise<void>>(async () => {});
  const unblockTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const updateMessages = useCallback((update: (prev: WilloChatMessage[]) => WilloChatMessage[]) => {
    setMessages((prev) => {
      const next = update(prev);
      messagesRef.current = next;
      return next;
    });
  }, []);

  const persistConversationId = useCallback(async (id: number | null) => {
    conversationIdRef.current = id;
    setConversationId(id);
    try {
      if (id == null) await AsyncStorage.removeItem(WILLO_LAST_CONVERSATION_KEY);
      else await AsyncStorage.setItem(WILLO_LAST_CONVERSATION_KEY, String(id));
    } catch {
      // Stockage indisponible : la conversation reste utilisable en mémoire
    }
  }, []);

  const showErrorToast = useCallback(
    (kind: WilloErrorKind) => {
      const key = TOAST_KEY_BY_KIND[kind];
      if (key) setToast({ message: t(key), color: '#C0392B' });
    },
    [t],
  );

  const blockUntil = useCallback(async () => {
    const until = await rateLimitEndsAt();
    setRateLimitedUntil(until);
    if (unblockTimer.current) clearTimeout(unblockTimer.current);
    unblockTimer.current = setTimeout(async () => {
      setRateLimitedUntil(null);
      setRemainingHour(await getRemainingHour());
    }, Math.max(0, until - Date.now()));
  }, []);

  const handleSendError = useCallback(
    async (err: WilloError, messageId: string) => {
      updateMessages((prev) => prev.map((m) => (m.id === messageId ? { ...m, status: 'failed' } : m)));
      setError(err);
      // 503 / 400 après l'appel au modèle : la conversation existe déjà côté
      // serveur avec ce message, on la reprend pour ne pas en ouvrir une autre.
      if (err.conversationId != null) await persistConversationId(err.conversationId);

      switch (err.kind) {
        case 'unauthorized':
          showLoginModal(() => {
            void retryRef.current(messageId);
          });
          return;
        case 'rate_limited':
          setRemainingHour(0);
          await blockUntil();
          break;
        case 'forbidden':
        case 'not_found':
          // Conversation perdue : le prochain envoi (ou Réessayer) en ouvre une neuve
          await persistConversationId(null);
          break;
        default:
          break;
      }
      showErrorToast(err.kind);
    },
    [blockUntil, persistConversationId, showErrorToast, showLoginModal, updateMessages],
  );

  const deliver = useCallback(
    async (messageId: string, text: string, wasVoice = false) => {
      inFlightRef.current = true;
      setIsTyping(true);
      setError(null);
      try {
        setRemainingHour(await recordSend());
        const response = await willoApi.chat(text, conversationIdRef.current);
        await persistConversationId(response.conversation_id);
        if (response.tts_provider) setTtsProvider(response.tts_provider);
        const assistantId = nextLocalId();
        updateMessages((prev) => [
          ...prev.map((m) => (m.id === messageId ? { ...m, status: 'sent' as const } : m)),
          {
            id: assistantId,
            role: 'assistant',
            content: response.reply,
            createdAt: new Date().toISOString(),
            status: 'sent',
            actions: response.actions,
          },
        ]);
        if (wasVoice) setPendingSpeakMessageId(assistantId);
      } catch (e) {
        await handleSendError(toWilloError(e), messageId);
      } finally {
        inFlightRef.current = false;
        setIsTyping(false);
      }
    },
    [handleSendError, persistConversationId, updateMessages],
  );

  const isRateLimited = rateLimitedUntil != null;

  /** Envoie un message ; `false` si rien n'est parti (vide, envoi en cours, limite). */
  const send = useCallback(
    async (text: string, options: { wasVoice?: boolean } = {}): Promise<boolean> => {
      const content = text.trim();
      if (!content || inFlightRef.current || isRateLimited) return false;
      const message: WilloChatMessage = {
        id: nextLocalId(),
        role: 'user',
        content,
        createdAt: new Date().toISOString(),
        status: 'pending',
        actions: [],
        wasVoice: options.wasVoice,
      };
      updateMessages((prev) => [...prev, message]); // optimiste
      await deliver(message.id, content, options.wasVoice);
      return true;
    },
    [deliver, isRateLimited, updateMessages],
  );

  /**
   * Envoie un message vocal (étape 5/5) : upload audio → Whisper → envoi du
   * texte transcrit via `send()` avec `wasVoice:true` pour déclencher la
   * lecture TTS de la réponse. Renvoie `false` si rien n'est parti.
   */
  const sendVoice = useCallback(
    async (uri: string, mimeType: string, filename: string): Promise<boolean> => {
      if (inFlightRef.current || isRateLimited) return false;
      inFlightRef.current = true;
      setIsTyping(true);
      setError(null);
      let text = '';
      try {
        const response = await willoApi.transcribeVoice(uri, mimeType, filename);
        text = response.text.trim();
      } catch (e) {
        const err = toWilloError(e);
        setError(err);
        if (err.kind === 'rate_limited') {
          setRemainingHour(0);
          await blockUntil();
        }
        showErrorToast(err.kind);
        inFlightRef.current = false;
        setIsTyping(false);
        return false;
      }
      inFlightRef.current = false;
      setIsTyping(false);
      if (!text) {
        setToast({ message: t('willo.voice.transcribeError'), color: '#C0392B' });
        return false;
      }
      return send(text, { wasVoice: true });
    },
    [blockUntil, isRateLimited, send, showErrorToast, t],
  );

  /** L'écran a lancé la lecture : on consomme le drapeau pour ne pas relire. */
  const consumePendingSpeak = useCallback(() => setPendingSpeakMessageId(null), []);

  /**
   * Envoie une photo pour analyse morphologique (étape 4/5). Pas de message
   * utilisateur optimiste : la carte d'analyse arrive directement comme
   * message assistant. Renvoie `false` si l'envoi n'a pas pu démarrer.
   */
  const sendPhoto = useCallback(
    async (uri: string): Promise<boolean> => {
      if (inFlightRef.current || isRateLimited) return false;
      inFlightRef.current = true;
      setIsTyping(true);
      setError(null);
      try {
        const response = await willoApi.analyzePhoto(uri, conversationIdRef.current);
        if (response.conversation_id != null) {
          await persistConversationId(response.conversation_id);
        }
        const srvMessage = response.message;
        const assistantMsg: WilloChatMessage = {
          id: srvMessage ? `srv-${srvMessage.id}` : nextLocalId(),
          role: 'assistant',
          content: srvMessage?.content ?? '',
          createdAt: srvMessage?.created_at ?? new Date().toISOString(),
          status: 'sent',
          actions: srvMessage?.actions ?? [
            {
              type: 'photo_analysis_result',
              analysis_id: response.analysis_id,
              photo_url: response.photo_url,
              result: response.result,
            },
          ],
        };
        updateMessages((prev) => [...prev, assistantMsg]);
        return true;
      } catch (e) {
        const err = toWilloError(e);
        setError(err);
        if (err.kind === 'rate_limited') {
          // Le quota photo est journalier côté backend : on bloque l'envoi
          // d'une nouvelle photo, pas les messages texte (quota distinct).
          showErrorToast('rate_limited');
        } else {
          showErrorToast(err.kind);
        }
        return false;
      } finally {
        inFlightRef.current = false;
        setIsTyping(false);
      }
    },
    [isRateLimited, persistConversationId, showErrorToast, updateMessages],
  );

  /** Renvoie un message en échec ; il passe en fin de fil pour garder l'ordre des réponses. */
  const retry = useCallback(
    async (messageId: string) => {
      if (inFlightRef.current || isRateLimited) return;
      const failed = messagesRef.current.find((m) => m.id === messageId && m.status === 'failed');
      if (!failed) return;
      updateMessages((prev) => [
        ...prev.filter((m) => m.id !== messageId),
        { ...failed, status: 'pending' },
      ]);
      await deliver(messageId, failed.content);
    },
    [deliver, isRateLimited, updateMessages],
  );
  retryRef.current = retry;

  const resetConversation = useCallback(async () => {
    await persistConversationId(null);
    updateMessages(() => []);
    setError(null);
  }, [persistConversationId, updateMessages]);

  /** Charge une conversation (par défaut la dernière stockée) ; sans id, repart à neuf. */
  const loadConversation = useCallback(
    async (id?: number) => {
      setIsLoadingHistory(true);
      try {
        let target = id ?? null;
        if (target == null) {
          const stored = Number(await AsyncStorage.getItem(WILLO_LAST_CONVERSATION_KEY));
          target = Number.isInteger(stored) && stored > 0 ? stored : null;
        }
        if (target == null) {
          await resetConversation();
          return;
        }
        try {
          const detail = await willoApi.getConversation(target);
          await persistConversationId(detail.id);
          updateMessages(() =>
            detail.messages.map((m, index) => ({
              id: `srv-${detail.id}-${index}`,
              role: m.role,
              content: m.content,
              createdAt: m.created_at,
              status: 'sent',
              actions: m.actions ?? [],
            })),
          );
          setError(null);
        } catch (e) {
          const err = toWilloError(e);
          if (err.kind === 'not_found' || err.kind === 'forbidden') {
            await resetConversation(); // conversation supprimée : on repart à neuf
          } else if (err.kind === 'unauthorized') {
            const retryId = target;
            showLoginModal(() => {
              void loadConversation(retryId);
            });
          } else {
            // Réseau / indisponible : on garde l'id, le prochain envoi la poursuit
            conversationIdRef.current = target;
            setConversationId(target);
            setError(err);
            showErrorToast(err.kind);
          }
        }
      } finally {
        setIsLoadingHistory(false);
      }
    },
    [persistConversationId, resetConversation, showErrorToast, showLoginModal, updateMessages],
  );

  // Montage : quota local + dernière conversation. Volontairement une seule fois.
  const loadRef = useRef(loadConversation);
  loadRef.current = loadConversation;
  useEffect(() => {
    getRemainingHour()
      .then(setRemainingHour)
      .catch(() => {});
    void loadRef.current();
  }, []);

  useEffect(
    () => () => {
      if (unblockTimer.current) clearTimeout(unblockTimer.current);
    },
    [],
  );

  const hideToast = useCallback(() => setToast(null), []);

  return {
    messages,
    isTyping,
    isLoadingHistory,
    conversationId,
    error,
    remainingHour,
    isRateLimited,
    toast,
    hideToast,
    send,
    sendPhoto,
    sendVoice,
    ttsProvider,
    pendingSpeakMessageId,
    consumePendingSpeak,
    retry,
    loadConversation,
    resetConversation,
  };
}
