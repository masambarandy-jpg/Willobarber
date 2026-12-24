import { Tabs, useSegments } from 'expo-router';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Svg, { Path, Circle, Rect, Line, Polyline } from 'react-native-svg';
import { useIsTablet } from '@/components/client/useIsTablet';
import ClientIPadLayout, { ClientRoute } from '@/components/client/ClientIPadLayout';
import { useLanguage } from '@/contexts/LanguageContext';
import { StarIcon } from '@/components/coiffeur/Icons';

const GOLD     = '#C9A84C';
const INACTIVE = '#9A9490';
// Au-delà, les 5 onglets restent groupés au centre au lieu de s'étaler
const TAB_BAR_MAX_W = 600;

const SEGMENT_TO_ROUTE: Record<string, ClientRoute> = {
  catalogue: 'catalogue',
  book: 'book',
  reservations: 'space',
  profile: 'profile',
  club: 'club',
};

export default function TabsLayout() {
  const isTablet = useIsTablet();
  const { t } = useLanguage();
  const { width } = useWindowDimensions();
  const sideGutter = Math.max(0, (width - TAB_BAR_MAX_W) / 2);
  const segments = useSegments();
  const lastSegment = segments[segments.length - 1];
  const active: ClientRoute = SEGMENT_TO_ROUTE[lastSegment as string] ?? 'home';

  const tabs = (
    <Tabs
      screenOptions={{
        headerShown: false,
        tabBarStyle: isTablet
          ? { display: 'none' }
          : [styles.bar, sideGutter > 0 && { paddingHorizontal: sideGutter }],
        tabBarShowLabel: true,
        tabBarActiveTintColor: GOLD,
        tabBarInactiveTintColor: INACTIVE,
        // Toujours sous l'icône, même entre 600 et 767px où React Navigation
        // passerait sinon en mode « beside-icon »
        tabBarLabelPosition: 'below-icon',
        // numberOfLines / adjustsFontSizeToFit sont des props de Text, pas de
        // style : d'où un label rendu à la main plutôt que tabBarLabelStyle
        tabBarLabel: ({ color, children }) => (
          <Text
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.8}
            style={[styles.label, { color }]}
          >
            {children}
          </Text>
        ),
        tabBarItemStyle: styles.item,
        tabBarIconStyle: styles.icon,
      }}
    >
      <Tabs.Screen
        name="index"
        options={{
          title: t('nav.home'),
          tabBarIcon: ({ color }) => (
            <View style={{ width: 24, height: 24 }}>
              <Svg width="22" height="22" viewBox="0 0 24 24"
                   fill="none" stroke={color} strokeWidth="1"
                   strokeLinecap="round" strokeLinejoin="round">
                <Path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>
                <Polyline points="9 22 9 12 15 12 15 22"/>
              </Svg>
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="catalogue"
        options={{
          title: t('nav.services'),
          tabBarIcon: ({ color }) => (
            <View style={{ width: 24, height: 24 }}>
              <Svg width="22" height="22" viewBox="0 0 24 24"
                   fill="none" stroke={color} strokeWidth="1"
                   strokeLinecap="round" strokeLinejoin="round">
                <Circle cx="6" cy="6" r="3"/>
                <Circle cx="6" cy="18" r="3"/>
                <Line x1="20" y1="4" x2="8.12" y2="15.88"/>
                <Line x1="14.47" y1="14.48" x2="20" y2="20"/>
                <Line x1="8.12" y1="8.12" x2="12" y2="12"/>
              </Svg>
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="book"
        options={{
          title: t('nav.book'),
          tabBarIcon: ({ color }) => (
            <View style={{ width: 24, height: 24 }}>
              <Svg width="22" height="22" viewBox="0 0 24 24"
                   fill="none" stroke={color} strokeWidth="1"
                   strokeLinecap="round" strokeLinejoin="round">
                <Rect x="3" y="4" width="18" height="18" rx="2" ry="2"/>
                <Line x1="16" y1="2" x2="16" y2="6"/>
                <Line x1="8" y1="2" x2="8" y2="6"/>
                <Line x1="3" y1="10" x2="21" y2="10"/>
                <Line x1="12" y1="14" x2="12" y2="18"/>
                <Line x1="10" y1="16" x2="14" y2="16"/>
              </Svg>
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="reservations"
        options={{
          // Libellé court : « Mon espace » ne tient pas sur 5 onglets à 320–390px
          title: t('nav.mySpaceShort'),
          tabBarIcon: ({ color }) => (
            <View style={{ width: 24, height: 24 }}>
              <Svg width="22" height="22" viewBox="0 0 24 24"
                   fill="none" stroke={color} strokeWidth="1"
                   strokeLinecap="round" strokeLinejoin="round">
                <Rect x="3" y="3" width="7" height="7"/>
                <Rect x="14" y="3" width="7" height="7"/>
                <Rect x="14" y="14" width="7" height="7"/>
                <Rect x="3" y="14" width="7" height="7"/>
              </Svg>
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="club"
        options={{
          title: t('nav.club'),
          tabBarIcon: ({ color }) => (
            <View style={{ width: 24, height: 24, alignItems: 'center', justifyContent: 'center' }}>
              <StarIcon color={color} size={22} filled={false} />
            </View>
          ),
        }}
      />
      <Tabs.Screen
        name="equipe"
        options={{
          href: null,
        }}
      />
      <Tabs.Screen
        name="notifications"
        options={{
          href: null,
        }}
      />
      {/*
        Profil reste accessible via route directe /profile (sidebar iPad, greeting
        "Bonjour …" dans Mon espace, avatar header Accueil), mais retiré du tab bar
        GSM pour laisser la place à Club sans dépasser 5 onglets.
      */}
      <Tabs.Screen
        name="profile"
        options={{
          href: null,
        }}
      />
    </Tabs>
  );

  if (!isTablet) return tabs;

  return <ClientIPadLayout active={active}>{tabs}</ClientIPadLayout>;
}

const styles = StyleSheet.create({
  bar: {
    backgroundColor: '#0D0C0A',
    borderTopWidth: 0,
    height: 90,
    paddingBottom: 16,
    paddingTop: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: -2 },
    shadowOpacity: 0.3,
    shadowRadius: 8,
    elevation: 10,
  },
  item: {
    paddingHorizontal: 2,
  },
  icon: {
    marginBottom: 4,
  },
  label: {
    fontSize: 11,
    fontWeight: '500',
    marginTop: 2,
    textAlign: 'center',
  },
});
