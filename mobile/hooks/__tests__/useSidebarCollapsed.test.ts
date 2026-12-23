import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import {
  SIDEBAR_COLLAPSED_STORAGE_KEY,
  __resetSidebarCollapsedCacheForTests,
  useSidebarCollapsed,
} from '@/hooks/useSidebarCollapsed';

describe('useSidebarCollapsed', () => {
  beforeEach(async () => {
    await AsyncStorage.clear();
    __resetSidebarCollapsedCacheForTests();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('défaut étendu (collapsed=false) au 1er lancement sans valeur persistée', async () => {
    const { result } = await renderHook(() => useSidebarCollapsed());
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.collapsed).toBe(false);
    expect(await AsyncStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBeNull();
  });

  test('restore true depuis AsyncStorage au mount', async () => {
    await AsyncStorage.setItem(SIDEBAR_COLLAPSED_STORAGE_KEY, '1');
    const { result } = await renderHook(() => useSidebarCollapsed());
    await waitFor(() => expect(result.current.ready).toBe(true));
    expect(result.current.collapsed).toBe(true);
  });

  test('toggle persiste la nouvelle valeur dans AsyncStorage', async () => {
    const { result } = await renderHook(() => useSidebarCollapsed());
    await waitFor(() => expect(result.current.ready).toBe(true));

    await act(async () => {
      result.current.toggle();
    });
    expect(result.current.collapsed).toBe(true);
    await waitFor(async () =>
      expect(await AsyncStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe('1'),
    );

    await act(async () => {
      result.current.toggle();
    });
    expect(result.current.collapsed).toBe(false);
    await waitFor(async () =>
      expect(await AsyncStorage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe('0'),
    );
  });

  test("n'escalade pas une erreur AsyncStorage (ex: quota dépassé) au toggle", async () => {
    const { result } = await renderHook(() => useSidebarCollapsed());
    await waitFor(() => expect(result.current.ready).toBe(true));

    const setItemSpy = jest
      .spyOn(AsyncStorage, 'setItem')
      .mockImplementation(() => Promise.reject(new Error('quota')));

    await act(async () => {
      result.current.toggle();
    });
    expect(result.current.collapsed).toBe(true); // état UI tient même si la persistance échoue
    expect(setItemSpy).toHaveBeenCalledWith(SIDEBAR_COLLAPSED_STORAGE_KEY, '1');
  });
});
