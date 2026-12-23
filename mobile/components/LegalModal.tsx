import React from 'react';
import {
  ActivityIndicator,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Markdown from 'react-native-markdown-display';
import { Fonts } from '@/constants';
import { useLegalDocument } from '@/hooks/useLegalDocument';
import type { LegalDocumentKind } from '@/types';

export type LegalModalType = 'terms' | 'privacy' | null;

const kindOf = (type: LegalModalType): LegalDocumentKind | null =>
  type === 'terms' ? 'cgu' : type === 'privacy' ? 'privacy' : null;

export function LegalModal({
  type,
  onClose,
  isTablet,
  termsTitle = "Conditions d'utilisation",
  privacyTitle = 'Politique de confidentialité',
  closeLabel = 'Fermer',
}: {
  type: LegalModalType;
  onClose: () => void;
  isTablet?: boolean;
  termsTitle?: string;
  privacyTitle?: string;
  closeLabel?: string;
}) {
  const { doc, loading, error } = useLegalDocument(kindOf(type));

  return (
    <Modal visible={type !== null} transparent animationType="slide" onRequestClose={onClose}>
      <View style={[styles.legalOverlay, isTablet && styles.overlayTablet]}>
        <View style={[styles.legalModalBox, isTablet && styles.legalModalBoxTablet]}>
          <View style={styles.modalHeader}>
            <Text style={styles.legalTitle}>
              {type === 'terms' ? termsTitle : privacyTitle}
            </Text>
            <Pressable onPress={onClose}><Text style={styles.legalClose}>✕</Text></Pressable>
          </View>
          <ScrollView style={{ flex: 1 }} showsVerticalScrollIndicator={false}>
            {loading && (
              <View style={styles.centered}>
                <ActivityIndicator color="#C9A84C" />
              </View>
            )}
            {error && !loading && (
              <Text style={styles.legalBodyText}>
                Impossible de charger le document. Vérifiez votre connexion et réessayez.
              </Text>
            )}
            {doc && !loading && (
              <Markdown style={markdownStyles}>{doc.markdown}</Markdown>
            )}
          </ScrollView>
          <TouchableOpacity style={styles.legalCloseBtn} onPress={onClose} activeOpacity={0.85}>
            <Text style={styles.legalCloseBtnText}>{closeLabel}</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlayTablet: { justifyContent: 'center', alignItems: 'center' },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 },
  centered: { paddingVertical: 24, alignItems: 'center' },
  legalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' },
  legalModalBox: {
    backgroundColor: '#0D0C0A',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    // Hauteur fixe plutôt que maxHeight : le ScrollView enfant (flex: 1) a
    // besoin d'une base de calcul non ambiguë. maxHeight seul laisserait
    // Yoga résoudre la dépendance circulaire en hauteur 0 sur iOS (le
    // texte deviendrait invisible).
    height: '70%',
    borderTopWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    paddingBottom: Platform.OS === 'ios' ? 40 : 24,
  },
  legalModalBoxTablet: {
    borderRadius: 24,
    width: '90%',
    maxWidth: 620,
    height: '80%',
    paddingBottom: 24,
  },
  legalTitle: { fontFamily: Fonts.semiBold, fontSize: 22, fontWeight: '600', color: '#FFFFFF', flex: 1, paddingRight: 12 },
  legalClose: { fontSize: 18, color: 'rgba(255,255,255,0.45)', padding: 4 },
  legalBodyText: { fontSize: 14, lineHeight: 22, color: '#FFFFFF', paddingBottom: 8, paddingRight: 16 },
  legalCloseBtn: {
    backgroundColor: '#C9A84C',
    borderRadius: 100,
    paddingVertical: 15,
    alignItems: 'center',
    marginTop: 16,
  },
  legalCloseBtnText: { color: '#1A1208', fontWeight: '700', fontSize: 15 },
});

const markdownStyles = {
  body: { color: '#FFFFFF', fontSize: 14, lineHeight: 22 },
  heading1: { color: '#C9A84C', fontSize: 20, fontWeight: '700' as const, marginTop: 8, marginBottom: 12 },
  heading2: { color: '#FFFFFF', fontSize: 17, fontWeight: '700' as const, marginTop: 20, marginBottom: 8 },
  heading3: { color: '#E5D4A8', fontSize: 15, fontWeight: '600' as const, marginTop: 14, marginBottom: 6 },
  strong: { color: '#FFFFFF', fontWeight: '700' as const },
  link: { color: '#C9A84C', textDecorationLine: 'underline' as const },
  list_item: { color: '#FFFFFF' },
  bullet_list: { marginBottom: 8 },
  hr: { backgroundColor: 'rgba(255,255,255,0.08)' },
};
