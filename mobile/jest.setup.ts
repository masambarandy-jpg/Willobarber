import { jest } from '@jest/globals';

// AsyncStorage en mémoire pour les tests unitaires (mock officiel du paquet)
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

// expo-audio et expo-speech chargent des modules natifs : jest-expo ne les
// fournit pas, on les coupe pour que l'écran Willo (qui les importe) reste
// testable. Les composants eux-mêmes sont testés via leurs tests dédiés.
jest.mock('expo-audio', () => ({
  RecordingPresets: { HIGH_QUALITY: {} },
  requestRecordingPermissionsAsync: jest.fn(async () => ({ granted: true })),
  setAudioModeAsync: jest.fn(async () => {}),
  useAudioRecorder: () => ({
    prepareToRecordAsync: jest.fn(async () => {}),
    record: jest.fn(),
    stop: jest.fn(async () => {}),
    uri: 'file:///mock.m4a',
  }),
  useAudioRecorderState: () => ({ durationMillis: 0, metering: -60 }),
  useAudioPlayer: () => ({
    play: jest.fn(),
    pause: jest.fn(),
    seekTo: jest.fn(),
    addListener: () => ({ remove: () => {} }),
  }),
}));

jest.mock('expo-speech', () => ({
  speak: jest.fn(),
  stop: jest.fn(),
}));
