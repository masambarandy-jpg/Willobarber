import { useRef, useState } from 'react';
import { useLanguage } from '@/contexts/LanguageContext';
import { coiffeurBookingApi, CoiffeurApiError } from '@/services/api';
import type { ActivationLinkResponse, QuickBookingResponse, QuickBookingSlot } from '@/types/reservation';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type QuickBookingField = 'firstName' | 'phone' | 'email' | 'service';
type Values = { firstName: string; phone: string; email: string; serviceId: number | null };

/** Suite donnée à l'email saisi : lien parti, échec, ou compte déjà actif. */
export type EmailOutcome = 'sent' | 'failed' | 'already_active' | null;

type Options = {
  slot: QuickBookingSlot;
  onCreated: (booking: QuickBookingResponse, email: EmailOutcome) => void;
  onSlotTaken: () => void;
  onError: (message: string) => void;
};

/** Message d'un envoi de lien raté, ou null s'il est parti. L'API répond 200
 *  même quand ni l'email ni le SMS n'a pu partir. */
export function activationLinkFailure(response: ActivationLinkResponse): string | null {
  return response.activation_link_sent ? null : "Le lien d'activation n'a pas pu être envoyé.";
}

async function sendLinkTo(email: string, booking: QuickBookingResponse): Promise<EmailOutcome> {
  if (!email) return null;
  if (booking.user_account_status !== 'walk_in') return 'already_active';
  try {
    const response = await coiffeurBookingApi.sendActivationLink(booking.user_id, email);
    return activationLinkFailure(response) ? 'failed' : 'sent';
  } catch {
    // Le RDV existe : un lien raté ne doit pas passer pour un RDV raté.
    return 'failed';
  }
}

export function useQuickBooking({ slot, onCreated, onSlotTaken, onError }: Options) {
  const { t } = useLanguage();
  const [values, setValues] = useState<Values>({ firstName: '', phone: '', email: '', serviceId: null });
  const [errors, setErrors] = useState<Partial<Record<QuickBookingField, string>>>({});
  // Prénom du client déjà enregistré sous ce numéro : non null = étape de confirmation.
  const [existingFirstName, setExistingFirstName] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  // L'état React n'est pas encore à jour lors d'un double appui.
  const inFlight = useRef(false);

  const setField = <K extends keyof Values>(key: K, value: Values[K]) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => ({ ...prev, [key === 'serviceId' ? 'service' : key]: undefined }));
  };

  const validate = () => {
    const next: Partial<Record<QuickBookingField, string>> = {};
    if (!values.firstName.trim()) next.firstName = 'Prénom requis';
    if (!values.phone.trim()) next.phone = 'Téléphone requis';
    if (values.email.trim() && !EMAIL_RE.test(values.email.trim())) next.email = 'Email invalide';
    if (values.serviceId === null) next.service = 'Choisissez une prestation';
    setErrors(next);
    return Object.keys(next).length === 0;
  };

  const handleError = (error: unknown) => {
    const data = error instanceof CoiffeurApiError ? error.data : null;
    if (data?.code === 'name_mismatch') {
      setExistingFirstName(data.existing_first_name ?? '');
      return;
    }
    setExistingFirstName(null);
    switch (data?.code) {
      case 'slot_taken':
        onSlotTaken();
        break;
      case 'invalid_phone':
        setErrors({ phone: 'Numéro invalide' });
        break;
      case 'staff_phone':
        onError('Ce numéro appartient à un membre du salon');
        break;
      case 'user_banned':
        onError(t('coiffeur.ban.bookingRefused').replace('{reason}', () => data?.ban_reason ?? ''));
        break;
      default:
        onError(data?.error ?? "Réponse du serveur non reçue. Vérifiez le planning avant de réessayer.");
    }
  };

  const submit = async (confirmExisting = false) => {
    if (inFlight.current || !validate() || values.serviceId === null) return;
    inFlight.current = true;
    setSubmitting(true);
    try {
      const booking = await coiffeurBookingApi.quickCreate({
        first_name: values.firstName.trim(),
        phone: values.phone.trim(),
        service_id: values.serviceId,
        date: slot.date,
        time: slot.time,
        barber: slot.barber,
        confirm_existing: confirmExisting,
      });
      onCreated(booking, await sendLinkTo(values.email.trim(), booking));
    } catch (error) {
      handleError(error);
    } finally {
      inFlight.current = false;
      setSubmitting(false);
    }
  };

  return {
    values, errors, setField, submitting, submit,
    existingFirstName,
    backToForm: () => setExistingFirstName(null),
  };
}
