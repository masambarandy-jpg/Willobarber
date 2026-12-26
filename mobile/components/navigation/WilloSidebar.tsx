/**
 * Sidebar rétractable partagée app client + dashboard barbier (chantier #11).
 *
 * Rend en iPad / web uniquement — sur GSM les deux _layout.tsx bypassent ce
 * composant via useIsTablet (voir mobile/app/(tabs)/_layout.tsx et
 * mobile/app/coiffeur/_layout.tsx). Le polish visuel colle au niveau de
 * `app/club.tsx` et `components/willo/WilloFab.tsx` (dark luxury #0E0E0E /
 * #121212, gold #D4AF37, serif italic pour le logo, bande active 2px gold à
 * gauche, transitions 220ms).
 */
import React, { useEffect, useMemo, useRef } from 'react';
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import Svg, { Circle, RadialGradient, Stop } from 'react-native-svg';
import { Fonts } from '@/constants';
import { PanelLeftCloseIcon, PanelLeftOpenIcon } from '@/components/coiffeur/Icons';

const COLLAPSE_DURATION_MS = 250;
const ICON_CROSSFADE_MS = 180;

export const SIDEBAR_WIDTH_EXPANDED = 280;
export const SIDEBAR_WIDTH_COLLAPSED = 60;

const COLORS = {
  background: '#0E0E0E',
  surface: '#121212',
  card: '#1A1A1A',
  border: '#2E2E2E',
  gold: '#D4AF37',
  goldDeep: '#8B6914',
  textPrimary: '#FFFFFF',
  textMuted: 'rgba(255,255,255,0.65)',
  textFaint: 'rgba(255,255,255,0.5)',
  hoverWeb: 'rgba(255,255,255,0.03)',
};

export type SidebarItem = {
  key: string;
  label: string;
  icon: (color: string) => React.ReactNode;
  onPress: () => void;
  active?: boolean;
  /** Valeur numérique (badge pastille) ou chaîne courte (chip plein). 0 ou null = pas de badge. */
  badge?: number | string | null;
};

export type SidebarUser = {
  name: string;
  subtitle?: string;
  avatarUrl?: string | null;
  /** Lettre d'initiale affichée quand pas de photo. 'W' par défaut. */
  avatarLetter?: string;
};

type Props = {
  items: SidebarItem[];
  user?: SidebarUser | null;
  collapsed: boolean;
  onToggleCollapse: () => void;
  headerTitle?: string;
  /** Slot optionnel placé juste au-dessus du bouton collapse (promo RDV client, bloc support coiffeur). */
  footerSlot?: React.ReactNode;
  collapseLabel?: string;
  /** Rend le bloc utilisateur (avatar + nom) tappable — câblé sur la page Profil côté client. */
  onUserPress?: () => void;
};

export default function WilloSidebar({
  items,
  user,
  collapsed,
  onToggleCollapse,
  headerTitle = 'WilloBarber',
  footerSlot,
  collapseLabel = 'Réduire la barre',
  onUserPress,
}: Props) {
  const widthAnim = useRef(
    new Animated.Value(collapsed ? SIDEBAR_WIDTH_COLLAPSED : SIDEBAR_WIDTH_EXPANDED),
  ).current;
  // Opacité des labels (titres d'items, brand name, user name/subtitle, label
  // du bouton). Fade progressif synchronisé avec la transition de width pour
  // éviter le pop sec du précédent `!collapsed && …`.
  const labelOpacity = useRef(new Animated.Value(collapsed ? 0 : 1)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(widthAnim, {
        toValue: collapsed ? SIDEBAR_WIDTH_COLLAPSED : SIDEBAR_WIDTH_EXPANDED,
        duration: COLLAPSE_DURATION_MS,
        easing: Easing.out(Easing.cubic),
        // Width ne supporte pas le native driver.
        useNativeDriver: false,
      }),
      Animated.timing(labelOpacity, {
        toValue: collapsed ? 0 : 1,
        duration: COLLAPSE_DURATION_MS,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }),
    ]).start();
  }, [collapsed, widthAnim, labelOpacity]);

  const scrollbarStyle = useMemo(() => (Platform.OS === 'web' ? webScrollbarStyle : undefined), []);

  return (
    <Animated.View style={[styles.sidebar, { width: widthAnim }]} testID="willo-sidebar">
      <ScrollView
        style={[styles.scroll, scrollbarStyle]}
        contentContainerStyle={[styles.scrollContent, collapsed && styles.scrollContentCollapsed]}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
      >
        <Header
          collapsed={collapsed}
          title={headerTitle}
          labelOpacity={labelOpacity}
          onToggleCollapse={onToggleCollapse}
          collapseLabel={collapseLabel}
        />

        <View style={[styles.nav, collapsed && styles.navCollapsed]}>
          {items.map((item) => (
            <SidebarRow
              key={item.key}
              item={item}
              collapsed={collapsed}
              labelOpacity={labelOpacity}
            />
          ))}
        </View>

        {footerSlot && !collapsed && (
          <Animated.View style={[styles.footerSlot, { opacity: labelOpacity }]}>
            {footerSlot}
          </Animated.View>
        )}
      </ScrollView>

      {user && (
        <UserBlock
          user={user}
          collapsed={collapsed}
          labelOpacity={labelOpacity}
          onPress={onUserPress}
        />
      )}
    </Animated.View>
  );
}

function Header({
  collapsed,
  title,
  labelOpacity,
  onToggleCollapse,
  collapseLabel,
}: {
  collapsed: boolean;
  title: string;
  labelOpacity: Animated.Value;
  onToggleCollapse: () => void;
  collapseLabel: string;
}) {
  // En mode étendu, le toggle vit en top-right du header, et le logo n'est pas
  // interactif (évite les double-cibles). En mode réduit, le toggle disparaît
  // au profit d'un tap direct sur le logo `{w}` qui ré-ouvre la sidebar.
  const logoContent = <Text style={styles.headerLogo}>{'{w}'}</Text>;
  const logo = collapsed ? (
    <Pressable
      onPress={onToggleCollapse}
      style={({ pressed }) => (pressed ? styles.logoPressed : undefined)}
      hitSlop={6}
      testID="willo-sidebar-logo"
      accessibilityRole="button"
      accessibilityLabel={collapseLabel}
      accessibilityState={{ expanded: false }}
    >
      {logoContent}
    </Pressable>
  ) : (
    logoContent
  );

  return (
    <View style={[styles.header, collapsed && styles.headerCollapsed]}>
      {logo}
      {!collapsed && (
        <Animated.Text
          style={[styles.headerTitle, { opacity: labelOpacity }]}
          numberOfLines={1}
        >
          {title}
        </Animated.Text>
      )}
      {!collapsed && (
        <View style={styles.headerToggleWrap}>
          <CollapseButton
            collapsed={collapsed}
            onPress={onToggleCollapse}
            label={collapseLabel}
          />
        </View>
      )}
    </View>
  );
}

function UserBlock({
  user,
  collapsed,
  labelOpacity,
  onPress,
}: {
  user: SidebarUser;
  collapsed: boolean;
  labelOpacity: Animated.Value;
  onPress?: () => void;
}) {
  const letter = (user.avatarLetter ?? user.name?.charAt(0) ?? 'W').toUpperCase();
  const content = (
    <View style={[styles.userBlock, collapsed && styles.userBlockCollapsed]}>
      <UserAvatar letter={letter} size={collapsed ? 36 : 38} />
      {!collapsed && (
        <Animated.View style={[styles.userText, { opacity: labelOpacity }]}>
          <Text style={styles.userName} numberOfLines={1}>
            {user.name}
          </Text>
          {user.subtitle ? (
            <Text style={styles.userSubtitle} numberOfLines={1}>
              {user.subtitle}
            </Text>
          ) : null}
        </Animated.View>
      )}
    </View>
  );
  if (!onPress) return content;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => (pressed ? styles.userBlockPressed : undefined)}
      testID="willo-sidebar-user"
      accessibilityRole="button"
      accessibilityLabel={user.name}
    >
      {content}
    </Pressable>
  );
}

function UserAvatar({ letter, size }: { letter: string; size: number }) {
  // Même recette que WilloFab : dégradé radial doré en fond de l'initiale.
  const half = size / 2;
  return (
    <View style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <RadialGradient id="willoSidebarAvatar" cx="38%" cy="32%" r="75%" fx="38%" fy="32%">
          <Stop offset="0" stopColor="#F2D37E" />
          <Stop offset="0.6" stopColor={COLORS.gold} />
          <Stop offset="1" stopColor={COLORS.goldDeep} />
        </RadialGradient>
        <Circle cx={half} cy={half} r={half - 1} fill="url(#willoSidebarAvatar)" />
      </Svg>
      <View style={[StyleSheet.absoluteFill, styles.avatarLetterWrapper]}>
        <Text style={[styles.avatarLetter, { fontSize: size * 0.42 }]}>{letter}</Text>
      </View>
    </View>
  );
}

function SidebarRow({
  item,
  collapsed,
  labelOpacity,
}: {
  item: SidebarItem;
  collapsed: boolean;
  labelOpacity: Animated.Value;
}) {
  const [hovered, setHovered] = React.useState(false);
  const iconColor = item.active ? COLORS.gold : COLORS.textMuted;
  const content = (
    <View style={[styles.row, collapsed && styles.rowCollapsed]}>
      {item.active && <View style={styles.activeStripe} />}
      <View
        style={[
          styles.rowInner,
          item.active && styles.rowInnerActive,
          !collapsed && hovered && Platform.OS === 'web' && styles.rowHover,
          collapsed && styles.rowInnerCollapsed,
        ]}
      >
        <View style={styles.rowIcon}>{item.icon(iconColor)}</View>
        {!collapsed && (
          <Animated.Text
            style={[
              styles.rowLabel,
              item.active && styles.rowLabelActive,
              { opacity: labelOpacity },
            ]}
            numberOfLines={1}
          >
            {item.label}
          </Animated.Text>
        )}
        {!collapsed && (
          <Animated.View style={{ opacity: labelOpacity }}>
            <RowBadge value={item.badge} />
          </Animated.View>
        )}
      </View>
      {collapsed && <CollapsedBadge value={item.badge} />}
    </View>
  );
  return (
    <Pressable
      onPress={item.onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={({ pressed }) => [styles.rowPressable, pressed && styles.rowPressed]}
      testID={`willo-sidebar-row-${item.key}`}
      accessibilityRole="button"
      accessibilityLabel={item.label}
      accessibilityState={{ selected: !!item.active }}
    >
      {content}
    </Pressable>
  );
}

function RowBadge({ value }: { value: SidebarItem['badge'] }) {
  if (!value) return null;
  const isString = typeof value === 'string';
  return (
    <View
      style={[styles.badge, isString ? styles.badgeChip : styles.badgeDot]}
      testID="willo-sidebar-badge"
    >
      <Text style={styles.badgeText}>{String(value)}</Text>
    </View>
  );
}

function CollapsedBadge({ value }: { value: SidebarItem['badge'] }) {
  if (!value) return null;
  return (
    <View style={styles.badgeCollapsed} testID="willo-sidebar-badge-collapsed">
      <Text style={styles.badgeText}>{String(value)}</Text>
    </View>
  );
}

function CollapseButton({
  collapsed,
  onPress,
  label,
}: {
  collapsed: boolean;
  onPress: () => void;
  label: string;
}) {
  // Crossfade (A4, option 2) : au basculement, l'icône « close » (expanded ->
  // tap pour fermer) laisse place à « open » (collapsed -> tap pour rouvrir),
  // en 180 ms, synchro avec le début de la transition de width (250 ms) pour
  // que l'oeil perçoive un seul mouvement cohérent plutôt qu'un swap sec.
  const openOpacity = useRef(new Animated.Value(collapsed ? 1 : 0)).current;
  const closeOpacity = useRef(new Animated.Value(collapsed ? 0 : 1)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(openOpacity, {
        toValue: collapsed ? 1 : 0,
        duration: ICON_CROSSFADE_MS,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(closeOpacity, {
        toValue: collapsed ? 0 : 1,
        duration: ICON_CROSSFADE_MS,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
    ]).start();
  }, [collapsed, openOpacity, closeOpacity]);

  return (
    <TouchableOpacity
      onPress={onPress}
      style={styles.toggleBtn}
      activeOpacity={0.75}
      hitSlop={6}
      testID="willo-sidebar-collapse"
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: !collapsed }}
    >
      <View style={styles.toggleIconStack}>
        <Animated.View
          style={[StyleSheet.absoluteFill, styles.toggleIconLayer, { opacity: closeOpacity }]}
          testID="willo-sidebar-toggle-icon-close"
        >
          <PanelLeftCloseIcon color={COLORS.textMuted} size={18} />
        </Animated.View>
        <Animated.View
          style={[StyleSheet.absoluteFill, styles.toggleIconLayer, { opacity: openOpacity }]}
          testID="willo-sidebar-toggle-icon-open"
        >
          <PanelLeftOpenIcon color={COLORS.textMuted} size={18} />
        </Animated.View>
      </View>
    </TouchableOpacity>
  );
}

// Scrollbar fine (6 px) pour le web — sur mobile/natif, on garde le comportement
// par défaut, c'est le `showsVerticalScrollIndicator={false}` qui masque la
// barre système.
const webScrollbarStyle =
  Platform.OS === 'web'
    ? ({
        scrollbarWidth: 'thin',
        scrollbarColor: `${COLORS.border} transparent`,
      } as unknown as Record<string, unknown>)
    : undefined;

const styles = StyleSheet.create({
  sidebar: {
    height: '100%',
    backgroundColor: COLORS.background,
    borderRightWidth: 1,
    borderRightColor: COLORS.border,
    flexShrink: 0,
    overflow: 'hidden',
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingTop: 32,
    paddingHorizontal: 16,
    paddingBottom: 16,
  },
  scrollContentCollapsed: {
    paddingHorizontal: 8,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 24,
    paddingHorizontal: 4,
  },
  headerCollapsed: {
    justifyContent: 'center',
    paddingHorizontal: 0,
  },
  headerToggleWrap: {
    marginLeft: 'auto',
  },
  headerLogo: {
    fontFamily: Fonts.bold,
    fontSize: 22,
    color: COLORS.gold,
    fontWeight: '700',
    fontStyle: 'italic',
  },
  logoPressed: {
    opacity: 0.6,
  },
  headerTitle: {
    fontFamily: Fonts.semiBoldItalic,
    fontStyle: 'italic',
    fontSize: 18,
    color: COLORS.textPrimary,
    fontWeight: '600',
  },
  userBlock: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 14,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  userBlockCollapsed: {
    flexDirection: 'column',
    gap: 0,
    paddingHorizontal: 0,
    paddingVertical: 12,
    alignItems: 'center',
  },
  userBlockPressed: {
    opacity: 0.75,
  },
  userText: {
    flex: 1,
    minWidth: 0,
  },
  userName: {
    color: COLORS.textPrimary,
    fontWeight: '700',
    fontSize: 14,
  },
  userSubtitle: {
    color: COLORS.textFaint,
    fontSize: 12,
    marginTop: 2,
  },
  avatarLetterWrapper: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarLetter: {
    fontFamily: Fonts.bold,
    color: '#1A1208',
    fontWeight: '700',
  },
  nav: {
    gap: 2,
  },
  navCollapsed: {
    gap: 6,
  },
  rowPressable: {
    borderRadius: 11,
  },
  rowPressed: {
    opacity: 0.7,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'stretch',
    position: 'relative',
  },
  rowCollapsed: {
    justifyContent: 'center',
  },
  rowInner: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: 11,
  },
  rowInnerCollapsed: {
    flex: 0,
    width: 44,
    height: 44,
    paddingVertical: 0,
    paddingHorizontal: 0,
    justifyContent: 'center',
  },
  rowInnerActive: {
    backgroundColor: 'rgba(212,175,55,0.10)',
  },
  rowHover: {
    backgroundColor: COLORS.hoverWeb,
  },
  activeStripe: {
    position: 'absolute',
    left: 0,
    top: 6,
    bottom: 6,
    width: 2,
    borderRadius: 2,
    backgroundColor: COLORS.gold,
    zIndex: 2,
  },
  rowIcon: {
    width: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  rowLabel: {
    flex: 1,
    fontSize: 14,
    fontWeight: '500',
    color: COLORS.textMuted,
  },
  rowLabelActive: {
    color: COLORS.gold,
    fontWeight: '600',
  },
  badge: {
    minWidth: 20,
    height: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeDot: {
    paddingHorizontal: 6,
    borderRadius: 100,
    backgroundColor: COLORS.gold,
  },
  badgeChip: {
    paddingHorizontal: 8,
    borderRadius: 6,
    backgroundColor: COLORS.gold,
  },
  badgeText: {
    fontSize: 11,
    fontWeight: '700',
    color: '#1A1208',
    fontFamily: Fonts.bold,
  },
  badgeCollapsed: {
    position: 'absolute',
    top: -2,
    right: -2,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 5,
    borderRadius: 100,
    backgroundColor: COLORS.gold,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: COLORS.background,
  },
  footerSlot: {
    paddingHorizontal: 12,
    paddingBottom: 8,
  },
  toggleBtn: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: COLORS.surface,
  },
  toggleIconStack: {
    width: 18,
    height: 18,
  },
  toggleIconLayer: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
