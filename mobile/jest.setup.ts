import { jest } from '@jest/globals';

// AsyncStorage en mémoire pour les tests unitaires (mock officiel du paquet)
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);
