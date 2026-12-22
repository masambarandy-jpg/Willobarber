/**
 * Section « Ma liste d'attente » (Club WilloBarber).
 *
 * Affiche les alertes actives du client avec leur position dynamique dans la
 * file et, si une offre est active, un compte-à-rebours jusqu'à son expiration
 * (WAITLIST_OFFER_TTL_MINUTES côté serveur, défaut 2 min). Boutons :
 * « Confirmer » → crée une pré-réservation `pending_payment` (le flow de
 * paiement Stripe suit, comme pour une résa Willo),
 * « Décliner » → bascule immédiatement au suivant,
 * « Se retirer » → supprime l'alerte.
 */
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator, StyleSheet, Text, TouchableOpacity, View,
} from 'react-native';
import { waitlistApi, type WaitlistEntryWithPosition } from '@/services/api';

const palette = {
  cardBg: '#1A1814',
  gold: '#C9A84C',
  goldFaint: 'rgba(201,168,76,0.12)',
  ivory: '#F5F2EA',
  mute: '#8A857B',
  danger: '#C0392B',
  line: '#26211A',
};

function formatDeadline(iso: string | null, now: number): string {
  if (!iso) return '';
  const target = new Date(iso).getTime();
  const remaining = Math.max(0, Math.floor((target - now) / 1000));
  const m = Math.floor(remaining / 60);
  const s = remaining % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function formatDate(iso: string): string {
  const [, mm, dd] = iso.split('-');
  return `${dd}/${mm}`;
}

interface Props {
  onReservationCreated?: (reservationId: number) => void;
}

export function WaitlistSection({ onReservationCreated }: Props) {
  const [entries, setEntries] = useState<WaitlistEntryWithPosition[]>([]);
  const [loading, setLoading] = useState(true);
  const [actingOn, setActingOn] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Tick 1 Hz pour animer les countdowns tant qu'une offre est active.
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(() => {
    setLoading(true);
    setError(null);
    waitlistApi.mine()
      .then(setEntries)
      .catch(() => setError("Impossible de charger votre liste d'attente."))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  const hasActiveOffer = useMemo(() => entries.some((e) => e.offer_active), [entries]);
  useEffect(() => {
    if (!hasActiveOffer) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [hasActiveOffer]);

  const accept = async (entry: WaitlistEntryWithPosition) => {
    setActingOn(entry.id);
    try {
      const res = await waitlistApi.acceptOffer(entry.id);
      onReservationCreated?.(res.reservation_id);
      refresh();
    } catch {
      setError("Impossible de confirmer l'offre (elle a peut-être expiré). Rafraîchissez.");
    } finally {
      setActingOn(null);
    }
  };

  const decline = async (entry: WaitlistEntryWithPosition) => {
    setActingOn(entry.id);
    try {
      await waitlistApi.declineOffer(entry.id);
      refresh();
    } catch {
      setError("Impossible de décliner cette offre.");
    } finally {
      setActingOn(null);
    }
  };

  const remove = async (entry: WaitlistEntryWithPosition) => {
    setActingOn(entry.id);
    try {
      await waitlistApi.remove(entry.id);
      refresh();
    } catch {
      setError("Impossible de retirer cette alerte.");
    } finally {
      setActingOn(null);
    }
  };

  if (loading) {
    return (
      <View style={styles.wrap}>
        <ActivityIndicator color={palette.gold} />
      </View>
    );
  }

  if (entries.length === 0) {
    return (
      <View style={styles.wrap}>
        <Text style={styles.emptyText}>Vous n'avez aucune alerte active pour l'instant.</Text>
      </View>
    );
  }

  return (
    <View style={styles.wrap}>
      {error && <Text style={styles.errorText}>{error}</Text>}
      {entries.map((entry) => {
        const busy = actingOn === entry.id;
        const slotLabel = `${entry.barber} · ${formatDate(entry.date)} à ${entry.time.slice(0, 5)}`;
        return (
          <View key={entry.id} style={styles.card} testID={`waitlist-entry-${entry.id}`}>
            <View style={styles.rowTop}>
              <Text style={styles.slotLabel}>{slotLabel}</Text>
              {entry.offer_active ? (
                <Text style={styles.badge}>Offre en cours</Text>
              ) : (
                <Text style={styles.position}>
                  {entry.position ? `${entry.position}ᵉ sur ${entry.total}` : `${entry.total} inscrits`}
                </Text>
              )}
            </View>
            {entry.service_name ? (
              <Text style={styles.service}>{entry.service_name}</Text>
            ) : null}

            {entry.offer_active && entry.offer_expires_at && (
              <View style={styles.countdownBox}>
                <Text style={styles.countdownLabel}>Confirmez avant</Text>
                <Text style={styles.countdownValue}>{formatDeadline(entry.offer_expires_at, now)}</Text>
              </View>
            )}

            <View style={styles.actions}>
              {entry.offer_active ? (
                <>
                  <TouchableOpacity
                    style={[styles.ctaPrimary, busy && styles.ctaDisabled]}
                    disabled={busy}
                    onPress={() => accept(entry)}
                    testID={`waitlist-accept-${entry.id}`}
                  >
                    <Text style={styles.ctaPrimaryText}>{busy ? '…' : 'Confirmer'}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.ctaSecondary, busy && styles.ctaDisabled]}
                    disabled={busy}
                    onPress={() => decline(entry)}
                    testID={`waitlist-decline-${entry.id}`}
                  >
                    <Text style={styles.ctaSecondaryText}>Décliner</Text>
                  </TouchableOpacity>
                </>
              ) : (
                <TouchableOpacity
                  style={[styles.ctaGhost, busy && styles.ctaDisabled]}
                  disabled={busy}
                  onPress={() => remove(entry)}
                  testID={`waitlist-remove-${entry.id}`}
                >
                  <Text style={styles.ctaGhostText}>Se retirer</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { marginHorizontal: 14, marginTop: 12, gap: 10 },
  card: {
    backgroundColor: palette.cardBg,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: palette.line,
    padding: 14,
    gap: 6,
  },
  rowTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  slotLabel: { color: palette.ivory, fontSize: 15, fontWeight: '600' },
  position: { color: palette.mute, fontSize: 12 },
  badge: {
    color: palette.gold, fontSize: 11, letterSpacing: 0.5, textTransform: 'uppercase',
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 999,
    backgroundColor: palette.goldFaint,
  },
  service: { color: palette.mute, fontSize: 12 },
  countdownBox: {
    marginTop: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10,
    backgroundColor: palette.goldFaint,
  },
  countdownLabel: { color: palette.ivory, fontSize: 13 },
  countdownValue: { color: palette.gold, fontSize: 20, fontWeight: '700', letterSpacing: 1 },
  actions: { flexDirection: 'row', gap: 10, marginTop: 10 },
  ctaPrimary: {
    flex: 1, backgroundColor: palette.gold, borderRadius: 10, alignItems: 'center', paddingVertical: 10,
  },
  ctaPrimaryText: { color: '#1A1814', fontWeight: '700' },
  ctaSecondary: {
    flex: 1, borderWidth: 1, borderColor: palette.mute, borderRadius: 10, alignItems: 'center', paddingVertical: 10,
  },
  ctaSecondaryText: { color: palette.ivory, fontWeight: '600' },
  ctaGhost: {
    flex: 1, borderWidth: 1, borderColor: 'rgba(192,57,43,0.6)', borderRadius: 10,
    alignItems: 'center', paddingVertical: 10,
  },
  ctaGhostText: { color: palette.danger, fontWeight: '600' },
  ctaDisabled: { opacity: 0.4 },
  emptyText: { color: palette.mute, fontSize: 13, paddingHorizontal: 4 },
  errorText: { color: palette.danger, fontSize: 13 },
});
