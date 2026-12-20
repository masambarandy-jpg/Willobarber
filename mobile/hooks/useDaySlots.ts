import { useEffect, useState } from 'react';
import { coiffeurBookingApi } from '@/services/api';
import type { BarberName, TimeSlot } from '@/types';

const BARBERS: BarberName[] = ['Willo', 'Malik', 'Idris'];

type DaySlots = {
  byBarber: Partial<Record<BarberName, TimeSlot[]>>;
  isClosed: boolean;
  error: boolean;
};

const EMPTY: DaySlots = { byBarber: {}, isClosed: false, error: false };

/** Grille du jour pour chaque barbier (horaires, congés, RDV et paniers déjà
 *  pris en compte par l'API). isoDate null = rien à charger. */
export function useDaySlots(isoDate: string | null, version: number): DaySlots {
  const [state, setState] = useState<{ date: string | null; slots: DaySlots }>({ date: null, slots: EMPTY });

  useEffect(() => {
    if (!isoDate) return;
    let cancelled = false;
    Promise.all(BARBERS.map((barber) => coiffeurBookingApi.daySlots(barber, isoDate)))
      .then((responses) => {
        if (cancelled) return;
        const byBarber: DaySlots['byBarber'] = {};
        responses.forEach((r, i) => { byBarber[BARBERS[i]] = r.slots; });
        setState({
          date: isoDate,
          slots: { byBarber, isClosed: responses.every((r) => r.is_closed), error: false },
        });
      })
      .catch(() => {
        if (!cancelled) setState({ date: isoDate, slots: { ...EMPTY, error: true } });
      });
    return () => { cancelled = true; };
  }, [isoDate, version]);

  // Jamais les créneaux d'un autre jour pendant le chargement.
  return isoDate && state.date === isoDate ? state.slots : EMPTY;
}
