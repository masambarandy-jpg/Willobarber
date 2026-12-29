import { useEffect, useState } from 'react';
import { coiffeurBookingApi } from '@/services/api';
import type { BarberName, TimeSlot } from '@/types';

type DaySlots = {
  byBarber: Partial<Record<BarberName, TimeSlot[]>>;
  isClosed: boolean;
  error: boolean;
};

const EMPTY: DaySlots = { byBarber: {}, isClosed: false, error: false };

/** Grille du jour pour chaque barbier (horaires, congés, RDV et paniers déjà
 *  pris en compte par l'API). isoDate null = rien à charger.
 *  barberNames : liste dynamique issue de /api/barbers/ (chantier
 *  fix/mobile-planning-dynamic-barbers) — plus de hardcode Willo/Malik/Idris. */
export function useDaySlots(
  isoDate: string | null,
  version: number,
  barberNames: string[],
): DaySlots {
  const [state, setState] = useState<{ date: string | null; slots: DaySlots }>({ date: null, slots: EMPTY });
  // Stabilise les deps pour que l'effet ne re-run pas à chaque render :
  // barberNames est recréé à chaque parent render même si son contenu est égal.
  const key = barberNames.join('|');

  useEffect(() => {
    if (!isoDate) return;
    if (barberNames.length === 0) {
      setState({ date: isoDate, slots: EMPTY });
      return;
    }
    let cancelled = false;
    Promise.all(barberNames.map((barber) => coiffeurBookingApi.daySlots(barber as BarberName, isoDate)))
      .then((responses) => {
        if (cancelled) return;
        const byBarber: DaySlots['byBarber'] = {};
        responses.forEach((r, i) => { byBarber[barberNames[i] as BarberName] = r.slots; });
        setState({
          date: isoDate,
          slots: { byBarber, isClosed: responses.every((r) => r.is_closed), error: false },
        });
      })
      .catch(() => {
        if (!cancelled) setState({ date: isoDate, slots: { ...EMPTY, error: true } });
      });
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isoDate, version, key]);

  // Jamais les créneaux d'un autre jour pendant le chargement.
  return isoDate && state.date === isoDate ? state.slots : EMPTY;
}
