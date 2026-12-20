import { useCallback, useState } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Modal, Platform, ScrollView, StyleSheet,
  Text, TextInput, TouchableOpacity, View, type TextInputProps,
} from 'react-native';
import { NotificationToast, type ToastData } from '@/components/NotificationToast';
import { Fonts } from '@/constants';
import { useQuickBooking, type EmailOutcome } from '@/hooks/useQuickBooking';
import { useServices } from '@/hooks/useServices';
import type { QuickBookingResponse, QuickBookingSlot } from '@/types/reservation';
import { formatPhoneInput } from '@/utils/phone';

const GOLD = '#C9A84C';
const BLACK = '#0A0908';
const IVORY = '#F5F2EA';
const MUTED = 'rgba(245,242,234,0.6)';
const ERROR = '#F08A7E';
const ERROR_DOT = '#C0392B';

type Props = {
  slot: QuickBookingSlot | null;
  onClose: () => void;
  onCreated: (booking: QuickBookingResponse, slot: QuickBookingSlot, email: EmailOutcome) => void;
  onSlotTaken: () => void;
};

function slotLabel({ date, time }: QuickBookingSlot) {
  const [y, m, d] = date.split('-').map(Number);
  const day = new Date(y, m - 1, d).toLocaleDateString('fr-BE', { weekday: 'short', day: 'numeric', month: 'long' });
  return `${day}, ${time}`;
}

function Field({ label, error, ...input }: { label: string; error?: string } & TextInputProps) {
  return (
    <View style={styles.field}>
      <Text style={styles.label}>{label}</Text>
      <TextInput
        style={[styles.input, !!error && styles.inputError]}
        placeholderTextColor="rgba(245,242,234,0.35)"
        accessibilityLabel={label}
        {...input}
      />
      {!!error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

function ServicePicker({ value, onChange, error, disabled }: {
  value: number | null;
  onChange: (id: number) => void;
  error?: string;
  disabled: boolean;
}) {
  const { services, isLoading, error: loadError, refetch } = useServices();
  const [open, setOpen] = useState(false);
  const selected = services.find((s) => s.id === value);

  return (
    <View style={styles.field}>
      <Text style={styles.label}>Prestation *</Text>
      <TouchableOpacity
        style={[styles.input, styles.select, !!error && styles.inputError]}
        onPress={() => (loadError ? refetch() : setOpen((o) => !o))}
        disabled={disabled || isLoading}
        accessibilityRole="button"
        accessibilityLabel="Prestation"
        accessibilityState={{ expanded: open }}
        testID="quick-booking-service"
      >
        <Text style={[styles.selectText, !selected && { color: MUTED }]} numberOfLines={1}>
          {isLoading ? 'Chargement…' : loadError ? 'Échec du chargement, toucher pour réessayer' : selected?.name ?? 'Choisir une prestation'}
        </Text>
        <Text style={styles.chevron}>{open ? '▲' : '▼'}</Text>
      </TouchableOpacity>
      {open && (
        <ScrollView style={styles.options} nestedScrollEnabled keyboardShouldPersistTaps="handled">
          {services.map((s) => (
            <TouchableOpacity
              key={s.id}
              style={[styles.option, s.id === value && styles.optionSelected]}
              onPress={() => { onChange(s.id); setOpen(false); }}
              testID={`quick-booking-service-${s.id}`}
            >
              <Text style={styles.optionName}>{s.name}</Text>
              <Text style={styles.optionMeta}>{s.duration} min · {parseFloat(s.price)} €</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}
      {!!error && <Text style={styles.error}>{error}</Text>}
    </View>
  );
}

function Actions({ cancelLabel = 'Annuler', confirmLabel, submitting, onCancel, onConfirm, testID }: {
  cancelLabel?: string;
  confirmLabel: string;
  submitting: boolean;
  onCancel: () => void;
  onConfirm: () => void;
  testID: string;
}) {
  return (
    <View style={styles.actions}>
      <TouchableOpacity style={[styles.btn, styles.btnGhost]} onPress={onCancel} disabled={submitting}>
        <Text style={styles.btnGhostText}>{cancelLabel}</Text>
      </TouchableOpacity>
      <TouchableOpacity
        style={[styles.btn, styles.btnGold, submitting && { opacity: 0.6 }]}
        onPress={onConfirm}
        disabled={submitting}
        testID={testID}
      >
        {submitting ? <ActivityIndicator color={BLACK} size="small" /> : <Text style={styles.btnGoldText}>{confirmLabel}</Text>}
      </TouchableOpacity>
    </View>
  );
}

function QuickBookingContent({ slot, onClose, onCreated, onSlotTaken }: Props & { slot: QuickBookingSlot }) {
  // Toast rendu dans le modal : celui de l'écran serait caché derrière.
  const [toast, setToast] = useState<ToastData | null>(null);
  const hideToast = useCallback(() => setToast(null), []);
  const { values, errors, setField, submitting, submit, existingFirstName, backToForm } = useQuickBooking({
    slot,
    onCreated: (booking, email) => onCreated(booking, slot, email),
    onSlotTaken,
    onError: (message) => setToast({ message, color: ERROR_DOT, testID: 'quick-booking-toast' }),
  });

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { if (!submitting) onClose(); }}>
      <KeyboardAvoidingView style={styles.overlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.card} testID="quick-booking-modal">
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
            {existingFirstName === null ? (
              <>
                <Text style={styles.title}>Nouveau RDV</Text>
                <Text style={styles.subtitle}>{slotLabel(slot)} · {slot.barber}</Text>
                <Field
                  label="Prénom *"
                  value={values.firstName}
                  onChangeText={(v) => setField('firstName', v)}
                  error={errors.firstName}
                  editable={!submitting}
                  autoCapitalize="words"
                  maxLength={150}
                  testID="quick-booking-first-name"
                />
                <Field
                  label="Téléphone *"
                  value={values.phone}
                  onChangeText={(v) => setField('phone', formatPhoneInput(v))}
                  error={errors.phone}
                  editable={!submitting}
                  keyboardType="phone-pad"
                  placeholder="0470 11 22 33"
                  testID="quick-booking-phone"
                />
                <Field
                  label="Email (optionnel)"
                  value={values.email}
                  onChangeText={(v) => setField('email', v)}
                  error={errors.email}
                  editable={!submitting}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                  placeholder="Pour envoyer le lien d'activation"
                  testID="quick-booking-email"
                />
                <ServicePicker
                  value={values.serviceId}
                  onChange={(id) => setField('serviceId', id)}
                  error={errors.service}
                  disabled={submitting}
                />
                <Actions
                  confirmLabel="Confirmer"
                  submitting={submitting}
                  onCancel={onClose}
                  onConfirm={() => submit()}
                  testID="quick-booking-submit"
                />
              </>
            ) : (
              <>
                <Text style={styles.title}>Client existant trouvé</Text>
                <Text style={styles.confirmText}>Ce numéro appartient déjà à :</Text>
                <Text style={styles.existingName}>{existingFirstName || 'Client sans prénom'}</Text>
                <Text style={styles.confirmText}>Vous avez saisi « {values.firstName.trim()} »</Text>
                <Actions
                  confirmLabel="C'est bien lui"
                  submitting={submitting}
                  onCancel={backToForm}
                  onConfirm={() => submit(true)}
                  testID="quick-booking-confirm-existing"
                />
              </>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
      <NotificationToast toast={toast} onHide={hideToast} />
    </Modal>
  );
}

/** « Nouveau RDV rapide ». La confirmation « client existant » est une étape du
 *  même Modal : iOS gère mal deux Modals empilés. */
export function QuickBookingModal({ slot, ...props }: Props) {
  if (!slot) return null;
  // key : formulaire vierge pour chaque créneau.
  return <QuickBookingContent key={`${slot.barber}|${slot.date}|${slot.time}`} slot={slot} {...props} />;
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', alignItems: 'center', justifyContent: 'center', padding: 20 },
  card: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '92%',
    backgroundColor: BLACK,
    borderRadius: 20,
    borderWidth: 1,
    borderColor: 'rgba(201,168,76,0.4)',
    overflow: 'hidden',
  },
  content: { padding: 22 },
  title: { fontFamily: Fonts.semiBold, fontSize: 28, color: IVORY },
  subtitle: { fontSize: 14, color: GOLD, fontWeight: '600', marginTop: 2, marginBottom: 16 },
  field: { marginBottom: 14 },
  label: { fontSize: 12.5, fontWeight: '600', color: MUTED, marginBottom: 6 },
  input: {
    minHeight: 46,
    borderWidth: 1,
    borderColor: 'rgba(245,242,234,0.2)',
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 11,
    // 16 px : en dessous, Safari iOS zoome sur le champ.
    fontSize: 16,
    color: IVORY,
    backgroundColor: 'rgba(245,242,234,0.05)',
  },
  inputError: { borderColor: ERROR },
  error: { color: ERROR, fontSize: 12.5, marginTop: 5 },
  select: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10 },
  selectText: { flex: 1, fontSize: 16, color: IVORY },
  chevron: { color: GOLD, fontSize: 11 },
  options: {
    maxHeight: 190,
    marginTop: 6,
    borderWidth: 1,
    borderColor: 'rgba(201,168,76,0.35)',
    borderRadius: 10,
  },
  option: { paddingVertical: 11, paddingHorizontal: 14 },
  optionSelected: { backgroundColor: 'rgba(201,168,76,0.18)' },
  optionName: { color: IVORY, fontSize: 14.5, fontWeight: '600' },
  optionMeta: { color: MUTED, fontSize: 12, marginTop: 2 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 16 },
  btn: { flex: 1, minHeight: 46, borderRadius: 100, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10 },
  btnGhost: { borderWidth: 1, borderColor: 'rgba(245,242,234,0.3)' },
  btnGhostText: { color: IVORY, fontWeight: '600', fontSize: 14.5 },
  btnGold: { backgroundColor: GOLD },
  btnGoldText: { color: BLACK, fontWeight: '700', fontSize: 14.5 },
  confirmText: { color: MUTED, fontSize: 14.5, textAlign: 'center', marginTop: 14 },
  existingName: { fontFamily: Fonts.bold, color: GOLD, fontSize: 32, textAlign: 'center', marginTop: 12 },
});
