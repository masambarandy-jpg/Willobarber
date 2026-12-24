/**
 * Wrapper iPad / web du layout client (chantier #11).
 *
 * Délègue tout le visuel à `WilloSidebar`. Les items sont réduits à 4 selon la
 * spec Randy (Accueil / Réserver / Mes RDV / Mon Club) ; les sections
 * Catalogue et Profil restent accessibles via la navigation standard (tabs
 * cachés en iPad, nav par URL ou par liens dans les écrans).
 *
 * Le bloc "Prochain RDV" historique est conservé comme footerSlot au-dessus
 * du bouton de rétractation : il se masque proprement quand la sidebar est
 * en mode réduit (le WilloSidebar ignore footerSlot si collapsed).
 */
import { View, Text, TouchableOpacity, StyleSheet, Alert, Platform } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import WilloSidebar, { SidebarItem, SidebarUser } from '@/components/navigation/WilloSidebar';
import {
  GridIcon,
  CalendarIcon,
  ScissorsIcon,
  StarIcon,
} from '@/components/coiffeur/Icons';
import Svg, { Path, Polyline } from 'react-native-svg';
import { useAuth } from '@/hooks/useAuth';
import { useReservations } from '@/hooks/useReservations';
import { useSidebarCollapsed } from '@/hooks/useSidebarCollapsed';
import { useClientNotifications } from '@/contexts/ClientNotificationsContext';
import { useLanguage } from '@/contexts/LanguageContext';
import type { TranslationKey } from '@/i18n/translations';
import type { Reservation } from '@/types';

export type ClientRoute = 'home' | 'catalogue' | 'book' | 'space' | 'profile' | 'club';

function parseApiDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1);
}

// "Willo" en fallback pour les anciens RDV sans barbier (même convention que le
// planning coiffeur, cf. planning.tsx).
function formatNextRdvLabel(
  reservation: Reservation & { time: string },
  t: (key: TranslationKey) => string,
): string {
  const d = parseApiDate(reservation.date);
  const jourAbbr = t(`reservations.dayAbbr.${d.getDay()}` as TranslationKey);
  const moisAbbr = t(`reservations.monthAbbr.${d.getMonth()}` as TranslationKey);
  const heure = reservation.time.slice(0, 5);
  return `${jourAbbr} ${d.getDate()} ${moisAbbr} · ${heure} · ${reservation.barber ?? 'Willo'}`;
}

const GOLD = '#D4AF37';
const GOLD_DARK = '#8B6914';

type Props = {
  active: ClientRoute;
  children: React.ReactNode;
};

const ROUTES: Record<ClientRoute, string> = {
  home: '/(tabs)',
  catalogue: '/(tabs)/catalogue',
  book: '/(tabs)/book',
  space: '/(tabs)/reservations',
  profile: '/(tabs)/profile',
  club: '/club',
};

function HomeIcon({ color }: { color: string }) {
  return (
    <Svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <Path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
      <Polyline points="9 22 9 12 15 12 15 22" />
    </Svg>
  );
}

function tierFromPoints(pts: number): string | null {
  if (pts >= 1000) return 'Platine';
  if (pts >= 500) return 'Or';
  if (pts >= 200) return 'Argent';
  if (pts > 0) return 'Bronze';
  return null;
}

export default function ClientIPadLayout({ active, children }: Props) {
  const { user, isAuthenticated } = useAuth();
  const { t } = useLanguage();
  // Store partagé avec Mon espace : un RDV réservé ou annulé recompose la carte.
  const { upcomingSorted } = useReservations();
  const { unreadCount } = useClientNotifications();
  const { collapsed, toggle } = useSidebarCollapsed();

  const firstName = user?.first_name || user?.username || 'Client';
  const lastName = user?.last_name || '';
  const avatarLetter = (firstName ?? '').charAt(0).toUpperCase() || 'W';

  const nextReservation = isAuthenticated ? upcomingSorted[0] ?? null : null;

  const items: SidebarItem[] = [
    {
      key: 'home',
      label: t('nav.home'),
      icon: (c) => <HomeIcon color={c} />,
      onPress: () => router.push(ROUTES.home as never),
      active: active === 'home',
    },
    {
      key: 'catalogue',
      label: t('nav.services'),
      icon: (c) => <ScissorsIcon color={c} />,
      onPress: () => router.push(ROUTES.catalogue as never),
      active: active === 'catalogue',
    },
    {
      key: 'book',
      label: t('nav.book'),
      icon: (c) => <CalendarIcon color={c} />,
      onPress: () => router.push(ROUTES.book as never),
      active: active === 'book',
    },
    {
      key: 'space',
      label: t('nav.mySpace'),
      icon: (c) => <GridIcon color={c} />,
      onPress: () => router.push(ROUTES.space as never),
      active: active === 'space',
      badge: unreadCount > 0 ? unreadCount : null,
    },
    {
      key: 'club',
      label: t('clientSidebar.club'),
      icon: (c) => <StarIcon color={c} filled={false} />,
      onPress: () => router.push(ROUTES.club as never),
      active: active === 'club',
    },
  ];

  const sidebarUser: SidebarUser | null = isAuthenticated
    ? {
        name: `${firstName}${lastName ? ` ${lastName.charAt(0)}.` : ''}`,
        subtitle: buildClientSubtitle(user?.loyalty_points ?? 0, t),
        avatarLetter,
        avatarUrl: user?.profile_picture ?? null,
      }
    : null;

  const footerSlot = nextReservation ? (
    <NextRdvPromo reservation={nextReservation} t={t} />
  ) : null;

  return (
    <View style={styles.root} pointerEvents="box-none">
      <WilloSidebar
        items={items}
        user={sidebarUser}
        collapsed={collapsed}
        onToggleCollapse={toggle}
        footerSlot={footerSlot}
        collapseLabel={t('sidebar.collapse')}
        onUserPress={
          isAuthenticated ? () => router.push(ROUTES.profile as never) : undefined
        }
      />
      <View style={styles.content}>{children}</View>
    </View>
  );
}

function buildClientSubtitle(points: number, t: (key: TranslationKey) => string): string {
  const tier = tierFromPoints(points);
  if (tier && points > 0) return `${points} pts · ${tier}`;
  return t('clientSidebar.loyalClient');
}

function NextRdvPromo({
  reservation,
  t,
}: {
  reservation: Reservation & { time: string };
  t: (key: TranslationKey) => string;
}) {
  const open = () => {
    const dateFormatted = reservation.date
      ? (() => {
          const d = parseApiDate(reservation.date);
          const jourAbbr = t(`reservations.dayAbbr.${d.getDay()}` as TranslationKey);
          const moisAbbr = t(`reservations.monthAbbr.${d.getMonth()}` as TranslationKey);
          return `${jourAbbr} ${d.getDate()} ${moisAbbr}`;
        })()
      : '';
    const timeFormatted = reservation.time?.substring(0, 5) ?? '';
    const message = `✂️ ${reservation.service_name}\n📅 ${dateFormatted}\n⏰ ${timeFormatted}\n👤 ${reservation.barber ?? 'Willo'}\n📍 Rue Auguste Van Zande 78`;
    if (Platform.OS === 'web') {
      window.alert(message);
    } else {
      Alert.alert(t('clientSidebar.nextRdvKicker'), message, [
        { text: t('common.close'), style: 'cancel' },
      ]);
    }
  };

  return (
    <LinearGradient
      testID="sidebar-next-rdv"
      colors={[GOLD, GOLD_DARK]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={styles.promoBlock}
    >
      <Text style={styles.promoKicker}>{t('clientSidebar.nextRdvKicker')}</Text>
      <Text style={styles.promoText}>{formatNextRdvLabel(reservation, t)}</Text>
      <TouchableOpacity style={styles.promoBtn} onPress={open} activeOpacity={0.85}>
        <Text style={styles.promoBtnText}>{t('clientSidebar.viewDetails')}</Text>
      </TouchableOpacity>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: '#0E0E0E',
  },
  content: {
    flex: 1,
    minWidth: 0,
    zIndex: 1,
  },
  promoBlock: {
    borderRadius: 14,
    padding: 14,
  },
  promoKicker: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: 12,
    marginBottom: 6,
  },
  promoText: {
    color: 'rgba(255,255,255,0.9)',
    fontSize: 12,
    lineHeight: 17,
    marginBottom: 12,
  },
  promoBtn: {
    backgroundColor: '#FFFFFF',
    borderRadius: 100,
    paddingVertical: 8,
    alignItems: 'center',
  },
  promoBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: GOLD_DARK,
  },
});
