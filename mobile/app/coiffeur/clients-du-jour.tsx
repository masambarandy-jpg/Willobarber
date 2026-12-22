/**
 * Dashboard « Clients du jour » (coiffeur).
 *
 * Liste live des RDV du jour avec statut dérivé (attendu / en_salle /
 * en_service / termine / en_retard), cartes codées couleur et boutons
 * « Commencer » / « Terminer » selon l'étape. Refresh automatique via les
 * events SSE `client_checked_in`, `reservation_started`, `reservation_completed`
 * (cf. backend/core/dashboard_today.py et core/checkin.py).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import CoiffeurScreen from '@/components/coiffeur/CoiffeurScreen';
import ClientNotificationFiche, { type ClientFichePayload } from '@/components/coiffeur/ClientNotificationFiche';
import { CC, SERIF } from '@/components/coiffeur/theme';
import { useSSE } from '@/hooks/useSSE';
import { API_BASE_URL } from '@/constants';
import { TokenStorage } from '@/services/api';
import { dashboardTodayApi, type ClientsDuJourItem, type LifecycleStatus } from '@/services/api';

const STATUS_LABEL: Record<LifecycleStatus, string> = {
  attendu: 'Attendu',
  en_salle: 'En salle',
  en_service: 'En service',
  termine: 'Terminé',
  en_retard: 'En retard',
};

const STATUS_PALETTE: Record<LifecycleStatus, { bg: string; fg: string; border: string }> = {
  attendu: { bg: '#FFF4D6', fg: '#8B6914', border: '#E9D28A' },
  en_salle: { bg: '#D4EDDA', fg: '#1E7045', border: '#A9DDB5' },
  en_service: { bg: '#D6E6FF', fg: '#1F4B8E', border: '#A5C4F2' },
  termine: { bg: '#ECE9E3', fg: '#8A847C', border: '#D5D1C8' },
  en_retard: { bg: '#FDECEA', fg: '#C0392B', border: '#F2B6AF' },
};

const SSE_EVENTS = [
  'client_checked_in',
  'walkin_scanned',
  'reservation_started',
  'reservation_completed',
  'new_reservation',
  'reservation_cancelled',
] as const;

type SseEventName = (typeof SSE_EVENTS)[number];

function userIdFromToken(token: string): string {
  try {
    const [, payload] = token.split('.');
    const decoded = JSON.parse(
      // atob dispo partout en RN 0.73+ / web.
      // eslint-disable-next-line no-undef
      typeof atob === 'function' ? atob(payload) : Buffer.from(payload, 'base64').toString('utf-8'),
    );
    return String(decoded.user_id ?? '');
  } catch {
    return '';
  }
}

export default function ClientsDuJourScreen() {
  const [items, setItems] = useState<ClientsDuJourItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState<Record<number, boolean>>({});
  const [token, setToken] = useState<string | null>(null);
  // Fiche riche mise en cache quand un event QR check-in arrive, pour le
  // modal « détail client » ouvert au tap sur une carte.
  const [fiches, setFiches] = useState<Record<number, ClientFichePayload>>({});
  const [openFiche, setOpenFiche] = useState<ClientFichePayload | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await dashboardTodayApi.list();
      setItems(data.reservations);
      setError(null);
    } catch {
      setError('Impossible de charger les clients du jour.');
    }
  }, []);

  useEffect(() => {
    (async () => {
      setLoading(true);
      setToken(await TokenStorage.getAccess());
      await load();
      setLoading(false);
    })();
  }, [load]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    setRefreshing(false);
  }, [load]);

  const applyUpdate = useCallback((updated: ClientsDuJourItem) => {
    setItems((prev) => {
      const idx = prev.findIndex((x) => x.reservation_id === updated.reservation_id);
      if (idx === -1) return [...prev, updated].sort((a, b) => a.time.localeCompare(b.time));
      const next = prev.slice();
      next[idx] = { ...next[idx], ...updated };
      return next;
    });
  }, []);

  const sseUrl = useMemo(
    () => (token ? `${API_BASE_URL}/sse/coiffeur/${userIdFromToken(token)}/?token=${encodeURIComponent(token)}` : null),
    [token],
  );

  useSSE<SseEventName>({
    url: sseUrl,
    events: SSE_EVENTS,
    onEvent: (event, data) => {
      // `client_checked_in` / `walkin_scanned` portent la fiche riche
      // (`ClientFichePayload`), pas directement une card dashboard : on la
      // cache pour la montrer en modal et on reload la liste en même temps.
      if (event === 'client_checked_in' || event === 'walkin_scanned') {
        const fiche = data as ClientFichePayload;
        if (fiche?.reservation?.id != null) {
          setFiches((prev) => ({ ...prev, [fiche.reservation!.id]: fiche }));
        }
        load();
        return;
      }
      if (event === 'new_reservation' || event === 'reservation_cancelled') {
        load();
        return;
      }
      // reservation_started / reservation_completed → la card dashboard est
      // dans le payload.
      const card = data as ClientsDuJourItem;
      if (card?.reservation_id != null) applyUpdate(card);
      else load();
    },
    onOpen: (reconnect) => { if (reconnect) load(); },
  });

  const handleStart = useCallback(async (id: number) => {
    setActing((m) => ({ ...m, [id]: true }));
    try {
      const updated = await dashboardTodayApi.start(id);
      applyUpdate(updated);
    } catch {
      setError('Impossible de démarrer ce RDV.');
    } finally {
      setActing((m) => ({ ...m, [id]: false }));
    }
  }, [applyUpdate]);

  const handleComplete = useCallback(async (id: number) => {
    setActing((m) => ({ ...m, [id]: true }));
    try {
      const updated = await dashboardTodayApi.complete(id);
      applyUpdate(updated);
    } catch {
      setError('Impossible de terminer ce RDV.');
    } finally {
      setActing((m) => ({ ...m, [id]: false }));
    }
  }, [applyUpdate]);

  return (
    <CoiffeurScreen active="dashboard">
      <Text style={styles.title}>Clients du jour</Text>
      <Text style={styles.subtitle}>{items.length} RDV aujourd'hui</Text>
      {error ? <Text style={styles.errorBanner}>{error}</Text> : null}

      {loading ? (
        <ActivityIndicator color={CC.gold} style={styles.loader} />
      ) : (
        <ScrollView
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={CC.gold} />}
          contentContainerStyle={styles.list}
        >
          {items.length === 0 ? (
            <Text style={styles.empty}>Aucun RDV pour aujourd'hui.</Text>
          ) : (
            items.map((r) => (
              <ReservationCard
                key={r.reservation_id}
                item={r}
                busy={!!acting[r.reservation_id]}
                hasFiche={!!fiches[r.reservation_id]}
                onOpenFiche={() => {
                  const fiche = fiches[r.reservation_id];
                  if (fiche) setOpenFiche(fiche);
                }}
                onStart={() => handleStart(r.reservation_id)}
                onComplete={() => handleComplete(r.reservation_id)}
              />
            ))
          )}
        </ScrollView>
      )}

      <Modal
        visible={openFiche !== null}
        animationType="slide"
        transparent
        onRequestClose={() => setOpenFiche(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setOpenFiche(null)}>
          <Pressable style={styles.modalSheet} onPress={(e) => e.stopPropagation()}>
            {openFiche ? <ClientNotificationFiche payload={openFiche} /> : null}
            <Pressable style={styles.modalClose} onPress={() => setOpenFiche(null)}>
              <Text style={styles.modalCloseText}>Fermer</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </CoiffeurScreen>
  );
}

function ReservationCard({
  item,
  busy,
  hasFiche,
  onOpenFiche,
  onStart,
  onComplete,
}: {
  item: ClientsDuJourItem;
  busy: boolean;
  hasFiche: boolean;
  onOpenFiche: () => void;
  onStart: () => void;
  onComplete: () => void;
}) {
  const palette = STATUS_PALETTE[item.lifecycle_status];
  const canStart = item.lifecycle_status === 'en_salle';
  const canComplete = item.lifecycle_status === 'en_service';
  return (
    <Pressable
      style={[styles.card, { borderLeftColor: palette.border }]}
      onPress={hasFiche ? onOpenFiche : undefined}
      android_ripple={hasFiche ? { color: CC.border } : undefined}
    >
      <View style={styles.cardHeader}>
        <Text style={styles.time}>{item.time}</Text>
        <View style={[styles.statusBadge, { backgroundColor: palette.bg, borderColor: palette.border }]}>
          <Text style={[styles.statusText, { color: palette.fg }]}>{STATUS_LABEL[item.lifecycle_status]}</Text>
        </View>
      </View>
      <Text style={styles.client}>{item.client_name}</Text>
      <Text style={styles.service}>{item.service_name} · {item.barber}</Text>
      {item.client_phone ? <Text style={styles.phone}>{item.client_phone}</Text> : null}
      {hasFiche ? <Text style={styles.ficheHint}>Tap pour voir la fiche client</Text> : null}

      {(canStart || canComplete) && (
        <View style={styles.actions}>
          {canStart && (
            <Pressable
              style={[styles.actionButton, styles.actionStart, busy && styles.actionDisabled]}
              onPress={onStart}
              disabled={busy}
            >
              <Text style={styles.actionStartText}>▶ Commencer</Text>
            </Pressable>
          )}
          {canComplete && (
            <Pressable
              style={[styles.actionButton, styles.actionComplete, busy && styles.actionDisabled]}
              onPress={onComplete}
              disabled={busy}
            >
              <Text style={styles.actionCompleteText}>✓ Terminer</Text>
            </Pressable>
          )}
        </View>
      )}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  title: {
    fontFamily: SERIF,
    fontSize: 28,
    color: CC.black,
    marginBottom: 4,
  },
  subtitle: { color: CC.grayText, fontSize: 13, marginBottom: 16 },
  errorBanner: {
    backgroundColor: CC.errorBg,
    color: CC.errorText,
    padding: 10,
    borderRadius: 8,
    marginBottom: 12,
    fontSize: 13,
  },
  loader: { marginTop: 48 },
  list: { paddingBottom: 48, gap: 12 },
  empty: { color: CC.grayText, textAlign: 'center', marginTop: 48 },
  card: {
    backgroundColor: CC.white,
    borderRadius: 12,
    padding: 14,
    borderLeftWidth: 4,
    borderWidth: 1,
    borderColor: CC.border,
  },
  cardHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 },
  time: { fontFamily: SERIF, fontSize: 20, color: CC.black },
  statusBadge: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  statusText: { fontSize: 11, fontWeight: '600' },
  client: { fontSize: 16, color: CC.black, fontWeight: '600', marginTop: 2 },
  service: { fontSize: 13, color: CC.textSecondary, marginTop: 2 },
  phone: { fontSize: 12, color: CC.grayText, marginTop: 2 },
  actions: { flexDirection: 'row', gap: 8, marginTop: 10 },
  actionButton: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
  },
  actionStart: { backgroundColor: '#D6E6FF' },
  actionStartText: { color: '#1F4B8E', fontWeight: '600' },
  actionComplete: { backgroundColor: CC.successBg },
  actionCompleteText: { color: CC.successText, fontWeight: '600' },
  actionDisabled: { opacity: 0.5 },
  ficheHint: { color: CC.goldDark, fontSize: 11, marginTop: 6, fontStyle: 'italic' },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  modalSheet: {
    backgroundColor: CC.cream,
    padding: 16,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    gap: 12,
    maxHeight: '85%',
  },
  modalClose: { alignSelf: 'center', paddingVertical: 10, paddingHorizontal: 20 },
  modalCloseText: { color: CC.goldDark, fontWeight: '600' },
});
