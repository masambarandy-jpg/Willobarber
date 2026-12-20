import { useState } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Platform, StyleSheet, Text, TextInput, TouchableOpacity, View,
} from 'react-native';
import { useLanguage } from '@/contexts/LanguageContext';
import type { Language } from '@/i18n/translations';
import type { ClientBanStatus } from '@/types';
import { CC, SERIF } from './theme';

const LOCALES: Record<Language, string> = { fr: 'fr-BE', nl: 'nl-BE', en: 'en-GB' };

export function BannedBadge() {
  const { t } = useLanguage();
  return (
    <View style={styles.badge} testID="client-banned-badge">
      <Text style={styles.badgeText}>{t('coiffeur.ban.badge')}</Text>
    </View>
  );
}

/** Bas de la fiche client : détail du ban s'il y en a un, et bouton bannir / débannir. */
export function ClientBanSection({ ban, busy, onBan, onUnban }: {
  ban: ClientBanStatus;
  busy: boolean;
  onBan: () => void;
  onUnban: () => void;
}) {
  const { t, language } = useLanguage();

  if (!ban.is_banned) {
    return (
      <TouchableOpacity accessibilityRole="button" style={[styles.btn, styles.banBtn, styles.section]} onPress={onBan} testID="client-ban">
        <Text style={styles.banBtnText}>{t('coiffeur.ban.ban')}</Text>
      </TouchableOpacity>
    );
  }

  const date = ban.banned_at && new Date(ban.banned_at).toLocaleDateString(LOCALES[language], {
    day: 'numeric', month: 'long', year: 'numeric',
  });
  const { banned_by_name: author } = ban;
  return (
    <View style={[styles.info, styles.section]} testID="client-ban-info">
      {!!date && (
        <Text style={styles.infoTitle}>
          {t(author ? 'coiffeur.ban.bannedOnBy' : 'coiffeur.ban.bannedOn')
            .replace('{date}', date)
            .replace('{name}', () => author ?? '')}
        </Text>
      )}
      <Text style={styles.infoReason}>{t('coiffeur.ban.reason').replace('{reason}', () => ban.ban_reason)}</Text>
      <TouchableOpacity accessibilityRole="button" style={[styles.btn, styles.unbanBtn]} onPress={onUnban} disabled={busy} testID="client-unban">
        {busy
          ? <ActivityIndicator color={CC.black} size="small" />
          : <Text style={styles.unbanBtnText}>{t('coiffeur.ban.unban')}</Text>}
      </TouchableOpacity>
    </View>
  );
}

/** Saisie du motif et confirmation. Simple calque, à placer dans un Modal : sur
 *  téléphone c'est celui de la fiche, car iOS gère mal deux Modals empilés. */
export function BanDialog({ clientName, busy, onCancel, onConfirm }: {
  clientName: string;
  busy: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => void;
}) {
  const { t } = useLanguage();
  const [reason, setReason] = useState('');
  const disabled = busy || !reason.trim();

  return (
    <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={styles.card} testID="client-ban-dialog">
        <Text style={styles.title}>{t('coiffeur.ban.title')}</Text>
        <Text style={styles.clientName}>{clientName}</Text>
        <Text style={styles.description}>{t('coiffeur.ban.description')}</Text>
        <TextInput
          value={reason}
          onChangeText={setReason}
          style={styles.input}
          placeholder={t('coiffeur.ban.placeholder')}
          placeholderTextColor={CC.textSecondary}
          accessibilityLabel={t('coiffeur.ban.placeholder')}
          editable={!busy}
          multiline
          maxLength={500}
          testID="client-ban-reason"
        />
        <TouchableOpacity
          accessibilityRole="button"
          style={[styles.btn, styles.confirmBtn, disabled && { opacity: 0.5 }]}
          onPress={() => onConfirm(reason.trim())}
          disabled={disabled}
          testID="client-ban-confirm"
        >
          {busy
            ? <ActivityIndicator color={CC.white} size="small" />
            : <Text style={styles.confirmBtnText}>{t('coiffeur.ban.confirm')}</Text>}
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" style={[styles.btn, styles.unbanBtn]} onPress={onCancel} disabled={busy} testID="client-ban-cancel">
          <Text style={styles.unbanBtnText}>{t('common.cancel')}</Text>
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  badge: { borderRadius: 100, paddingVertical: 4, paddingHorizontal: 10, backgroundColor: CC.errorText },
  badgeText: { fontSize: 10.5, fontWeight: '700', color: CC.white },
  section: { marginTop: 18 },
  info: { backgroundColor: CC.errorBg, borderRadius: 12, padding: 14 },
  infoTitle: { fontSize: 13.5, fontWeight: '700', color: CC.errorText, marginBottom: 4 },
  infoReason: { fontSize: 13.5, color: CC.black, marginBottom: 12 },
  btn: { borderRadius: 100, paddingVertical: 14, paddingHorizontal: 12, alignItems: 'center' },
  banBtn: { borderWidth: 1, borderColor: CC.errorText, backgroundColor: CC.white },
  banBtnText: { fontSize: 14, fontWeight: '700', color: CC.errorText },
  unbanBtn: { borderWidth: 1, borderColor: CC.border, backgroundColor: CC.white },
  unbanBtnText: { fontSize: 14, fontWeight: '600', color: CC.black },
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: { width: '100%', maxWidth: 480, backgroundColor: CC.cream, borderRadius: 20, padding: 22, gap: 10 },
  title: { fontFamily: SERIF, fontWeight: '700', fontSize: 20, color: CC.black },
  clientName: { fontSize: 15, fontWeight: '700', color: CC.black },
  description: { fontSize: 13.5, color: CC.textSecondary },
  input: {
    minHeight: 96,
    backgroundColor: CC.white,
    borderWidth: 1,
    borderColor: CC.inputBorder,
    borderRadius: 10,
    padding: 13,
    // 16 px : en dessous, Safari iOS zoome sur le champ.
    fontSize: 16,
    color: CC.black,
    textAlignVertical: 'top',
  },
  confirmBtn: { backgroundColor: CC.errorText, marginTop: 4 },
  confirmBtnText: { fontSize: 14, fontWeight: '700', color: CC.white },
});
