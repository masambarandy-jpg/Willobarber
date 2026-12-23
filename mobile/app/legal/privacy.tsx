/**
 * Page dédiée « Politique de confidentialité » — accessible via deep-link
 * `willobarber://legal/privacy` et depuis les liens du cookie banner web
 * (Platform.OS === 'web'). Store compliance : Apple/Google exigent une URL
 * publique vers la politique ; cette page la remplit côté Expo web export.
 *
 * Partage `useLegalDocument` avec `LegalModal` (quick view in-context).
 */
import React from 'react';
import { ActivityIndicator, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack } from 'expo-router';
import Markdown from 'react-native-markdown-display';

import { useLegalDocument } from '@/hooks/useLegalDocument';

export default function PrivacyScreen() {
  const { doc, loading, error } = useLegalDocument('privacy');

  return (
    <SafeAreaView style={styles.root} edges={['bottom']}>
      <Stack.Screen options={{ title: 'Politique de confidentialité' }} />
      <ScrollView contentContainerStyle={styles.content}>
        {loading && (
          <View style={styles.centered}>
            <ActivityIndicator color="#C9A84C" />
          </View>
        )}
        {error && !loading && (
          <Text style={styles.body}>
            Impossible de charger le document. Vérifiez votre connexion et réessayez.
          </Text>
        )}
        {doc && !loading && <Markdown style={markdownStyles}>{doc.markdown}</Markdown>}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0D0C0A' },
  content: { padding: 24, paddingBottom: 48 },
  centered: { paddingVertical: 48, alignItems: 'center' },
  body: { color: '#FFFFFF', fontSize: 14, lineHeight: 22 },
});

const markdownStyles = {
  body: { color: '#FFFFFF', fontSize: 14, lineHeight: 22 },
  heading1: { color: '#C9A84C', fontSize: 22, fontWeight: '700' as const, marginTop: 8, marginBottom: 14 },
  heading2: { color: '#FFFFFF', fontSize: 18, fontWeight: '700' as const, marginTop: 22, marginBottom: 8 },
  heading3: { color: '#E5D4A8', fontSize: 15, fontWeight: '600' as const, marginTop: 14, marginBottom: 6 },
  strong: { color: '#FFFFFF', fontWeight: '700' as const },
  link: { color: '#C9A84C', textDecorationLine: 'underline' as const },
  bullet_list: { marginBottom: 10 },
  list_item: { color: '#FFFFFF' },
  hr: { backgroundColor: 'rgba(255,255,255,0.08)' },
};
