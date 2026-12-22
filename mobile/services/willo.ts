import axios, { type AxiosError } from 'axios';
import { http, SessionExpiredError } from '@/services/api';

// ─── Types (contrat de /api/willo/, cf. backend/core/willo/views.py) ─────────

/** RDV `pending_payment` créé par Willo. */
export interface WilloReservationCreatedAction {
  type: 'reservation_created';
  reservation_id: number;
}

export interface WilloPhotoAnalysisResult {
  face_shape: string;
  hair_type: string;
  density: string;
  recommendations: Array<{
    service_id: number;
    service_name: string;
    justification: string;
  }>;
}

export interface WilloPhotoAnalysisAction {
  type: 'photo_analysis_result';
  analysis_id: number;
  photo_url: string;
  result: WilloPhotoAnalysisResult;
}

export type WilloAction = WilloReservationCreatedAction | WilloPhotoAnalysisAction;

export interface WilloPhotoAnalysisResponse {
  analysis_id: number;
  photo_url: string;
  result: WilloPhotoAnalysisResult;
  conversation_id?: number;
  message?: {
    id: number;
    role: WilloRole;
    content: string;
    actions: WilloAction[];
    created_at: string;
  };
}

export type WilloTtsProvider = 'native' | 'openai';

export interface WilloChatResponse {
  conversation_id: number;
  reply: string;
  actions: WilloAction[];
  /**
   * Moteur TTS préconisé par le serveur (settings.WILLO_TTS_PROVIDER). 'native'
   * en V1 = expo-speech. Permet de basculer sans redéploiement mobile. Absent
   * d'une réponse d'un backend plus ancien → fallback 'native' côté hook.
   */
  tts_provider?: WilloTtsProvider;
}

export interface WilloVoiceTranscribeResponse {
  text: string;
}

export interface WilloConversationSummary {
  id: number;
  updated_at: string;
  /** Premier message du client, tronqué à 80 caractères. */
  first_message: string;
  message_count: number;
}

export type WilloRole = 'user' | 'assistant';

export interface WilloMessage {
  id?: number;
  role: WilloRole;
  content: string;
  created_at: string;
  actions?: WilloAction[];
}

export interface WilloConversationDetail {
  id: number;
  created_at: string;
  updated_at: string;
  messages: WilloMessage[];
}

// ─── Erreurs ─────────────────────────────────────────────────────────────────

export type WilloErrorKind =
  | 'unauthorized' // 401 / session expirée : renvoyer vers la connexion
  | 'forbidden' //    403 : conversation d'un autre client (ou rôle non client)
  | 'not_found' //    404 : conversation supprimée
  | 'rate_limited' // 429 : limite horaire atteinte
  | 'unavailable' //  503 : config ou API Anthropic, réessayable
  | 'bad_request' //  400 : message vide / trop long / requête refusée
  | 'network'; //     pas de réponse (hors ligne, timeout)

/**
 * Erreur normalisée des appels Willo : l'UI choisit son message d'après `kind`
 * (textes vouvoyés côté i18n), jamais d'après le texte brut du backend.
 */
export class WilloError extends Error {
  readonly kind: WilloErrorKind;
  readonly status?: number;
  /** Code métier du backend (`rate_limited`, `message_too_long`, `timeout`…). */
  readonly code?: string;
  /**
   * Conversation créée côté serveur avant l'échec (503 / 400 après l'appel au
   * modèle) : le message du client y est enregistré, il faut la reprendre.
   */
  readonly conversationId?: number;

  constructor(kind: WilloErrorKind, opts: { status?: number; code?: string; conversationId?: number } = {}) {
    super(kind);
    this.name = 'WilloError';
    this.kind = kind;
    this.status = opts.status;
    this.code = opts.code;
    this.conversationId = opts.conversationId;
  }
}

type WilloErrorBody = { error?: unknown; code?: unknown; conversation_id?: unknown };

function kindForStatus(status: number): WilloErrorKind {
  switch (status) {
    case 401: return 'unauthorized';
    case 403: return 'forbidden';
    case 404: return 'not_found';
    case 429: return 'rate_limited';
    case 400: return 'bad_request';
    default:  return 'unavailable'; // 503 et tout 5xx inattendu : réessayable
  }
}

export function toWilloError(error: unknown): WilloError {
  if (error instanceof WilloError) return error;
  // L'intercepteur de services/api.ts a déjà tenté le refresh du token
  if (error instanceof SessionExpiredError) return new WilloError('unauthorized', { status: 401 });
  if (!axios.isAxiosError(error)) return new WilloError('network');

  const { response } = error as AxiosError<WilloErrorBody>;
  if (!response) return new WilloError('network'); // hors ligne, DNS, timeout

  const body = response.data ?? {};
  return new WilloError(kindForStatus(response.status), {
    status: response.status,
    code: typeof body.code === 'string' ? body.code : undefined,
    conversationId: typeof body.conversation_id === 'number' ? body.conversation_id : undefined,
  });
}

// ─── Parsing défensif des actions ────────────────────────────────────────────

// Une action inconnue (backend plus récent que l'app) est ignorée plutôt que
// de casser le rendu du message.
function parsePhotoAnalysisAction(a: unknown): WilloPhotoAnalysisAction | null {
  if (typeof a !== 'object' || a === null) return null;
  const c = a as {
    type?: unknown;
    analysis_id?: unknown;
    photo_url?: unknown;
    result?: unknown;
  };
  if (c.type !== 'photo_analysis_result') return null;
  if (typeof c.analysis_id !== 'number' || typeof c.photo_url !== 'string') return null;
  const r = c.result as Partial<WilloPhotoAnalysisResult> | undefined;
  if (!r || typeof r.face_shape !== 'string' || typeof r.hair_type !== 'string' || typeof r.density !== 'string') {
    return null;
  }
  const recs = Array.isArray(r.recommendations)
    ? r.recommendations.filter(
        (x): x is WilloPhotoAnalysisResult['recommendations'][number] =>
          typeof x === 'object' &&
          x !== null &&
          typeof (x as { service_id?: unknown }).service_id === 'number' &&
          typeof (x as { service_name?: unknown }).service_name === 'string' &&
          typeof (x as { justification?: unknown }).justification === 'string',
      )
    : [];
  if (recs.length === 0) return null;
  return {
    type: 'photo_analysis_result',
    analysis_id: c.analysis_id,
    photo_url: c.photo_url,
    result: {
      face_shape: r.face_shape,
      hair_type: r.hair_type,
      density: r.density,
      recommendations: recs,
    },
  };
}

function parseActions(raw: unknown): WilloAction[] {
  if (!Array.isArray(raw)) return [];
  const out: WilloAction[] = [];
  for (const a of raw) {
    if (typeof a !== 'object' || a === null) continue;
    const candidate = a as { type?: unknown; reservation_id?: unknown };
    if (candidate.type === 'reservation_created' && typeof candidate.reservation_id === 'number') {
      out.push({ type: 'reservation_created', reservation_id: candidate.reservation_id });
      continue;
    }
    const photo = parsePhotoAnalysisAction(a);
    if (photo) out.push(photo);
  }
  return out;
}

// ─── API ─────────────────────────────────────────────────────────────────────

/**
 * Un tour de chat enchaîne plusieurs appels au modèle et aux outils côté
 * serveur (30 s max par appel) : le timeout global de 15 s couperait des
 * réponses légitimes.
 */
export const WILLO_CHAT_TIMEOUT_MS = 60_000;

async function call<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error) {
    throw toWilloError(error);
  }
}

export const willoApi = {
  /** Envoie un message ; sans `conversationId`, le serveur ouvre une conversation. */
  chat: (message: string, conversationId?: number | null) =>
    call(async () => {
      const { data } = await http.post<WilloChatResponse>(
        '/willo/chat/',
        { message, ...(conversationId != null ? { conversation_id: conversationId } : {}) },
        { timeout: WILLO_CHAT_TIMEOUT_MS },
      );
      return { ...data, actions: parseActions(data.actions) };
    }),

  listConversations: () =>
    call(async () => (await http.get<WilloConversationSummary[]>('/willo/conversations/')).data),

  getConversation: (id: number): Promise<WilloConversationDetail> =>
    call(async () => {
      const { data } = await http.get<WilloConversationDetail>(`/willo/conversations/${id}/`);
      return {
        ...data,
        messages: data.messages.map((m) => ({ ...m, actions: parseActions(m.actions) })),
      };
    }),

  /**
   * Analyse morphologique d'une photo (étape 4/5). Prend plusieurs secondes :
   * timeout dédié supérieur au chat.
   */
  analyzePhoto: (uri: string, conversationId?: number | null) =>
    call(async () => {
      const form = new FormData();
      form.append('image', { uri, name: 'photo.jpg', type: 'image/jpeg' } as unknown as Blob);
      if (conversationId != null) form.append('conversation_id', String(conversationId));
      const { data } = await http.post<WilloPhotoAnalysisResponse>('/willo/photo-analysis/', form, {
        timeout: WILLO_CHAT_TIMEOUT_MS,
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      return {
        ...data,
        message: data.message
          ? { ...data.message, actions: parseActions(data.message.actions) }
          : undefined,
      };
    }),

  /**
   * Transcription d'un message vocal (étape 5/5). Whisper côté serveur ; le
   * texte renvoyé est envoyé ensuite via `chat()` comme n'importe quel message.
   */
  transcribeVoice: (uri: string, mimeType: string, filename: string) =>
    call(async () => {
      const form = new FormData();
      form.append('audio', { uri, name: filename, type: mimeType } as unknown as Blob);
      const { data } = await http.post<WilloVoiceTranscribeResponse>('/willo/voice-transcribe/', form, {
        timeout: WILLO_CHAT_TIMEOUT_MS,
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      return data;
    }),
};
