import React, { useEffect, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { authApi } from '@/services/api';
import { useLanguage } from '@/contexts/LanguageContext';
import { Fonts } from '@/constants';

// Le backend limite à 5 envois par heure sans le signaler (anti-énumération).
const RESEND_COOLDOWN_MS = 60_000;

/** Contenu de la modale de connexion, après l'inscription ou quand la
 * connexion est refusée (code email_not_verified). */
export function VerifyEmailPanel({ email, loginRefused, onBackToLogin }: {
  email: string;
  loginRefused: boolean;
  onBackToLogin: () => void;
}) {
  const { t } = useLanguage();
  const [status, setStatus] = useState<'idle' | 'sending' | 'sent' | 'error'>('idle');

  useEffect(() => {
    if (status !== 'sent') return;
    const timer = setTimeout(() => setStatus('idle'), RESEND_COOLDOWN_MS);
    return () => clearTimeout(timer);
  }, [status]);

  const handleResend = async () => {
    setStatus('sending');
    try {
      await authApi.resendVerification(email);
      setStatus('sent');
    } catch {
      setStatus('error');
    }
  };

  const disabled = status === 'sending' || status === 'sent';

  return (
    <View testID="verify-email-panel">
      <Text style={styles.kicker}>{t('authModal.kicker')}</Text>
      <Text style={styles.title}>{t('verifyEmail.title')}</Text>
      <Text style={styles.text}>{t(loginRefused ? 'verifyEmail.loginRefused' : 'verifyEmail.linkSent')}</Text>
      <Text style={styles.email}>{email}</Text>
      <Text style={styles.text}>{t('verifyEmail.instructions')}</Text>

      {status === 'sent' && <Text style={styles.sent} accessibilityLiveRegion="polite">{t('verifyEmail.resent')}</Text>}
      {status === 'error' && <Text style={styles.error} accessibilityLiveRegion="polite">{t('verifyEmail.resendError')}</Text>}

      <TouchableOpacity style={styles.btnPrimary} onPress={onBackToLogin} activeOpacity={0.85} accessibilityRole="button">
        <Text style={styles.btnPrimaryText}>{t('verifyEmail.backToLogin')}</Text>
      </TouchableOpacity>

      <TouchableOpacity
        testID="verify-email-resend"
        style={[styles.btnSecondary, disabled && { opacity: 0.5 }]}
        onPress={handleResend}
        disabled={disabled}
        activeOpacity={0.7}
        accessibilityRole="button"
      >
        {status === 'sending'
          ? <ActivityIndicator color="#C9A84C" size="small" />
          : <Text style={styles.btnSecondaryText}>{t('verifyEmail.resend')}</Text>}
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  kicker: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 3,
    color: '#C9A84C',
    textTransform: 'uppercase',
    marginBottom: 8,
  },
  title: { fontFamily: Fonts.bold, fontSize: 26, fontWeight: '700', color: '#FFFFFF', marginBottom: 12 },
  text: { fontSize: 14, lineHeight: 20, color: 'rgba(255,255,255,0.7)' },
  email: { fontSize: 15, fontWeight: '700', color: '#FFFFFF', marginVertical: 10 },
  sent: { fontSize: 13, lineHeight: 18, color: '#7FC98F', marginTop: 14 },
  error: { fontSize: 13, lineHeight: 18, color: '#FF6B6B', marginTop: 14 },
  btnPrimary: {
    backgroundColor: '#C9A84C',
    borderRadius: 100,
    paddingVertical: 16,
    alignItems: 'center',
    marginTop: 22,
  },
  btnPrimaryText: { fontFamily: Fonts.semiBold, color: '#1A1208', fontWeight: '700', fontSize: 16 },
  btnSecondary: {
    borderWidth: 1.5,
    borderColor: '#C9A84C',
    borderRadius: 100,
    paddingVertical: 14,
    alignItems: 'center',
    marginTop: 12,
  },
  btnSecondaryText: { color: '#C9A84C', fontWeight: '700', fontSize: 15 },
});
