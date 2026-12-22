/**
 * Modal « Ce créneau est pris, voici 3 créneaux proches ».
 *
 * Déclenché quand le client tape un créneau indisponible dans Step3Date : au
 * lieu d'ignorer le tap, on fetch `/api/reservations/nearest-slots/` et on
 * propose jusqu'à N créneaux proches. Le bouton secondaire inscrit le client
 * sur la liste d'attente V2 (cf. waitlistApi.create).
 */
import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { reservationsSuggestApi, type NearestSlotSuggestion } from '@/services/api';
import type { BarberName } from '@/types';

const GOLD = '#C9A84C';
const CARD = '#1A1814';
const INK = '#F3EDE1';
const DIM = '#A49A8E';

export interface SlotTakenModalProps {
  visible: boolean;
  onClose: () => void;
  // Données du créneau refusé — sert à bâtir la requête nearest-slots.
  serviceId: number | null;
  serviceName?: string;
  barber: BarberName;
  date: string; // YYYY-MM-DD
  time: string; // HH:MM
  // Appelé quand le client choisit une suggestion : (date, HH:MM, barber).
  onChooseSuggestion: (date: string, time: string, barber: BarberName) => void;
  onJoinWaitlist: () => void;
  joiningWaitlist?: boolean;
  alreadyWatched?: boolean;
  canJoinWaitlist?: boolean;
}

function formatDeltaMinutes(delta: number): string {
  if (delta === 0) return 'maintenant';
  if (delta < 60) return `${delta} min`;
  const h = Math.floor(delta / 60);
  const m = delta % 60;
  return m ? `${h} h ${m}` : `${h} h`;
}

function formatIsoDate(iso: string): string {
  // YYYY-MM-DD → JJ/MM
  const [, mm, dd] = iso.split('-');
  return `${dd}/${mm}`;
}

export function SlotTakenModal(props: SlotTakenModalProps) {
  const {
    visible, onClose, serviceId, serviceName, barber, date, time,
    onChooseSuggestion, onJoinWaitlist, joiningWaitlist, alreadyWatched, canJoinWaitlist,
  } = props;
  const [loading, setLoading] = useState(false);
  const [suggestions, setSuggestions] = useState<NearestSlotSuggestion[]>([]);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!visible || !serviceId) return;
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    setSuggestions([]);
    reservationsSuggestApi
      .nearest({ service_id: serviceId, datetime: `${date} ${time}`, barber, count: 3 })
      .then((res) => { if (!cancelled) setSuggestions(res.slots); })
      .catch(() => { if (!cancelled) setFailed(true); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [visible, serviceId, barber, date, time]);

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <Pressable style={styles.overlay} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => { /* swallow */ }}>
          <Text style={styles.title}>Ce créneau est pris</Text>
          <Text style={styles.subtitle}>
            {serviceName ? `${serviceName} · ` : ''}{barber} · {formatIsoDate(date)} à {time}
          </Text>

          {loading && (
            <View style={styles.loaderRow}><ActivityIndicator color={GOLD} /></View>
          )}

          {!loading && suggestions.length > 0 && (
            <>
              <Text style={styles.sectionLabel}>Créneaux proches disponibles :</Text>
              <View style={styles.suggestionsList}>
                {suggestions.map((s) => (
                  <TouchableOpacity
                    key={`${s.date}-${s.time}-${s.barber}`}
                    style={styles.suggestionCard}
                    onPress={() => onChooseSuggestion(s.date, s.time, s.barber)}
                    activeOpacity={0.8}
                    testID={`nearest-${s.date}-${s.time}`}
                  >
                    <View style={styles.suggestionInfo}>
                      <Text style={styles.suggestionTime}>
                        {formatIsoDate(s.date)} · {s.time}
                      </Text>
                      <Text style={styles.suggestionMeta}>
                        {s.barber} · {formatDeltaMinutes(s.delta_minutes)} d'écart
                      </Text>
                    </View>
                    <Text style={styles.suggestionCta}>Choisir ›</Text>
                  </TouchableOpacity>
                ))}
              </View>
            </>
          )}

          {!loading && !failed && suggestions.length === 0 && (
            <Text style={styles.emptyNote}>
              Aucune alternative proche trouvée. Rejoignez la liste d'attente pour être prévenu si ce créneau se libère.
            </Text>
          )}

          {!loading && failed && (
            <Text style={styles.emptyNote}>
              Impossible de récupérer les créneaux proches. Réessayez plus tard.
            </Text>
          )}

          <TouchableOpacity
            style={[
              styles.waitlistBtn,
              (!canJoinWaitlist || alreadyWatched || joiningWaitlist) && styles.waitlistBtnDisabled,
            ]}
            onPress={onJoinWaitlist}
            disabled={!canJoinWaitlist || alreadyWatched || joiningWaitlist}
            testID="slot-taken-waitlist"
          >
            <Text style={styles.waitlistBtnText}>
              {alreadyWatched ? 'Déjà sur la liste d\'attente' : joiningWaitlist ? '…' : 'Rejoindre la liste d\'attente'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
            <Text style={styles.closeBtnText}>Fermer</Text>
          </TouchableOpacity>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'center',
    paddingHorizontal: 20,
  },
  sheet: {
    backgroundColor: CARD,
    borderRadius: 18,
    paddingHorizontal: 22,
    paddingTop: 22,
    paddingBottom: 18,
    gap: 10,
  },
  title: {
    fontSize: 20,
    fontWeight: '700',
    color: INK,
  },
  subtitle: {
    color: DIM,
    fontSize: 14,
  },
  loaderRow: { paddingVertical: 24, alignItems: 'center' },
  sectionLabel: {
    marginTop: 8,
    color: GOLD,
    fontSize: 13,
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  suggestionsList: { gap: 10 },
  suggestionCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderRadius: 12,
    backgroundColor: 'rgba(201,168,76,0.08)',
    borderWidth: 1,
    borderColor: 'rgba(201,168,76,0.25)',
  },
  suggestionInfo: { flexShrink: 1 },
  suggestionTime: { color: INK, fontWeight: '600', fontSize: 15 },
  suggestionMeta: { color: DIM, fontSize: 12, marginTop: 2 },
  suggestionCta: { color: GOLD, fontWeight: '600' },
  emptyNote: {
    marginTop: 8,
    color: DIM,
    fontSize: 13,
    lineHeight: 18,
  },
  waitlistBtn: {
    marginTop: 14,
    backgroundColor: GOLD,
    paddingVertical: 12,
    borderRadius: 10,
    alignItems: 'center',
  },
  waitlistBtnDisabled: { opacity: 0.4 },
  waitlistBtnText: { color: '#1A1814', fontWeight: '700' },
  closeBtn: { marginTop: 6, paddingVertical: 10, alignItems: 'center' },
  closeBtnText: { color: DIM, fontSize: 13 },
});
