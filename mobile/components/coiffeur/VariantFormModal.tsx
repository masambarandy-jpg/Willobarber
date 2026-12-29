import { useEffect, useState } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Image,
  ActivityIndicator,
  StyleSheet,
  KeyboardAvoidingView,
  Platform,
  Switch,
} from 'react-native';
import { AvatarPicker, type AvatarPickerAsset } from '@/components/AvatarPicker';
import { VariantUserIcon } from '@/components/booking/VariantIcons';
import { CC, SERIF } from './theme';
import { useIsTablet } from './useIsTablet';

export interface VariantFormValues {
  name: string;
  description: string;
  display_order: string;
  is_active: boolean;
}

interface Props {
  visible: boolean;
  mode: 'create' | 'edit';
  initialValues: VariantFormValues;
  initialImageUrl: string | null;
  isSaving: boolean;
  errorText: string | null;
  onCancel: () => void;
  onSubmit: (values: VariantFormValues, image: AvatarPickerAsset | null) => void;
}

const EMPTY: VariantFormValues = {
  name: '',
  description: '',
  display_order: '0',
  is_active: true,
};

export function makeEmptyVariantForm(displayOrder: number = 0): VariantFormValues {
  return { ...EMPTY, display_order: String(displayOrder) };
}

/**
 * Modal plein écran create / edit d'une variante.
 *
 * - Upload photo mutualisé via `AvatarPicker` (crop carré natif,
 *   JPEG 0.7 quality, déjà rodé sur le register client).
 * - `display_order` saisi en texte puis parsé côté parent (coercition en int).
 * - Pendant `isSaving`, overlay spinner + bouton Enregistrer désactivé pour
 *   éviter un double-submit pendant l'upload Cloudinary (plusieurs secondes).
 */
export function VariantFormModal({
  visible,
  mode,
  initialValues,
  initialImageUrl,
  isSaving,
  errorText,
  onCancel,
  onSubmit,
}: Props) {
  const isTablet = useIsTablet();
  const [form, setForm] = useState<VariantFormValues>(initialValues);
  const [image, setImage] = useState<AvatarPickerAsset | null>(null);

  // Reset du formulaire à chaque ouverture (le parent passe les valeurs
  // initiales à chaque pression sur "Modifier" ou "Ajouter").
  useEffect(() => {
    if (visible) {
      setForm(initialValues);
      setImage(null);
    }
  }, [visible, initialValues]);

  const updateField = <K extends keyof VariantFormValues>(key: K, value: VariantFormValues[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = () => {
    if (isSaving) return;
    onSubmit(form, image);
  };

  const close = () => {
    if (isSaving) return;
    onCancel();
  };

  const firstInitial = (form.name || '').trim().charAt(0).toUpperCase();

  return (
    <Modal
      visible={visible}
      transparent
      animationType={isTablet ? 'fade' : 'slide'}
      onRequestClose={close}
    >
      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <View style={[styles.overlay, isTablet && styles.overlayTablet]}>
          <View style={[styles.card, isTablet && styles.cardTablet]}>
            <ScrollView
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              <Text style={styles.title}>
                {mode === 'create' ? 'Nouvelle variante' : 'Modifier la variante'}
              </Text>

              <View style={styles.imagePickerWrap}>
                {initialImageUrl && !image ? (
                  <View style={styles.remotePreviewWrap}>
                    <Image
                      source={{ uri: initialImageUrl }}
                      style={styles.remotePreview}
                    />
                    <Text style={styles.remotePreviewHint}>Photo actuelle</Text>
                  </View>
                ) : null}
                <AvatarPicker
                  remoteUri={null}
                  size={96}
                  onAssetSelected={setImage}
                  fallbackInitial={firstInitial || 'V'}
                  helperText={
                    image
                      ? 'Nouvelle photo sélectionnée'
                      : initialImageUrl
                      ? 'Choisir une nouvelle photo'
                      : 'Ajouter une photo (facultatif)'
                  }
                  disabled={isSaving}
                />
                {!initialImageUrl && !image && (
                  <View style={styles.placeholderIconWrap}>
                    <VariantUserIcon size={32} color="rgba(201,168,76,0.75)" />
                  </View>
                )}
              </View>

              <Text style={styles.fieldLabel}>NOM</Text>
              <TextInput
                value={form.name}
                onChangeText={(v) => updateField('name', v)}
                style={styles.input}
                placeholder="Taper bas"
                placeholderTextColor={CC.textSecondary}
                maxLength={80}
                editable={!isSaving}
              />

              <Text style={styles.fieldLabel}>DESCRIPTION</Text>
              <TextInput
                value={form.description}
                onChangeText={(v) => updateField('description', v)}
                style={[styles.input, styles.inputMultiline]}
                placeholder="Fondu discret"
                placeholderTextColor={CC.textSecondary}
                multiline
                maxLength={200}
                editable={!isSaving}
              />

              <Text style={styles.fieldLabel}>ORDRE D&apos;AFFICHAGE</Text>
              <TextInput
                value={form.display_order}
                onChangeText={(v) => updateField('display_order', v.replace(/[^\d]/g, ''))}
                style={styles.input}
                placeholder="0"
                placeholderTextColor={CC.textSecondary}
                keyboardType="numeric"
                editable={!isSaving}
              />

              <View style={styles.switchRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.fieldLabel}>VARIANTE ACTIVE</Text>
                  <Text style={styles.switchHint}>
                    Si décoché, elle disparaît côté client.
                  </Text>
                </View>
                <Switch
                  value={form.is_active}
                  onValueChange={(v) => updateField('is_active', v)}
                  trackColor={{ false: CC.trackBg, true: CC.gold }}
                  thumbColor={CC.white}
                  disabled={isSaving}
                />
              </View>

              {!!errorText && (
                <View style={styles.errorBox}>
                  <Text style={styles.errorText}>{errorText}</Text>
                </View>
              )}

              <View style={styles.actionsRow}>
                <TouchableOpacity
                  style={styles.cancelBtn}
                  onPress={close}
                  disabled={isSaving}
                >
                  <Text style={styles.cancelBtnText}>Annuler</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.saveBtn, isSaving && styles.btnDisabled]}
                  onPress={handleSubmit}
                  disabled={isSaving}
                >
                  <Text style={styles.saveBtnText}>
                    {isSaving ? 'Enregistrement…' : 'Enregistrer'}
                  </Text>
                </TouchableOpacity>
              </View>
            </ScrollView>

            {isSaving && (
              <View style={styles.uploadOverlay} pointerEvents="auto">
                <ActivityIndicator color={CC.gold} size="large" />
                <Text style={styles.uploadOverlayText}>Envoi de la photo…</Text>
              </View>
            )}
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  overlayTablet: {
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  card: {
    backgroundColor: CC.cream,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    maxHeight: '92%',
  },
  cardTablet: {
    width: '100%',
    maxWidth: 480,
    borderRadius: 24,
  },
  title: {
    fontFamily: SERIF,
    fontWeight: '600',
    fontSize: 22,
    color: CC.black,
    textAlign: 'center',
    marginBottom: 18,
  },
  imagePickerWrap: {
    alignItems: 'center',
    marginBottom: 20,
  },
  remotePreviewWrap: {
    alignItems: 'center',
    marginBottom: 12,
  },
  remotePreview: {
    width: 96,
    height: 96,
    borderRadius: 16,
    backgroundColor: CC.trackBg,
  },
  remotePreviewHint: {
    marginTop: 6,
    fontSize: 11,
    color: CC.textSecondary,
    fontStyle: 'italic',
  },
  placeholderIconWrap: {
    marginTop: 6,
    opacity: 0.6,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: CC.textSecondary,
    letterSpacing: 0.5,
    marginBottom: 7,
  },
  input: {
    backgroundColor: CC.white,
    borderWidth: 1,
    borderColor: CC.inputBorder,
    borderRadius: 10,
    padding: 13,
    fontSize: 14,
    color: CC.black,
    marginBottom: 14,
  },
  inputMultiline: {
    minHeight: 72,
    textAlignVertical: 'top',
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 18,
  },
  switchHint: {
    fontSize: 12,
    color: CC.textSecondary,
    marginTop: 2,
  },
  errorBox: {
    backgroundColor: CC.errorBg,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: CC.errorText,
    padding: 12,
    marginBottom: 12,
  },
  errorText: {
    fontSize: 13,
    color: CC.errorText,
    lineHeight: 18,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 4,
  },
  cancelBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: CC.border,
    borderRadius: 100,
    paddingVertical: 14,
    alignItems: 'center',
    backgroundColor: CC.white,
  },
  cancelBtnText: {
    fontSize: 14,
    fontWeight: '600',
    color: CC.black,
  },
  saveBtn: {
    flex: 1,
    backgroundColor: CC.gold,
    borderRadius: 100,
    paddingVertical: 14,
    alignItems: 'center',
  },
  saveBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: CC.black,
  },
  btnDisabled: {
    opacity: 0.6,
  },
  uploadOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(250,247,241,0.9)',
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 12,
  },
  uploadOverlayText: {
    fontSize: 14,
    fontWeight: '600',
    color: CC.black,
  },
});
