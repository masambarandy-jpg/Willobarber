import React, { memo } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useLanguage } from '@/contexts/LanguageContext';
import type { WilloRole } from '@/services/willo';
import { AlertCircleIcon } from '@/components/willo/WilloIcons';

type Props = {
  id: string;
  role: WilloRole;
  content: string;
  failed?: boolean;
  /** Stable (useCallback) : la comparaison du memo l'ignore. */
  onRetry?: (id: string) => void;
};

function MessageBubbleBase({ id, role, content, failed = false, onRetry }: Props) {
  const { t } = useLanguage();
  const isUser = role === 'user';

  return (
    <View style={[styles.row, isUser ? styles.rowUser : styles.rowBot]}>
      <View
        style={[styles.bubble, isUser ? styles.bubbleUser : styles.bubbleBot, failed && styles.bubbleFailed]}
        testID={`willo-bubble-${role}`}
      >
        <Text style={[styles.text, isUser ? styles.textUser : styles.textBot]} selectable>
          {content}
        </Text>
      </View>

      {failed && (
        <Pressable
          onPress={() => onRetry?.(id)}
          accessibilityRole="button"
          accessibilityLabel={`${t('willo.message.failed')}. ${t('willo.message.retry')}`}
          hitSlop={8}
          style={styles.failedRow}
          testID="willo-retry"
        >
          <AlertCircleIcon size={14} color="#E5534B" />
          <Text style={styles.failedText}>{t('willo.message.failed')}</Text>
          <Text style={styles.retryText}>{t('willo.message.retry')}</Text>
        </Pressable>
      )}
    </View>
  );
}

export const MessageBubble = memo(
  MessageBubbleBase,
  (prev, next) =>
    prev.id === next.id && prev.role === next.role && prev.content === next.content && prev.failed === next.failed,
);

const styles = StyleSheet.create({
  row: { paddingHorizontal: 16, marginVertical: 4 },
  rowUser: { alignItems: 'flex-end' },
  rowBot: { alignItems: 'flex-start' },
  bubble: {
    maxWidth: '78%',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  bubbleUser: { backgroundColor: '#C9A14D', borderBottomRightRadius: 4 },
  bubbleBot: { backgroundColor: '#242424', borderBottomLeftRadius: 4 },
  bubbleFailed: { opacity: 0.6 },
  text: { fontSize: 15, lineHeight: 21 },
  textUser: { color: '#1A1200' },
  textBot: { color: '#EFEFEF' },
  failedRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  failedText: { color: '#E5534B', fontSize: 12 },
  retryText: { color: '#C9A14D', fontSize: 12, fontWeight: '600', textDecorationLine: 'underline' },
});
