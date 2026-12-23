/**
 * Wrapper iPad / web du dashboard barbier (chantier #11).
 *
 * Même composant partagé `WilloSidebar` que l'app client. Les 9 items du
 * drawer GSM sont repris tels quels (Randy, chantier #11 option A) : la
 * navigation iPad reste iso-fonctionnelle avec le menu burger mobile.
 * Le bloc support "Besoin d'aide ?" (ex-helpBlock) devient footerSlot
 * au-dessus du bouton de rétractation ; il se masque automatiquement
 * quand la sidebar passe en mode réduit.
 */
import { useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import WilloSidebar, { SidebarItem, SidebarUser } from '@/components/navigation/WilloSidebar';
import { CC } from './theme';
import { CoiffeurRoute } from './CoiffeurDrawer';
import SupportModal from './SupportModal';
import { useSidebarCollapsed } from '@/hooks/useSidebarCollapsed';
import { useCoiffeurProfile } from '@/contexts/CoiffeurProfileContext';
import { useCoiffeurNotifications } from '@/contexts/CoiffeurNotificationsContext';
import {
  GridIcon,
  CalendarIcon,
  ScissorsIcon,
  UsersIcon,
  PersonIcon,
  StarIcon,
  BellIcon,
  BagIcon,
  GearIcon,
  HelpIcon,
} from './Icons';

type Props = {
  active: CoiffeurRoute | null;
  children: React.ReactNode;
};

type NavDef = { key: CoiffeurRoute; label: string; icon: (color: string) => React.ReactNode };

const NAV_ITEMS: NavDef[] = [
  { key: 'dashboard', label: 'Tableau de bord', icon: (c) => <GridIcon color={c} /> },
  { key: 'planning', label: 'Planning', icon: (c) => <CalendarIcon color={c} /> },
  { key: 'prestations', label: 'Prestations', icon: (c) => <ScissorsIcon color={c} /> },
  { key: 'clients', label: 'Clients', icon: (c) => <UsersIcon color={c} /> },
  { key: 'equipe', label: 'Équipe', icon: (c) => <PersonIcon color={c} /> },
  { key: 'commandes', label: 'Commandes', icon: (c) => <BagIcon color={c} /> },
  { key: 'avis', label: 'Avis clients', icon: (c) => <StarIcon color={c} filled={false} /> },
  { key: 'notifications', label: 'Notifications', icon: (c) => <BellIcon color={c} /> },
  { key: 'parametres', label: 'Paramètres', icon: (c) => <GearIcon color={c} /> },
];

export default function CoiffeurIPadLayout({ active, children }: Props) {
  const { profile } = useCoiffeurProfile();
  const { unreadCount, overdueCount } = useCoiffeurNotifications();
  const { collapsed, toggle } = useSidebarCollapsed();
  const [supportVisible, setSupportVisible] = useState(false);

  const avatarLetter = (profile.firstName ?? 'W').charAt(0).toUpperCase();

  const items: SidebarItem[] = NAV_ITEMS.map((item) => ({
    key: item.key,
    label: item.label,
    icon: item.icon,
    onPress: () => router.push(`/coiffeur/${item.key}` as never),
    active: item.key === active,
    badge: computeBadge(item.key, unreadCount, overdueCount),
  }));

  const user: SidebarUser = {
    name: `${profile.firstName ?? 'Willo'}${profile.lastName ? ` ${profile.lastName.charAt(0)}.` : ''}`,
    subtitle: profile.role,
    avatarLetter,
    avatarUrl: profile.photoUrl ?? null,
  };

  const footerSlot = <SupportBlock onOpen={() => setSupportVisible(true)} />;

  return (
    <View style={styles.root}>
      <WilloSidebar
        items={items}
        user={user}
        collapsed={collapsed}
        onToggleCollapse={toggle}
        footerSlot={footerSlot}
        collapseLabel="Réduire la barre"
      />
      <View style={styles.content}>{children}</View>
      <SupportModal visible={supportVisible} onClose={() => setSupportVisible(false)} />
    </View>
  );
}

function computeBadge(
  key: CoiffeurRoute,
  unreadCount: number,
  overdueCount: number,
): number | string | null {
  if (key === 'notifications' && unreadCount > 0) return unreadCount;
  if (key === 'dashboard' && overdueCount > 0) return `À TRAITER (${overdueCount})`;
  return null;
}

function SupportBlock({ onOpen }: { onOpen: () => void }) {
  return (
    <LinearGradient
      colors={[CC.gold, CC.goldDark]}
      start={{ x: 0, y: 0 }}
      end={{ x: 1, y: 1 }}
      style={styles.helpBlock}
    >
      <View style={styles.helpIconCircle}>
        <HelpIcon />
      </View>
      <Text style={styles.helpTitle}>Besoin d&apos;aide ?</Text>
      <Text style={styles.helpText}>Notre équipe répond en moins de 2h, du mardi au samedi.</Text>
      <TouchableOpacity style={styles.helpBtn} onPress={onOpen} activeOpacity={0.85}>
        <Text style={styles.helpBtnText}>Contacter le support</Text>
      </TouchableOpacity>
    </LinearGradient>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    flexDirection: 'row',
    backgroundColor: CC.cream,
  },
  content: {
    flex: 1,
    minWidth: 0,
  },
  helpBlock: {
    borderRadius: 14,
    padding: 14,
  },
  helpIconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.25)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  helpTitle: {
    color: CC.white,
    fontWeight: '700',
    fontSize: 13,
    marginBottom: 4,
  },
  helpText: {
    color: 'rgba(255,255,255,0.85)',
    fontSize: 11,
    lineHeight: 16,
    marginBottom: 10,
  },
  helpBtn: {
    backgroundColor: CC.white,
    borderRadius: 100,
    paddingVertical: 8,
    alignItems: 'center',
  },
  helpBtnText: {
    fontSize: 12,
    fontWeight: '600',
    color: CC.goldDark,
  },
});
