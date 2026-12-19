import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { Colors, Fonts } from '@/constants';
import { useLanguage } from '@/contexts/LanguageContext';
import { itemsLabel } from './format';

interface Props {
  visible: boolean;
  submitting: boolean;
  error: string | null;
  // Renseigné une fois l'article ajouté : la modale passe en état « succès ».
  addedCount: number | null;
  onSubmit: (beneficiaryName: string) => void;
  onCancel: () => void;
  onViewCart: () => void;
  onContinue: () => void;
}

// « Pour qui est cette coupe ? » puis confirmation « Ajouté au panier (X articles) ».
export function BeneficiaryModal({
  visible, submitting, error, addedCount, onSubmit, onCancel, onViewCart, onContinue,
}: Props) {
  const { t } = useLanguage();
  const [name, setName] = useState('');

  useEffect(() => {
    if (visible && addedCount === null) setName('');
  }, [visible, addedCount]);

  const added = addedCount !== null;

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={added ? onContinue : onCancel}>
      <KeyboardAvoidingView
        style={styles.backdrop}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <Pressable style={StyleSheet.absoluteFill} onPress={submitting ? undefined : added ? onContinue : onCancel} />
        <View style={styles.sheet} testID="beneficiary-modal">
          {added ? (
            <>
              <View style={styles.successIcon}>
                <Feather name="check" size={22} color={Colors.textDark} />
              </View>
              <Text style={styles.title}>
                {t('bookingCart.addedMsg').replace('{items}', itemsLabel(addedCount, t))}
              </Text>
              <TouchableOpacity style={styles.primary} onPress={onViewCart} testID="btn-view-booking-cart">
                <Text style={styles.primaryText}>{t('bookingCart.viewCart')}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.secondary} onPress={onContinue}>
                <Text style={styles.secondaryText}>{t('bookingCart.continue')}</Text>
              </TouchableOpacity>
            </>
          ) : (
            <>
              <Text style={styles.title}>{t('bookingCart.beneficiaryTitle')}</Text>
              <TextInput
                style={styles.input}
                value={name}
                onChangeText={setName}
                placeholder={t('bookingCart.beneficiaryPlaceholder')}
                placeholderTextColor="rgba(255,255,255,0.3)"
                maxLength={100}
                autoCapitalize="words"
                autoCorrect={false}
                autoFocus
                editable={!submitting}
                returnKeyType="done"
                onSubmitEditing={() => !submitting && onSubmit(name)}
                testID="beneficiary-input"
              />
              <Text style={styles.hint}>{t('bookingCart.beneficiaryHint')}</Text>
              {error ? <Text style={styles.error}>{error}</Text> : null}
              <View style={styles.actions}>
                <TouchableOpacity style={[styles.secondary, styles.flex1, styles.noTop]} onPress={onCancel} disabled={submitting}>
                  <Text style={styles.secondaryText}>{t('bookingCart.cancel')}</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.primary, styles.flex1, submitting && styles.disabled]}
                  onPress={() => onSubmit(name)}
                  disabled={submitting}
                  testID="beneficiary-confirm"
                >
                  {submitting
                    ? <ActivityIndicator color={Colors.textDark} />
                    : <Text style={styles.primaryText}>{t('bookingCart.beneficiaryConfirm')}</Text>}
                </TouchableOpacity>
              </View>
            </>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.7)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  sheet: {
    width: '100%',
    maxWidth: 420,
    backgroundColor: Colors.cardDark,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(201,168,76,0.25)',
    padding: 22,
  },
  successIcon: {
    alignSelf: 'center',
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: Colors.gold,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 14,
  },
  title: {
    fontFamily: Fonts.semiBold,
    fontSize: 24,
    color: '#FFFFFF',
    textAlign: 'center',
    marginBottom: 16,
  },
  input: {
    backgroundColor: 'rgba(255,255,255,0.05)',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 13,
    fontSize: 15,
    color: '#FFFFFF',
  },
  hint: {
    fontSize: 12,
    color: Colors.textGray,
    marginTop: 8,
  },
  error: {
    fontSize: 13,
    color: '#E57373',
    marginTop: 10,
  },
  actions: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 20,
  },
  flex1: { flex: 1 },
  noTop: { marginTop: 0 },
  primary: {
    backgroundColor: Colors.gold,
    borderRadius: 100,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 46,
  },
  primaryText: {
    fontFamily: Fonts.semiBold,
    fontSize: 15,
    fontWeight: '600',
    color: Colors.textDark,
  },
  secondary: {
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.2)',
    borderRadius: 100,
    paddingVertical: 13,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 10,
    minHeight: 46,
  },
  secondaryText: {
    fontSize: 14,
    fontWeight: '500',
    color: '#FFFFFF',
  },
  disabled: { opacity: 0.5 },
});
