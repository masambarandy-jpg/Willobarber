import { useEffect, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import type { BarberName, TimeSlot } from '@/types';
import { isCancelledStatus } from '@/utils/reservationTime';
import { CC } from './theme';

const SLOT_MINUTES = 30;
const SLOT_HEIGHT = 74;
const GUTTER = 36;
// Plage minimale affichée, élargie si les horaires du salon ou un RDV débordent.
const MIN_START = 11 * 60;
const MIN_END = 21 * 60;

export type DayEvent = {
  id: number;
  time: string; // HH:MM
  service: string;
  client: string;
  status: string;
  barber: BarberName;
  paymentStatus: string;
  isWalkIn: boolean;
};

type Props<E extends DayEvent> = {
  barbers: { key: BarberName; color: string }[];
  events: E[];
  slotsByBarber: Partial<Record<BarberName, TimeSlot[]>>;
  isToday: boolean;
  waitlistCount: (event: E) => number;
  sendingLinkId: number | null;
  // RDV en collision après un décalage (badge ⚠ Chevauchement). Non bloquant :
  // Willo gère manuellement en décalant à nouveau ou en replaçant les clients.
  collidingIds?: Set<number>;
  onSlotPress: (barber: BarberName, time: string) => void;
  onEventPress: (event: E) => void;
  onScanPress: (event: E) => void;
  onWaitlistPress: (event: E) => void;
  onSendLinkPress: (event: E) => void;
};

const toMinutes = (time: string) => {
  const [h, m] = time.split(':').map(Number);
  return h * 60 + (m || 0);
};

function useNowMinutes() {
  const read = () => {
    const now = new Date();
    return now.getHours() * 60 + now.getMinutes();
  };
  const [minutes, setMinutes] = useState(read);
  useEffect(() => {
    const interval = setInterval(() => setMinutes(read()), 60000);
    return () => clearInterval(interval);
  }, []);
  return minutes;
}

const HIT_SLOP = { top: 6, bottom: 8, left: 3, right: 3 };

/** Vue Jour du planning : une colonne par barbier, créneaux libres cliquables. */
export function DaySchedule<E extends DayEvent>({
  barbers, events, slotsByBarber, isToday, waitlistCount, sendingLinkId, collidingIds,
  onSlotPress, onEventPress, onScanPress, onWaitlistPress, onSendLinkPress,
}: Props<E>) {
  const now = useNowMinutes();

  const times = [
    ...events.map((e) => toMinutes(e.time)),
    ...barbers.flatMap(({ key }) => (slotsByBarber[key] ?? []).map((s) => toMinutes(s.start_time))),
  ];
  const start = Math.floor(Math.min(MIN_START, ...times) / 60) * 60;
  const end = Math.ceil(Math.max(MIN_END, ...times.map((t) => t + SLOT_MINUTES)) / 60) * 60;
  const hours = Array.from({ length: (end - start) / 60 }, (_, i) => start / 60 + i);
  const offset = (minutes: number) => ((minutes - start) / SLOT_MINUTES) * SLOT_HEIGHT;

  const renderCard = (e: E) => {
    const waiting = waitlistCount(e);
    const cancelled = isCancelledStatus(e.status);
    const walkIn = e.isWalkIn && !cancelled;
    const colliding = collidingIds?.has(e.id) ?? false;
    return (
      <View
        key={e.id}
        style={[
          styles.card,
          walkIn && styles.cardWalkIn,
          cancelled && styles.cardCancelled,
          colliding && styles.cardColliding,
        ]}
        testID={`planning-event-${e.id}`}
      >
        <TouchableOpacity activeOpacity={0.8} onPress={() => onEventPress(e)}>
          <Text style={[styles.client, cancelled && styles.cancelledText]} numberOfLines={1}>{e.client}</Text>
          <Text style={[styles.meta, walkIn && styles.metaWalkIn, cancelled && styles.cancelledText]} numberOfLines={1}>
            {e.time}{e.paymentStatus !== 'unpaid' ? ' ✅' : ''} · {cancelled ? 'Annulé' : e.service}
          </Text>
          {colliding && (
            <Text style={styles.collisionBadge} numberOfLines={1}>⚠ Chevauchement</Text>
          )}
        </TouchableOpacity>
        <View style={styles.actions}>
          <TouchableOpacity
            style={styles.pill}
            hitSlop={HIT_SLOP}
            onPress={() => onScanPress(e)}
            accessibilityLabel={`Scanner le QR de ${e.client}`}
          >
            <Text style={styles.pillText}>📱 QR</Text>
          </TouchableOpacity>
          {walkIn && (
            <TouchableOpacity
              style={[styles.pill, styles.pillGold, sendingLinkId !== null && { opacity: 0.5 }]}
              hitSlop={HIT_SLOP}
              onPress={() => onSendLinkPress(e)}
              disabled={sendingLinkId !== null}
              accessibilityLabel={`Envoyer le lien d'activation à ${e.client}`}
              testID={`send-activation-link-${e.id}`}
            >
              <Text style={styles.pillText}>{sendingLinkId === e.id ? '…' : '📧'}</Text>
            </TouchableOpacity>
          )}
        </View>
        {waiting > 0 && (
          <TouchableOpacity
            style={styles.waitlist}
            hitSlop={HIT_SLOP}
            onPress={() => onWaitlistPress(e)}
            accessibilityLabel={`${waiting} en liste d'attente`}
            testID="waitlist-badge"
          >
            <Text style={styles.waitlistText}>🔔 {waiting}</Text>
          </TouchableOpacity>
        )}
      </View>
    );
  };

  const renderColumn = (barber: BarberName) => {
    const byTime = new Map<string, E[]>();
    events.filter((e) => e.barber === barber).forEach((e) => {
      byTime.set(e.time, [...(byTime.get(e.time) ?? []), e]);
    });
    // La demi-heure en cours reste réservable : le client est déjà là.
    const free = new Set(
      (slotsByBarber[barber] ?? [])
        .filter((s) => s.is_available && (!isToday || toMinutes(s.start_time) + SLOT_MINUTES > now))
        .map((s) => s.start_time.slice(0, 5)),
    );

    return [...new Set([...free, ...byTime.keys()])].sort().map((time) => {
      const atTime = byTime.get(time) ?? [];
      const active = atTime.filter((e) => !isCancelledStatus(e.status));
      const cancelled = atTime.filter((e) => isCancelledStatus(e.status));
      const isFree = free.has(time) && active.length === 0;
      return (
        <View key={time} style={[styles.cell, { top: offset(toMinutes(time)) + 2 }]}>
          {isFree && (
            <TouchableOpacity
              style={styles.free}
              activeOpacity={0.6}
              onPress={() => onSlotPress(barber, time)}
              accessibilityRole="button"
              accessibilityLabel={`Créneau libre ${time} avec ${barber}`}
              testID={`free-slot-${barber}-${time}`}
            >
              <Text style={styles.freePlus}>+</Text>
              <Text style={styles.freeTime}>{time}</Text>
            </TouchableOpacity>
          )}
          {active.map(renderCard)}
          {/* RDV annulé : réduit à un onglet dès que le créneau est libre ou repris. */}
          {isFree || active.length > 0
            ? cancelled.map((e) => (
              <TouchableOpacity
                key={e.id}
                style={styles.cancelledTab}
                onPress={() => onEventPress(e)}
                accessibilityLabel={`RDV annulé de ${e.client} à ${e.time}`}
              >
                <Text style={styles.cancelledText}>✕</Text>
              </TouchableOpacity>
            ))
            : cancelled.map(renderCard)}
        </View>
      );
    });
  };

  return (
    <View>
      <View style={styles.legend}>
        {LEGEND.map(({ label, style }) => (
          <View key={label} style={styles.legendItem}>
            <View style={[styles.legendSwatch, style]} />
            <Text style={styles.legendText}>{label}</Text>
          </View>
        ))}
      </View>
      <View style={styles.header}>
        {barbers.map(({ key, color }) => (
          <View key={key} style={styles.headerCell}>
            <View style={[styles.headerDot, { backgroundColor: color }]} />
            <Text style={styles.headerText}>{key}</Text>
          </View>
        ))}
      </View>
      <View style={{ height: offset(end) + 1 }}>
        {hours.map((h) => (
          <View key={h} style={[styles.hourRow, { top: offset(h * 60) }]}>
            <Text style={styles.hourLabel}>{h}h</Text>
          </View>
        ))}
        <View style={styles.columns}>
          {barbers.map(({ key }) => <View key={key} style={styles.column}>{renderColumn(key)}</View>)}
        </View>
        {isToday && now >= start && now < end && (
          <View style={[styles.nowLine, { top: offset(now) }]}>
            <View style={styles.nowDot} />
            <View style={styles.nowBar} />
          </View>
        )}
      </View>
    </View>
  );
}

const LEGEND = [
  { label: 'Libre', style: { borderWidth: 1, borderColor: CC.gold } },
  { label: 'Réservé', style: { backgroundColor: '#2B2926' } },
  { label: 'Walk-in', style: { backgroundColor: '#3a2f12', borderLeftWidth: 4, borderLeftColor: CC.gold } },
];

const styles = StyleSheet.create({
  legend: { flexDirection: 'row', justifyContent: 'center', gap: 16, marginBottom: 14 },
  legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  legendSwatch: { width: 16, height: 12, borderRadius: 3 },
  legendText: { fontSize: 11.5, color: CC.textSecondary },
  header: { flexDirection: 'row', marginLeft: GUTTER, marginBottom: 12 },
  headerCell: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 },
  headerDot: { width: 8, height: 8, borderRadius: 4 },
  headerText: { fontSize: 13, fontWeight: '700', color: CC.black },
  hourRow: { position: 'absolute', left: 0, right: 0, borderTopWidth: 1, borderTopColor: CC.barTrackBg },
  hourLabel: { fontSize: 11, color: CC.textSecondary, marginTop: 4 },
  columns: { position: 'absolute', top: 0, bottom: 0, left: GUTTER, right: 0, flexDirection: 'row' },
  column: { flex: 1 },
  cell: { position: 'absolute', left: 2, right: 2, height: SLOT_HEIGHT - 4, flexDirection: 'row', gap: 3 },
  free: {
    flex: 1,
    borderWidth: 1,
    borderColor: CC.gold,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  freePlus: { fontSize: 18, lineHeight: 20, color: CC.goldDark },
  freeTime: { fontSize: 12, fontWeight: '600', color: CC.goldDark },
  card: {
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    justifyContent: 'space-between',
    backgroundColor: '#2B2926',
    borderLeftWidth: 3,
    borderLeftColor: '#5C5750',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 7,
  },
  cardWalkIn: { backgroundColor: '#3a2f12', borderLeftColor: CC.gold },
  cardCancelled: { backgroundColor: CC.errorBg, borderLeftColor: CC.errorText },
  cardColliding: { borderWidth: 1.5, borderColor: '#E05A2B' },
  collisionBadge: { fontSize: 10, fontWeight: '800', color: '#E05A2B', marginTop: 2 },
  client: { fontSize: 12.5, fontWeight: '700', color: CC.white },
  meta: { fontSize: 11, color: 'rgba(255,255,255,0.75)', marginTop: 1 },
  metaWalkIn: { color: CC.gold },
  cancelledText: { color: CC.errorText },
  cancelledTab: {
    width: 20,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: CC.errorBg,
  },
  actions: { flexDirection: 'row', gap: 5 },
  pill: { backgroundColor: '#6B655D', borderRadius: 100, paddingVertical: 3, paddingHorizontal: 8 },
  pillGold: { backgroundColor: CC.gold },
  pillText: { fontSize: 10.5, fontWeight: '700', color: CC.white },
  waitlist: {
    position: 'absolute',
    top: 4,
    right: 4,
    backgroundColor: CC.gold,
    borderRadius: 100,
    paddingVertical: 2,
    paddingHorizontal: 6,
  },
  waitlistText: { fontSize: 10, fontWeight: '800', color: CC.black },
  nowLine: {
    position: 'absolute', left: GUTTER - 4, right: 0, height: 0, flexDirection: 'row', alignItems: 'center', zIndex: 10,
    // Ne doit pas intercepter les appuis sur les créneaux.
    pointerEvents: 'none',
  },
  nowDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: CC.errorText },
  nowBar: { flex: 1, height: 1.5, backgroundColor: CC.errorText },
});
