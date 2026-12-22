/**
 * Fiche client riche affichée côté coiffeur pour un événement QR check-in
 * ou walk-in. Sérialisée telle quelle dans `Notification.data` + payload SSE
 * par `backend/core/checkin.py :: _build_barber_payload`.
 *
 * Réutilisable depuis :
 *  - la vue notifications (coiffeur) pour les types `client_checked_in` /
 *    `walkin_scanned`,
 *  - le modal détail planning quand on tape sur une carte `checked_in=True`.
 */
import React from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import Avatar from './Avatar';
import { CC, SERIF } from './theme';

export type FidelitySummary = {
  tier: 'bronze' | 'argent' | 'or' | 'platine' | null;
  lifetime_points: number;
  current_points: number;
  available_rewards: number;
};

export type UsualService = {
  id: number;
  name: string;
  price_eur: string;
  duration_minutes: number;
  frequency?: string;
};

export type FicheReservation = {
  id: number;
  service_name: string;
  barber: string;
  date: string;
  time: string;
  status: string;
};

export type ClientProfileSummary = {
  id: number;
  first_name: string;
  last_name: string;
  profile_picture: string | null;
  loyalty_points: number;
  total_visits: number;
  member_since: string | null;
  last_visit: string | null;
  favorite_services: string[];
  favorite_barber: string | null;
};

export type ClientFichePayload = {
  client_id: number;
  client_name: string;
  client_profile: ClientProfileSummary;
  usual_service: UsualService | null;
  fidelity: FidelitySummary;
  scan_note: string;
  reservation: FicheReservation | null;
  scanned_at: string;
};

const TIER_LABEL: Record<NonNullable<FidelitySummary['tier']>, string> = {
  bronze: 'Bronze',
  argent: 'Argent',
  or: 'Or',
  platine: 'Platine',
};

function initialsOf(name: string): string {
  const parts = name.trim().split(/\s+/);
  return (parts[0]?.[0] ?? '?').toUpperCase();
}

function formatDate(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleDateString('fr-BE', { day: '2-digit', month: 'short', year: 'numeric' });
}

export default function ClientNotificationFiche({ payload }: { payload: ClientFichePayload }) {
  const { client_profile: profile, fidelity, usual_service, reservation, scan_note } = payload;
  const lastVisit = formatDate(profile.last_visit);
  const memberSince = formatDate(profile.member_since);

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        {profile.profile_picture ? (
          <Image source={{ uri: profile.profile_picture }} style={styles.avatarImage} />
        ) : (
          <Avatar letter={initialsOf(payload.client_name)} size={56} />
        )}
        <View style={styles.headerText}>
          <Text style={styles.name}>{payload.client_name}</Text>
          {fidelity.tier ? (
            <View style={[styles.tierBadge, styles[`tier_${fidelity.tier}`]]}>
              <Text style={styles.tierText}>{TIER_LABEL[fidelity.tier]}</Text>
            </View>
          ) : null}
        </View>
      </View>

      {reservation ? (
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>RDV du jour</Text>
          <Text style={styles.rdvLine}>
            {reservation.time} · {reservation.service_name}
          </Text>
          <Text style={styles.rdvBarber}>Barbier : {reservation.barber}</Text>
        </View>
      ) : (
        <View style={[styles.section, styles.walkinBanner]}>
          <Text style={styles.walkinText}>Walk-in : aucun RDV du jour</Text>
        </View>
      )}

      {usual_service ? (
        <View style={styles.section}>
          <Text style={styles.sectionLabel}>Coupe habituelle</Text>
          <Text style={styles.body}>{usual_service.name} · {usual_service.price_eur} €</Text>
          {usual_service.frequency ? <Text style={styles.muted}>{usual_service.frequency}</Text> : null}
        </View>
      ) : null}

      <View style={styles.section}>
        <Text style={styles.sectionLabel}>Historique</Text>
        <Text style={styles.body}>
          {profile.total_visits} RDV honoré{profile.total_visits > 1 ? 's' : ''}
        </Text>
        {lastVisit ? <Text style={styles.muted}>Dernière visite : {lastVisit}</Text> : null}
        {memberSince ? <Text style={styles.muted}>Client depuis {memberSince}</Text> : null}
      </View>

      <View style={styles.section}>
        <Text style={styles.sectionLabel}>Club WilloBarber</Text>
        <Text style={styles.body}>
          {fidelity.current_points} pts (lifetime {fidelity.lifetime_points})
        </Text>
        {fidelity.available_rewards > 0 ? (
          <Text style={styles.reward}>🎁 {fidelity.available_rewards} récompense{fidelity.available_rewards > 1 ? 's' : ''} disponible{fidelity.available_rewards > 1 ? 's' : ''}</Text>
        ) : null}
      </View>

      {scan_note ? (
        <View style={[styles.section, styles.noteBox]}>
          <Text style={styles.sectionLabel}>Note du client</Text>
          <Text style={styles.noteText}>« {scan_note} »</Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    backgroundColor: CC.white,
    borderRadius: 14,
    padding: 16,
    gap: 12,
    borderWidth: 1,
    borderColor: CC.border,
  },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  avatarImage: { width: 56, height: 56, borderRadius: 28 },
  headerText: { flex: 1, gap: 6 },
  name: { fontFamily: SERIF, fontSize: 20, color: CC.black },
  tierBadge: { alignSelf: 'flex-start', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999 },
  tier_bronze: { backgroundColor: '#E6CBA6' },
  tier_argent: { backgroundColor: '#D6D6D6' },
  tier_or: { backgroundColor: CC.gold },
  tier_platine: { backgroundColor: '#B5E0D7' },
  tierText: { color: CC.black, fontSize: 11, fontWeight: '700', letterSpacing: 1 },
  section: { gap: 4 },
  sectionLabel: { color: CC.goldDark, fontSize: 11, fontWeight: '700', letterSpacing: 1 },
  rdvLine: { fontSize: 16, color: CC.black, fontWeight: '600' },
  rdvBarber: { color: CC.textSecondary, fontSize: 13 },
  body: { color: CC.black, fontSize: 14 },
  muted: { color: CC.grayText, fontSize: 12 },
  reward: { color: CC.goldDark, fontSize: 13, marginTop: 2 },
  walkinBanner: { backgroundColor: '#FFF4D6', padding: 10, borderRadius: 8 },
  walkinText: { color: '#8B6914', fontWeight: '600', fontSize: 13 },
  noteBox: { backgroundColor: CC.grayBg, padding: 10, borderRadius: 8 },
  noteText: { color: CC.black, fontStyle: 'italic', fontSize: 13 },
});
