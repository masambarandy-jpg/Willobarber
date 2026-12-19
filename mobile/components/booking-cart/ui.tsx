// Briques visuelles communes aux écrans du panier de réservations.
import React from 'react';
import { ActivityIndicator, Alert, Platform, StyleSheet, Text, TouchableOpacity, View, type ViewStyle } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Colors, Fonts } from '@/constants';

export const MAX_CONTENT_W = 640;

// Même pattern que le flow simple : window.alert sur web (Alert y est inopérant).
export function notify(title: string, message: string) {
  if (Platform.OS === 'web') window.alert(message);
  else Alert.alert(title, message);
}

export function ScreenHeader({ title, onBack }: { title: string; onBack?: () => void }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={[ui.header, { paddingTop: insets.top + 12 }]}>
      {onBack ? (
        <TouchableOpacity onPress={onBack} style={ui.backBtn} accessibilityRole="button" testID="booking-cart-back"
                          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <Feather name="arrow-left" size={22} color="#FFFFFF" />
        </TouchableOpacity>
      ) : <View style={ui.backBtn} />}
      <Text style={ui.headerTitle}>{title}</Text>
      <View style={ui.backBtn} />
    </View>
  );
}

export function GoldButton({
  label, onPress, disabled, loading, testID, style,
}: { label: string; onPress: () => void; disabled?: boolean; loading?: boolean; testID?: string; style?: ViewStyle }) {
  return (
    <TouchableOpacity
      style={[ui.gold, (disabled || loading) && ui.disabled, style]}
      onPress={onPress}
      disabled={disabled || loading}
      activeOpacity={0.85}
      accessibilityRole="button"
      testID={testID}
    >
      {loading ? <ActivityIndicator color={Colors.textDark} /> : <Text style={ui.goldText}>{label}</Text>}
    </TouchableOpacity>
  );
}

export function OutlineButton({
  label, onPress, disabled, testID, style,
}: { label: string; onPress: () => void; disabled?: boolean; testID?: string; style?: ViewStyle }) {
  return (
    <TouchableOpacity
      style={[ui.outline, disabled && ui.disabled, style]}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.8}
      accessibilityRole="button"
      testID={testID}
    >
      <Text style={ui.outlineText}>{label}</Text>
    </TouchableOpacity>
  );
}

export function NoticeBanner({
  text, actionLabel, onAction, onDismiss, tone = 'warning',
}: { text: string; actionLabel?: string; onAction?: () => void; onDismiss?: () => void; tone?: 'warning' | 'info' }) {
  return (
    <View style={[ui.notice, tone === 'info' && ui.noticeInfo]} testID="booking-cart-notice">
      <Feather name={tone === 'info' ? 'info' : 'alert-triangle'} size={18}
               color={tone === 'info' ? Colors.gold : Colors.warning} />
      <View style={{ flex: 1, gap: 8 }}>
        <Text style={ui.noticeText}>{text}</Text>
        {actionLabel && onAction && (
          <TouchableOpacity onPress={onAction} accessibilityRole="button">
            <Text style={ui.noticeAction}>{actionLabel} →</Text>
          </TouchableOpacity>
        )}
      </View>
      {onDismiss && (
        <TouchableOpacity onPress={onDismiss} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <Feather name="x" size={16} color="rgba(255,255,255,0.5)" />
        </TouchableOpacity>
      )}
    </View>
  );
}

export const ui = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.06)',
  },
  backBtn: { width: 32, height: 32, justifyContent: 'center' },
  headerTitle: {
    fontFamily: Fonts.semiBold,
    fontSize: 26,
    color: '#FFFFFF',
  },
  gold: {
    backgroundColor: Colors.gold,
    borderRadius: 100,
    paddingVertical: 15,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 50,
    ...Platform.select({
      ios: {
        shadowColor: Colors.gold,
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.35,
        shadowRadius: 14,
      },
      android: { elevation: 5 },
    }),
  },
  goldText: {
    fontFamily: Fonts.semiBold,
    fontSize: 16,
    fontWeight: '600',
    color: Colors.textDark,
  },
  outline: {
    borderWidth: 1,
    borderColor: 'rgba(201,168,76,0.6)',
    borderRadius: 100,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
  },
  outlineText: {
    fontFamily: Fonts.semiBold,
    fontSize: 15,
    fontWeight: '600',
    color: Colors.gold,
  },
  disabled: { opacity: 0.4 },
  notice: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 12,
    backgroundColor: Colors.warningSubtle,
    borderWidth: 1,
    borderColor: 'rgba(255,152,0,0.35)',
    borderRadius: 14,
    padding: 14,
    marginBottom: 16,
  },
  noticeInfo: {
    backgroundColor: Colors.goldSubtle,
    borderColor: 'rgba(201,168,76,0.35)',
  },
  noticeText: { fontSize: 13.5, lineHeight: 19, color: '#FFFFFF' },
  noticeAction: { fontSize: 13.5, fontWeight: '600', color: Colors.gold },
});
