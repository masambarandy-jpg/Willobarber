import { Modal, View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { TrashIcon } from './Icons';
import { CC, SERIF } from './theme';

interface Props {
  visible: boolean;
  variantName: string | null;
  isDeleting: boolean;
  errorText: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Confirmation suppression d'une variante.
 *
 * Pas de "Tapez SUPPRIMER" : `Reservation.variant` est on_delete=SET_NULL
 * côté backend, donc les RDV historiques gardent leur ligne (seul le libellé
 * variante disparaît). Le texte secondaire rassure Willo là-dessus.
 */
export function DeleteVariantConfirmModal({
  visible,
  variantName,
  isDeleting,
  errorText,
  onCancel,
  onConfirm,
}: Props) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onCancel}>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <View style={styles.iconWrap}>
            <TrashIcon size={22} color={CC.errorText} />
          </View>

          <Text style={styles.title}>Supprimer cette variante ?</Text>
          <Text style={styles.text}>
            {variantName ? `« ${variantName} » sera supprimée définitivement. ` : ''}
            Les rendez-vous historiques ne seront pas affectés.
          </Text>

          {!!errorText && (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{errorText}</Text>
            </View>
          )}

          <View style={styles.actionsRow}>
            <TouchableOpacity style={styles.cancelBtn} onPress={onCancel} disabled={isDeleting}>
              <Text style={styles.cancelBtnText}>Annuler</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.deleteBtn, isDeleting && styles.btnDisabled]}
              onPress={onConfirm}
              disabled={isDeleting}
            >
              <Text style={styles.deleteBtnText}>
                {isDeleting ? 'Suppression…' : 'Supprimer'}
              </Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  card: {
    backgroundColor: CC.white,
    borderRadius: 20,
    padding: 24,
    width: '100%',
    maxWidth: 360,
  },
  iconWrap: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: CC.errorBg,
    alignSelf: 'center',
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 16,
  },
  title: {
    fontFamily: SERIF,
    fontWeight: '600',
    fontSize: 20,
    color: CC.black,
    textAlign: 'center',
    marginBottom: 8,
  },
  text: {
    fontSize: 14,
    color: CC.textSecondary,
    textAlign: 'center',
    marginBottom: 20,
    lineHeight: 20,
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
  deleteBtn: {
    flex: 1,
    padding: 14,
    borderRadius: 100,
    backgroundColor: CC.errorText,
    alignItems: 'center',
  },
  deleteBtnText: {
    fontWeight: '700',
    color: CC.white,
    fontSize: 14,
  },
  btnDisabled: {
    opacity: 0.6,
  },
});
