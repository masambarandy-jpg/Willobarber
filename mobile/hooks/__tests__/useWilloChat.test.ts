import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import type { SpiedFunction } from 'jest-mock';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import {
  useWilloChat,
  WILLO_LAST_CONVERSATION_KEY,
  WILLO_SEND_TIMESTAMPS_KEY,
} from '@/hooks/useWilloChat';
import { willoApi, WilloError, type WilloChatResponse } from '@/services/willo';

// Le vrai client HTTP (axios + SecureStore) n'a rien à faire ici : les appels
// Willo sont espionnés un par un.
jest.mock('@/services/api', () => ({
  http: {},
  SessionExpiredError: class SessionExpiredError extends Error {},
}));

const mockShowLoginModal = jest.fn();
jest.mock('@/contexts/AuthModalContext', () => ({
  useAuthModal: () => ({ showLoginModal: mockShowLoginModal }),
}));

const HOUR_MS = 60 * 60 * 1000;

const reply = (overrides: Partial<WilloChatResponse> = {}): WilloChatResponse => ({
  conversation_id: 7,
  reply: 'Bonjour, que puis-je faire pour vous ?',
  actions: [],
  ...overrides,
});

async function mountHook() {
  const hook = await renderHook(() => useWilloChat());
  await waitFor(() => expect(hook.result.current.isLoadingHistory).toBe(false));
  return hook;
}

let chatSpy: SpiedFunction<typeof willoApi.chat>;
let getConversationSpy: SpiedFunction<typeof willoApi.getConversation>;

beforeEach(async () => {
  await AsyncStorage.clear();
  mockShowLoginModal.mockReset();
  chatSpy = jest.spyOn(willoApi, 'chat');
  getConversationSpy = jest.spyOn(willoApi, 'getConversation');
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('send', () => {
  test('test_send_adds_user_message_optimistically', async () => {
    let resolveChat: (value: WilloChatResponse) => void = () => {};
    chatSpy.mockReturnValue(new Promise((resolve) => { resolveChat = resolve; }));
    const { result } = await mountHook();

    let sending: Promise<boolean> = Promise.resolve(false);
    await act(async () => {
      sending = result.current.send('  Une coupe samedi ?  ');
    });

    // Avant la réponse : message affiché, en attente, Willo « écrit »
    await waitFor(() => expect(result.current.isTyping).toBe(true));
    expect(result.current.messages).toHaveLength(1);
    expect(result.current.messages[0]).toMatchObject({
      role: 'user',
      content: 'Une coupe samedi ?',
      status: 'pending',
    });

    await act(async () => {
      resolveChat(reply());
      await sending;
    });
    expect(result.current.isTyping).toBe(false);
    expect(result.current.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(result.current.messages[0].status).toBe('sent');
  });

  test('test_send_saves_conversation_id_from_response', async () => {
    chatSpy.mockResolvedValue(reply({ conversation_id: 7 }));
    const { result } = await mountHook();

    await act(async () => {
      await result.current.send('Bonjour');
    });

    expect(chatSpy).toHaveBeenCalledWith('Bonjour', null);
    expect(result.current.conversationId).toBe(7);
    expect(await AsyncStorage.getItem(WILLO_LAST_CONVERSATION_KEY)).toBe('7');

    // Le message suivant poursuit la même conversation
    chatSpy.mockResolvedValue(reply({ conversation_id: 7, reply: 'Avec plaisir.' }));
    await act(async () => {
      await result.current.send('Merci');
    });
    expect(chatSpy).toHaveBeenLastCalledWith('Merci', 7);
  });

  test('test_send_persists_conversation_id_even_on_503_error', async () => {
    chatSpy.mockRejectedValue(new WilloError('unavailable', { status: 503, code: 'overloaded', conversationId: 42 }));
    const { result } = await mountHook();

    await act(async () => {
      await result.current.send('Bonjour');
    });

    expect(result.current.conversationId).toBe(42);
    expect(await AsyncStorage.getItem(WILLO_LAST_CONVERSATION_KEY)).toBe('42');
    expect(result.current.messages).toHaveLength(1);
    expect(result.current.messages[0].status).toBe('failed');
    expect(result.current.error?.kind).toBe('unavailable');
    expect(result.current.toast?.message).toBe('willo.error.unavailable');
  });
});

describe('remainingHour', () => {
  test('test_remaining_hour_counts_recent_sends', async () => {
    const now = Date.now();
    await AsyncStorage.setItem(
      WILLO_SEND_TIMESTAMPS_KEY,
      JSON.stringify([now - 10 * 60 * 1000, now - 5 * 60 * 1000, now - 1000]),
    );
    chatSpy.mockResolvedValue(reply());
    const { result } = await mountHook();

    await waitFor(() => expect(result.current.remainingHour).toBe(57));

    await act(async () => {
      await result.current.send('Bonjour');
    });
    expect(result.current.remainingHour).toBe(56);
  });

  test('test_remaining_hour_purges_old_timestamps', async () => {
    const now = Date.now();
    const recent = now - 30 * 60 * 1000;
    await AsyncStorage.setItem(
      WILLO_SEND_TIMESTAMPS_KEY,
      JSON.stringify([now - 2 * HOUR_MS, now - HOUR_MS - 1000, recent]),
    );
    const { result } = await mountHook();

    await waitFor(() => expect(result.current.remainingHour).toBe(59));
    expect(JSON.parse((await AsyncStorage.getItem(WILLO_SEND_TIMESTAMPS_KEY)) ?? '[]')).toEqual([recent]);
  });
});

describe('loadConversation', () => {
  test('test_load_conversation_hydrates_messages', async () => {
    await AsyncStorage.setItem(WILLO_LAST_CONVERSATION_KEY, '5');
    getConversationSpy.mockResolvedValue({
      id: 5,
      created_at: '2026-12-20T10:00:00Z',
      updated_at: '2026-12-20T10:01:00Z',
      messages: [
        { role: 'user', content: 'Bonjour', created_at: '2026-12-20T10:00:00Z' },
        { role: 'assistant', content: 'Bonjour, que puis-je faire pour vous ?', created_at: '2026-12-20T10:00:05Z' },
      ],
    });

    const { result } = await mountHook();

    expect(getConversationSpy).toHaveBeenCalledWith(5);
    expect(result.current.conversationId).toBe(5);
    expect(result.current.messages.map((m) => [m.role, m.content, m.status])).toEqual([
      ['user', 'Bonjour', 'sent'],
      ['assistant', 'Bonjour, que puis-je faire pour vous ?', 'sent'],
    ]);
  });

  test('test_load_conversation_resets_on_404', async () => {
    await AsyncStorage.setItem(WILLO_LAST_CONVERSATION_KEY, '9');
    getConversationSpy.mockRejectedValue(new WilloError('not_found', { status: 404 }));

    const { result } = await mountHook();

    expect(getConversationSpy).toHaveBeenCalledWith(9);
    expect(result.current.conversationId).toBeNull();
    expect(result.current.messages).toEqual([]);
    expect(await AsyncStorage.getItem(WILLO_LAST_CONVERSATION_KEY)).toBeNull();
  });
});

describe('retry', () => {
  test('test_retry_resends_failed_message', async () => {
    chatSpy.mockRejectedValueOnce(new WilloError('network'));
    const { result } = await mountHook();

    await act(async () => {
      await result.current.send('Une place demain ?');
    });
    const failed = result.current.messages[0];
    expect(failed.status).toBe('failed');
    expect(result.current.toast?.message).toBe('willo.error.network');

    chatSpy.mockResolvedValueOnce(reply({ conversation_id: 11, reply: 'Oui, à 10h.' }));
    await act(async () => {
      await result.current.retry(failed.id);
    });

    expect(chatSpy).toHaveBeenCalledTimes(2);
    expect(chatSpy).toHaveBeenLastCalledWith('Une place demain ?', null);
    expect(result.current.messages.map((m) => [m.role, m.content, m.status])).toEqual([
      ['user', 'Une place demain ?', 'sent'],
      ['assistant', 'Oui, à 10h.', 'sent'],
    ]);
    expect(result.current.conversationId).toBe(11);
  });
});
