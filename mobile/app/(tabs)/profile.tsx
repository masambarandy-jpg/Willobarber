import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  Image,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableNativeFeedback,
  TouchableOpacity,
  View,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect, useRouter } from 'expo-router';
import { useAuth } from '@/hooks/useAuth';
import { useAuthModal } from '@/contexts/AuthModalContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { authApi, paymentMethodsApi, recommendationsApi } from '@/services/api';
import { formatSavedCard } from '@/components/booking/Step4Payment';
import type { SavedPaymentMethod } from '@/types';
import { Fonts } from '@/constants';
import { useIsTablet } from '@/components/client/useIsTablet';
import { LegalModal } from '@/components/LegalModal';
import { AvatarPicker, AvatarPickerAsset } from '@/components/AvatarPicker';
import { WILLO_FAB_SAFE_AREA, WilloFab } from '@/components/willo/WilloFab';
import { useScrollDirection } from '@/hooks/useScrollDirection';


function LoadingDots() {
  const [count, setCount] = useState(1);
  const { t } = useLanguage();

  useEffect(() => {
    const id = setInterval(() => setCount((c) => (c % 3) + 1), 450);
    return () => clearInterval(id);
  }, []);

  return <Text style={styles.aiLoadingText}>{t('profile.aiLoadingPrefix')}{'.'.repeat(count)}</Text>;
}


function Avatar({ initial, size = 72, uri }: { initial: string; size?: number; uri?: string | null }) {
  if (uri) {
    return (
      <Image
        source={{ uri }}
        style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}
      />
    );
  }
  return (
    <View style={[styles.avatar, { width: size, height: size, borderRadius: size / 2 }]}>
      <Text style={[styles.avatarText, { fontSize: size * 0.4 }]}>{initial}</Text>
    </View>
  );
}

function SectionTitle({ label }: { label: string }) {
  return <Text style={styles.sectionTitle}>{label}</Text>;
}

function SettingRow({ icon, label, value, onPress, rightElement, destructive }: {
  icon?: string;
  label: string;
  value?: string;
  onPress?: () => void;
  rightElement?: React.ReactNode;
  destructive?: boolean;
}) {
  return (
    <Pressable style={({ pressed }) => [styles.settingRow, pressed && onPress && { opacity: 0.7 }]} onPress={onPress} disabled={!onPress && !rightElement}>
      {icon && <Text style={styles.settingIcon}>{icon}</Text>}
      <View style={styles.settingContent}>
        <Text style={[styles.settingLabel, destructive && { color: '#C0392B' }]}>{label}</Text>
        {value && <Text style={styles.settingValue}>{value}</Text>}
      </View>
      {rightElement ?? (onPress && <Text style={styles.settingArrow}>›</Text>)}
    </Pressable>
  );
}

function ModalField({ label, value, onChangeText, placeholder, secureTextEntry, keyboardType }: {
  label: string;
  value: string;
  onChangeText: (t: string) => void;
  placeholder?: string;
  secureTextEntry?: boolean;
  keyboardType?: 'phone-pad' | 'email-address';
}) {
  return (
    <View style={styles.mfWrap}>
      <Text style={styles.mfLabel}>{label}</Text>
      <TextInput
        style={styles.mfInput}
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor="rgba(255,255,255,0.3)"
        secureTextEntry={secureTextEntry}
        keyboardType={keyboardType}
        autoCapitalize="none"
      />
    </View>
  );
}

export default function ProfileScreen() {
  const { user, isAuthenticated, logout, deleteAccount, refreshUser } = useAuth();
  const { showLoginModal } = useAuthModal();
  const { t } = useLanguage();
  const router = useRouter();
  const isTablet = useIsTablet();
  const willoFab = useScrollDirection();
  const [editModal, setEditModal] = useState(false);
  const [pwModal, setPwModal] = useState(false);
  const [legalModal, setLegalModal] = useState<'terms' | 'privacy' | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);
  const [deletingAccount, setDeletingAccount] = useState(false);
  const [saving, setSaving] = useState(false);

  const [firstName, setFirstName] = useState(user?.first_name ?? '');
  const [lastName, setLastName] = useState(user?.last_name ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [aiRec, setAiRec] = useState(user?.ai_recommendations ?? true);
  // Modale « Modifier ma photo » : choix via AvatarPicker, upload au tap sur
  // « Enregistrer ». Le serveur délivre le nouveau user en réponse, qu'on
  // propage via `refreshUser()`.
  const [photoModal, setPhotoModal] = useState(false);
  const [photoAsset, setPhotoAsset] = useState<AvatarPickerAsset | null>(null);
  const [photoUploading, setPhotoUploading] = useState(false);

  const [aiLoading, setAiLoading] = useState(false);
  const [aiText, setAiText] = useState<string | null>(null);
  const [aiGeneratedAt, setAiGeneratedAt] = useState<string | null>(null);
  // null tant que /recommendations/ n'a pas répondu : pas de message « < 3 RDV »
  // affiché par erreur pendant le chargement.
  const [visitsCount, setVisitsCount] = useState<number | null>(null);
  const [showAiCard, setShowAiCard] = useState(false);
  const aiCardOpacity = useRef(new Animated.Value(0)).current;
  const aiPatchRef = useRef<Promise<void> | null>(null);

  useEffect(() => {
    if (!isAuthenticated || !aiRec) {
      setAiText(null);
      setShowAiCard(false);
      aiCardOpacity.setValue(0);
      return;
    }
    let cancelled = false;
    let hideTimer: ReturnType<typeof setTimeout> | undefined;
    const pendingPatch = aiPatchRef.current;

    setAiLoading(true);
    setShowAiCard(false);
    aiCardOpacity.setValue(0);

    const reveal = (text: string | null) => {
      if (cancelled) return;
      setAiText(text);
      setAiGeneratedAt(new Date().toLocaleTimeString('fr-BE', { hour: '2-digit', minute: '2-digit' }));
      if (!text) return;
      setShowAiCard(true);
      Animated.timing(aiCardOpacity, { toValue: 1, duration: 400, useNativeDriver: true }).start();
      hideTimer = setTimeout(() => {
        Animated.timing(aiCardOpacity, { toValue: 0, duration: 300, useNativeDriver: true }).start(() => {
          if (!cancelled) {
            setShowAiCard(false);
            setAiText(null);
          }
        });
      }, 8000);
    };

    (async () => {
      if (pendingPatch) {
        await pendingPatch;
        if (aiPatchRef.current === pendingPatch) aiPatchRef.current = null;
      }
      if (cancelled) return;

      const startTime = Date.now();
      try {
        const data = await recommendationsApi.get();
        const elapsed = Date.now() - startTime;
        await new Promise((r) => setTimeout(r, Math.max(0, 1500 - elapsed)));
        if (cancelled) return;
        setAiLoading(false);
        setVisitsCount(data.habits.visits_count);
        reveal(data.type !== 'none' ? data.message : null);
      } catch {
        const elapsed = Date.now() - startTime;
        await new Promise((r) => setTimeout(r, Math.max(0, 1500 - elapsed)));
        if (cancelled) return;
        setAiLoading(false);
        reveal(null);
      }
    })();

    return () => {
      cancelled = true;
      clearTimeout(hideTimer);
    };
  }, [isAuthenticated, aiRec]);

  // Cartes mémorisées chez Stripe — rechargées à chaque retour sur l'onglet
  // (une carte a pu être enregistrée par un paiement entre-temps).
  const [savedCards, setSavedCards] = useState<SavedPaymentMethod[]>([]);
  const [removingCardId, setRemovingCardId] = useState<string | null>(null);

  useFocusEffect(
    useCallback(() => {
      if (!isAuthenticated) {
        setSavedCards([]);
        return;
      }
      paymentMethodsApi.list().then(setSavedCards).catch(() => {});
    }, [isAuthenticated])
  );

  const removeCard = async (card: SavedPaymentMethod) => {
    setRemovingCardId(card.id);
    try {
      await paymentMethodsApi.remove(card.id);
      setSavedCards((prev) => prev.filter((c) => c.id !== card.id));
    } catch {
      Alert.alert(t('common.error'), 'Impossible de supprimer cette carte pour le moment.');
    } finally {
      setRemovingCardId(null);
    }
  };

  const confirmRemoveCard = (card: SavedPaymentMethod) => {
    const message = `Supprimer la carte ${formatSavedCard(card, 'exp')} ?`;
    if (Platform.OS === 'web') {
      if (window.confirm(message)) removeCard(card);
      return;
    }
    Alert.alert('Supprimer la carte', message, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: 'Supprimer', style: 'destructive', onPress: () => removeCard(card) },
    ]);
  };

  const [oldPw, setOldPw] = useState('');
  const [newPw, setNewPw] = useState('');
  const [newPw2, setNewPw2] = useState('');

  useEffect(() => {
    if (user) {
      setFirstName(user.first_name ?? '');
      setLastName(user.last_name ?? '');
      setPhone(user.phone ?? '');
      setAiRec(user.ai_recommendations ?? true);
    }
  }, [user]);

  if (!isAuthenticated || !user) {
    return (
      <View style={[styles.root, { alignItems: 'center', justifyContent: 'center', padding: 28 }]}>
        <Text style={{ fontFamily: Fonts.bold, fontSize: 28, fontWeight: '700', color: '#fff', marginBottom: 10, textAlign: 'center' }}>
          {t('profile.notAuth.title')}
        </Text>
        <Text style={{ fontSize: 15, color: 'rgba(255,255,255,0.5)', textAlign: 'center', marginBottom: 32, lineHeight: 22 }}>
          {t('profile.notAuth.sub')}
        </Text>
        <TouchableOpacity
          style={{ backgroundColor: '#C9A84C', borderRadius: 100, paddingVertical: 15, paddingHorizontal: 40 }}
          onPress={() => showLoginModal(undefined, t('profile.notAuth.loginPrompt'))}
          activeOpacity={0.85}
        >
          <Text style={{ color: '#1A1208', fontWeight: '700', fontSize: 15 }}>{t('common.login')}</Text>
        </TouchableOpacity>

        {/* Pas de scroll ici : bulle toujours visible */}
        <WilloFab />
      </View>
    );
  }

  const nameParts = [user.first_name, user.last_name].filter(Boolean);
  const fullName = nameParts.length > 0 ? nameParts.join(' ') : (user.username || user.email || '');
  const initial = (user.first_name?.[0] ?? user.username?.[0] ?? 'U').toUpperCase();

  const rawJoinDate = (user as any)?.date_joined ?? user?.created_at;
  const parsedJoinDate = rawJoinDate ? new Date(rawJoinDate) : null;
  const memberSince = parsedJoinDate && !isNaN(parsedJoinDate.getTime())
    ? parsedJoinDate.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' })
    : 'Juin 2025';

  const loyaltyPoints = user.loyalty_points ?? 316;
  const lateCancellations = user.late_cancellations ?? 0;

  const handleSaveProfile = async () => {
    setSaving(true);
    try {
      await authApi.updateProfile({ first_name: firstName.trim(), last_name: lastName.trim(), phone: phone.trim() || undefined, ai_recommendations: aiRec });
      await refreshUser();
      setEditModal(false);
    } catch {
      Alert.alert(t('common.error'), t('profile.saveError'));
    } finally {
      setSaving(false);
    }
  };

  const handleUploadPhoto = async () => {
    if (!photoAsset) return;
    setPhotoUploading(true);
    try {
      await authApi.uploadProfilePicture(photoAsset);
      await refreshUser();
      setPhotoAsset(null);
      setPhotoModal(false);
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      if (status === 413) {
        Alert.alert(t('common.error'), 'Image trop volumineuse (max 5 Mo).');
      } else if (status === 415) {
        Alert.alert(t('common.error'), 'Format non supporté. Utilisez JPEG ou PNG.');
      } else {
        Alert.alert(t('common.error'), t('profile.saveError'));
      }
    } finally {
      setPhotoUploading(false);
    }
  };

  const handleChangePassword = async () => {
    if (!oldPw || !newPw || !newPw2) { Alert.alert(t('common.error'), t('profile.pwModal.errorRequired')); return; }
    if (newPw !== newPw2) { Alert.alert(t('common.error'), t('profile.pwModal.errorMismatch')); return; }
    setSaving(true);
    try {
      await authApi.changePassword({ old_password: oldPw, new_password: newPw, new_password2: newPw2 });
      setPwModal(false);
      setOldPw(''); setNewPw(''); setNewPw2('');
      Alert.alert(t('profile.pwModal.success'));
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: Record<string, string[]> } })?.response?.data;
      const detail = msg ? Object.values(msg).flat().join('\n') : t('profile.pwModal.genericError');
      Alert.alert(t('common.error'), detail);
    } finally {
      setSaving(false);
    }
  };

  const performLogout = async () => {
    setLoggingOut(true);
    try {
      await logout();
      router.replace('/');
    } finally {
      setLoggingOut(false);
    }
  };

  const handleLogout = () => {
    if (Platform.OS === 'web') {
      if (window.confirm(t('profile.logoutConfirm.message'))) {
        performLogout();
      }
      return;
    }
    Alert.alert(t('profile.logoutConfirm.title'), t('profile.logoutConfirm.message'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.logout'), style: 'destructive', onPress: performLogout },
    ]);
  };

  const performDeleteAccount = async () => {
    setDeletingAccount(true);
    try {
      await deleteAccount();
      router.replace('/');
    } catch {
      Alert.alert('Erreur', 'Impossible de supprimer votre compte pour le moment. Réessayez plus tard.');
    } finally {
      setDeletingAccount(false);
    }
  };

  const handleDeleteAccount = () => {
    const message = 'Êtes-vous sûr ? Cette action est irréversible.';
    if (Platform.OS === 'web') {
      if (window.confirm(message)) performDeleteAccount();
      return;
    }
    Alert.alert('Supprimer mon compte', message, [
      { text: t('common.cancel'), style: 'cancel' },
      { text: 'Supprimer', style: 'destructive', onPress: performDeleteAccount },
    ]);
  };

  const aiBlock = (
    <>
      {aiRec && aiLoading && (
        <View style={styles.aiCard}>
          <LoadingDots />
        </View>
      )}

      {aiRec && showAiCard && aiText && (
        <Animated.View style={[styles.aiCard, { opacity: aiCardOpacity }]}>
          <Text style={styles.aiCardBadge}>{t('profile.aiCardBadge')}</Text>
          <Text style={styles.aiCardText}>{aiText}</Text>
          <TouchableOpacity
            style={styles.aiCardButton}
            onPress={() => router.push('/(tabs)/book')}
            activeOpacity={0.85}
          >
            <Text style={styles.aiCardButtonText}>{t('common.bookNow')}</Text>
          </TouchableOpacity>
          {aiGeneratedAt && <Text style={styles.aiCardTimestamp}>{aiGeneratedAt}</Text>}
        </Animated.View>
      )}
    </>
  );

  return (
    <View style={styles.root}>
      <ScrollView
        contentContainerStyle={[styles.content, isTablet && styles.contentTablet]}
        showsVerticalScrollIndicator={false}
        onScroll={willoFab.onScroll}
        scrollEventThrottle={16}
      >

        <View style={isTablet ? styles.profileRowTablet : undefined}>
          {/* Hero section */}
          <View style={[styles.hero, isTablet && styles.heroTablet]}>
            {/* Dark bg with subtle gradient */}
            <View style={styles.heroBg} />
            <Pressable
              onPress={() => { setPhotoAsset(null); setPhotoModal(true); }}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Modifier la photo de profil"
            >
              <Avatar initial={initial} size={80} uri={user.profile_picture} />
            </Pressable>
            <View style={styles.rolePill}>
              <Text style={styles.roleText}>{(user.role ?? 'client').toUpperCase()}</Text>
            </View>
            <Text style={styles.heroName}>{fullName}</Text>
            <Text style={styles.heroEmail}>{user.email}</Text>
            {user.phone && <Text style={styles.heroPhone}>{user.phone}</Text>}
          </View>

          <View style={isTablet ? styles.profileColRight : undefined}>
            {/* Stats row */}
            <View style={[styles.statsRow, isTablet && styles.statsRowTablet]}>
              <Pressable style={styles.statItem} onPress={() => router.push('/club')} hitSlop={8}>
                <Text style={styles.statNum}>{loyaltyPoints}</Text>
                <Text style={styles.statLabel}>{t('profile.stats.loyaltyPointsLine1')}{'\n'}{t('profile.stats.loyaltyPointsLine2')}</Text>
              </Pressable>
              <View style={styles.statDivider} />
              <View style={styles.statItem}>
                <Text style={[styles.statNum, lateCancellations > 0 && { color: '#C0392B' }]}>{lateCancellations}</Text>
                <Text style={styles.statLabel}>{t('profile.stats.lateCancellationsLine1')}{'\n'}{t('profile.stats.lateCancellationsLine2')}</Text>
              </View>
              <View style={styles.statDivider} />
              <View style={styles.statItem}>
                <Text style={styles.statNum}>{memberSince}</Text>
                <Text style={styles.statLabel}>{t('profile.stats.memberSinceLine1')}{'\n'}{t('profile.stats.memberSinceLine2')}</Text>
              </View>
            </View>

            {/* Account settings */}
            <View style={[styles.settingCard, isTablet && styles.settingCardTablet]}>
              <SectionTitle label={t('profile.account.title')} />
              <View style={styles.settingDivider} />
              <SettingRow icon="📷" label="Modifier ma photo" onPress={() => { setPhotoAsset(null); setPhotoModal(true); }} />
              <View style={styles.settingDivider} />
              <SettingRow icon="✏️" label={t('profile.account.editProfile')} onPress={() => { setFirstName(user.first_name); setLastName(user.last_name); setPhone(user.phone ?? ''); setAiRec(user.ai_recommendations); setEditModal(true); }} />
              <View style={styles.settingDivider} />
              <SettingRow icon="🔑" label={t('profile.account.changePassword')} onPress={() => setPwModal(true)} />
              <View style={styles.settingDivider} />
              <SettingRow
                icon="🤖"
                label={t('profile.account.aiRecommendations')}
                rightElement={
                  <Switch
                    value={aiRec}
                    onValueChange={async v => {
                      // Le PATCH démarre et sa promesse est enregistrée AVANT setAiRec(v),
                      // pour que l'effet déclenché par le changement de aiRec puisse l'attendre
                      // et ne fetch /recommendations/ qu'une fois le backend à jour.
                      const patchPromise = (async () => {
                        try {
                          await authApi.updateProfile({ ai_recommendations: v });
                          await refreshUser();
                        } catch {
                          // Sauvegarde locale (AsyncStorage) suffisante.
                        }
                      })();
                      aiPatchRef.current = patchPromise;

                      setAiRec(v);
                      await AsyncStorage.setItem('ai_recommendations', JSON.stringify(v));
                      await patchPromise;

                      if (!v) {
                        Alert.alert(t('profile.aiDisabledTitle'), t('profile.aiDisabledMsg'));
                      }
                    }}
                    trackColor={{ false: 'rgba(255,255,255,0.12)', true: 'rgba(201,168,76,0.4)' }}
                    thumbColor={aiRec ? '#C9A84C' : 'rgba(255,255,255,0.5)'}
                  />
                }
              />

              {aiRec && visitsCount !== null && visitsCount < 3 && (
                <Text style={styles.aiHint}>
                  Les suggestions personnalisées seront activées après vos 3 premiers rendez-vous. En attendant, un rappel sera envoyé si vous ne venez plus depuis 45+ jours.
                </Text>
              )}

              {!isTablet && aiBlock}
            </View>
          </View>
        </View>

        {/* Recommandations IA — pleine largeur sur iPad */}
        {isTablet && !!(aiRec && (aiLoading || (showAiCard && aiText))) && (
          <View style={styles.settingCard}>
            <SectionTitle label={t('profile.account.aiRecommendations')} />
            <View style={styles.settingDivider} />
            {aiBlock}
          </View>
        )}

        {/* Moyens de paiement (cartes Stripe mémorisées) */}
        <View style={styles.settingCard} testID="payment-methods-section">
          <SectionTitle label="Mes moyens de paiement" />
          <View style={styles.settingDivider} />
          {savedCards.length === 0 ? (
            <Text style={styles.paymentEmpty}>
              Aucune carte enregistrée. Votre carte sera mémorisée lors de votre prochain paiement.
            </Text>
          ) : (
            savedCards.map((card, i) => (
              <React.Fragment key={card.id}>
                {i > 0 && <View style={styles.settingDivider} />}
                <SettingRow
                  icon="💳"
                  label={formatSavedCard(card, 'exp')}
                  rightElement={
                    <TouchableOpacity
                      onPress={() => confirmRemoveCard(card)}
                      disabled={removingCardId === card.id}
                      hitSlop={10}
                      testID="delete-card"
                    >
                      <Text style={[styles.cardDelete, removingCardId === card.id && { opacity: 0.4 }]}>🗑️</Text>
                    </TouchableOpacity>
                  }
                />
              </React.Fragment>
            ))
          )}
        </View>

        {/* Info */}
        <View style={styles.settingCard}>
          <SectionTitle label={t('profile.info.title')} />
          <View style={styles.settingDivider} />
          {isTablet ? (
            <View style={styles.legalRowTablet}>
              <View style={{ flex: 1 }}>
                <SettingRow icon="📄" label={t('profile.info.terms')} onPress={() => setLegalModal('terms')} />
              </View>
              <View style={{ flex: 1 }}>
                <SettingRow icon="🔒" label={t('profile.info.privacy')} onPress={() => setLegalModal('privacy')} />
              </View>
            </View>
          ) : (
            <>
              <SettingRow icon="📄" label={t('profile.info.terms')} onPress={() => setLegalModal('terms')} />
              <View style={styles.settingDivider} />
              <SettingRow icon="🔒" label={t('profile.info.privacy')} onPress={() => setLegalModal('privacy')} />
            </>
          )}
          <View style={styles.settingDivider} />
          <SettingRow icon="📍" label={t('profile.info.address')} value="Rue Auguste Van Zande 78, Bruxelles" />
        </View>

        {/* Logout */}
        {Platform.OS === 'android' ? (
          <View style={[styles.logoutBtn, { overflow: 'hidden', paddingVertical: 0 }]}>
            <TouchableNativeFeedback
              onPress={handleLogout}
              disabled={loggingOut}
              background={TouchableNativeFeedback.Ripple('rgba(192,57,43,0.15)', false)}
            >
              <View style={{ paddingVertical: 15, alignItems: 'center' }}>
                <Text style={styles.logoutBtnText}>{loggingOut ? t('common.loggingOut') : t('common.logout')}</Text>
              </View>
            </TouchableNativeFeedback>
          </View>
        ) : (
          <TouchableOpacity
            style={styles.logoutBtn}
            onPress={handleLogout}
            disabled={loggingOut}
            activeOpacity={0.85}
          >
            <Text style={styles.logoutBtnText}>{loggingOut ? t('common.loggingOut') : t('common.logout')}</Text>
          </TouchableOpacity>
        )}

        {/* Delete account */}
        <TouchableOpacity
          style={[styles.deleteAccountBtn, deletingAccount && { opacity: 0.7 }]}
          onPress={handleDeleteAccount}
          disabled={deletingAccount}
          activeOpacity={0.85}
        >
          <Text style={styles.deleteAccountBtnText}>
            {deletingAccount ? 'Suppression…' : '🗑 Supprimer mon compte'}
          </Text>
        </TouchableOpacity>

        <Text style={styles.version}>WilloBarber v1.0.0 · TFE 2025-2026</Text>
      </ScrollView>

      <WilloFab hidden={willoFab.hidden} />

      {/* Edit profile modal */}
      <Modal visible={editModal} transparent animationType="slide" onRequestClose={() => setEditModal(false)}>
        <View style={[styles.overlay, isTablet && styles.overlayTablet]}>
          <View style={[styles.modal, isTablet && styles.modalTablet]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('profile.editModal.title')}</Text>
              <Pressable onPress={() => setEditModal(false)}><Text style={styles.modalClose}>✕</Text></Pressable>
            </View>
            <ScrollView showsVerticalScrollIndicator={false}>
              <ModalField label={t('profile.editModal.firstName')} value={firstName} onChangeText={setFirstName} placeholder="Jean" />
              <ModalField label={t('profile.editModal.lastName')} value={lastName} onChangeText={setLastName} placeholder="Dupont" />
              <ModalField label={t('profile.editModal.phone')} value={phone} onChangeText={setPhone} placeholder="+32 470 …" keyboardType="phone-pad" />
              <View style={styles.switchRow}>
                <Text style={styles.switchLabel}>{t('profile.editModal.aiToggleLabel')}</Text>
                <Switch value={aiRec} onValueChange={setAiRec} trackColor={{ false: 'rgba(255,255,255,0.12)', true: 'rgba(201,168,76,0.4)' }} thumbColor={aiRec ? '#C9A84C' : 'rgba(255,255,255,0.5)'} />
              </View>
              {Platform.OS === 'android' ? (
                <View style={[styles.btnPrimary, saving && { opacity: 0.7 }, { overflow: 'hidden', paddingVertical: 0 }]}>
                  <TouchableNativeFeedback onPress={handleSaveProfile} disabled={saving} background={TouchableNativeFeedback.Ripple('rgba(26,18,8,0.2)', false)}>
                    <View style={{ paddingVertical: 15, alignItems: 'center' }}>
                      <Text style={styles.btnPrimaryText}>{saving ? t('common.saving') : t('common.save')}</Text>
                    </View>
                  </TouchableNativeFeedback>
                </View>
              ) : (
                <TouchableOpacity style={[styles.btnPrimary, saving && { opacity: 0.7 }]} onPress={handleSaveProfile} disabled={saving} activeOpacity={0.85}>
                  <Text style={styles.btnPrimaryText}>{saving ? t('common.saving') : t('common.save')}</Text>
                </TouchableOpacity>
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>

      {/* Photo de profil */}
      <Modal visible={photoModal} transparent animationType="slide" onRequestClose={() => setPhotoModal(false)}>
        <View style={[styles.overlay, isTablet && styles.overlayTablet]}>
          <View style={[styles.modal, isTablet && styles.modalTablet]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>Photo de profil</Text>
              <Pressable onPress={() => setPhotoModal(false)}><Text style={styles.modalClose}>✕</Text></Pressable>
            </View>
            <View style={{ alignItems: 'center', paddingVertical: 12 }}>
              <AvatarPicker
                size={120}
                onAssetSelected={setPhotoAsset}
                helperText={photoAsset ? 'Nouvelle photo prête à être envoyée.' : 'Touchez le rond pour choisir une photo.'}
                fallbackInitial={initial}
                remoteUri={user.profile_picture}
                disabled={photoUploading}
              />
            </View>
            <TouchableOpacity
              style={[styles.btnPrimary, (!photoAsset || photoUploading) && { opacity: 0.5 }]}
              onPress={handleUploadPhoto}
              disabled={!photoAsset || photoUploading}
              activeOpacity={0.85}
            >
              <Text style={styles.btnPrimaryText}>{photoUploading ? 'Envoi…' : 'Enregistrer'}</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Change password modal */}
      <Modal visible={pwModal} transparent animationType="slide" onRequestClose={() => setPwModal(false)}>
        <View style={[styles.overlay, isTablet && styles.overlayTablet]}>
          <View style={[styles.modal, isTablet && styles.modalTablet]}>
            <View style={styles.modalHeader}>
              <Text style={styles.modalTitle}>{t('profile.pwModal.title')}</Text>
              <Pressable onPress={() => setPwModal(false)}><Text style={styles.modalClose}>✕</Text></Pressable>
            </View>
            <ModalField label={t('profile.pwModal.oldPw')} value={oldPw} onChangeText={setOldPw} placeholder="••••••••" secureTextEntry />
            <ModalField label={t('profile.pwModal.newPw')} value={newPw} onChangeText={setNewPw} placeholder="••••••••" secureTextEntry />
            <ModalField label={t('profile.pwModal.confirmPw')} value={newPw2} onChangeText={setNewPw2} placeholder="••••••••" secureTextEntry />
            {Platform.OS === 'android' ? (
              <View style={[styles.btnPrimary, saving && { opacity: 0.7 }, { overflow: 'hidden', paddingVertical: 0 }]}>
                <TouchableNativeFeedback onPress={handleChangePassword} disabled={saving} background={TouchableNativeFeedback.Ripple('rgba(26,18,8,0.2)', false)}>
                  <View style={{ paddingVertical: 15, alignItems: 'center' }}>
                    <Text style={styles.btnPrimaryText}>{saving ? t('profile.pwModal.submitting') : t('profile.pwModal.submit')}</Text>
                  </View>
                </TouchableNativeFeedback>
              </View>
            ) : (
              <TouchableOpacity style={[styles.btnPrimary, saving && { opacity: 0.7 }]} onPress={handleChangePassword} disabled={saving} activeOpacity={0.85}>
                <Text style={styles.btnPrimaryText}>{saving ? t('profile.pwModal.submitting') : t('profile.pwModal.submit')}</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      </Modal>

      {/* Legal texts modal (terms / privacy) */}
      <LegalModal
        type={legalModal}
        onClose={() => setLegalModal(null)}
        isTablet={isTablet}
        termsTitle={t('profile.info.terms')}
        privacyTitle={t('profile.info.privacy')}
        closeLabel={t('profile.legalModal.close')}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0D0C0A' },
  content: { paddingBottom: WILLO_FAB_SAFE_AREA },
  contentTablet: { maxWidth: 1100, alignSelf: 'center', width: '100%', paddingTop: 24 },

  profileRowTablet: {
    flexDirection: 'row',
    alignItems: 'stretch',
    gap: 20,
    paddingHorizontal: 22,
    marginBottom: 4,
  },
  profileColRight: { flex: 1.3 },

  // Hero
  hero: {
    alignItems: 'center',
    paddingTop: Platform.OS === 'ios' ? 60 : (StatusBar.currentHeight ?? 0) + 10,
    paddingBottom: 28,
    paddingHorizontal: 22,
    backgroundColor: '#1A1814',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.07)',
    gap: 4,
  },
  heroTablet: {
    flex: 1,
    justifyContent: 'center',
    borderRadius: 20,
    borderBottomWidth: 0,
    paddingVertical: 40,
    overflow: 'hidden',
  },
  heroBg: { ...StyleSheet.absoluteFill, backgroundColor: '#1A1814' },
  avatar: {
    backgroundColor: 'rgba(201,168,76,0.15)',
    borderWidth: 2,
    borderColor: '#C9A84C',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
    shadowColor: '#C9A84C',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.3,
    shadowRadius: 14,
    elevation: 4,
  },
  avatarText: { color: '#C9A84C', fontFamily: Fonts.semiBold, fontWeight: '600' },
  rolePill: {
    backgroundColor: 'rgba(201,168,76,0.12)',
    borderRadius: 100,
    borderWidth: 1,
    borderColor: '#C9A84C',
    paddingHorizontal: 12,
    paddingVertical: 3,
    marginBottom: 4,
  },
  roleText: { fontSize: 9.5, color: '#C9A84C', fontWeight: '700', letterSpacing: 1 },
  heroName: { fontFamily: Fonts.semiBold, fontSize: 26, fontWeight: '600', color: '#fff', textAlign: 'center' },
  heroEmail: { fontSize: 14, color: 'rgba(255,255,255,0.55)', textAlign: 'center' },
  heroPhone: { fontSize: 13, color: 'rgba(255,255,255,0.4)', textAlign: 'center' },

  // Stats
  statsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#1A1814',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255,255,255,0.07)',
    paddingVertical: 16,
    paddingHorizontal: 22,
    marginBottom: 20,
  },
  statItem: { flex: 1, alignItems: 'center' },
  statNum: { fontFamily: Fonts.bold, fontSize: 18, fontWeight: '700', color: '#fff', lineHeight: 22 },
  statLabel: { fontSize: 9.5, color: 'rgba(255,255,255,0.45)', textAlign: 'center', marginTop: 3, lineHeight: 13 },
  statDivider: { width: 1, height: 32, backgroundColor: 'rgba(255,255,255,0.08)' },
  statsRowTablet: {
    borderRadius: 16,
    borderBottomWidth: 0,
    marginHorizontal: 0,
  },

  // Settings card
  settingCard: {
    backgroundColor: '#1A1814',
    marginHorizontal: 22,
    borderRadius: 16,
    padding: 18,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.06)',
  },
  settingCardTablet: { marginHorizontal: 0 },
  legalRowTablet: { flexDirection: 'row', gap: 16 },
  sectionTitle: { fontSize: 15, fontWeight: '700', color: '#fff', marginBottom: 12 },
  settingDivider: { height: 1, backgroundColor: 'rgba(255,255,255,0.06)', marginVertical: 0 },
  settingRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 13, gap: 12 },
  settingIcon: { fontSize: 18, width: 26 },
  settingContent: { flex: 1 },
  settingLabel: { fontSize: 14.5, color: '#fff' },
  settingValue: { fontSize: 12, color: 'rgba(255,255,255,0.45)', marginTop: 1 },
  settingArrow: { fontSize: 20, color: 'rgba(255,255,255,0.35)' },

  paymentEmpty: { fontSize: 13, color: '#6B6560', lineHeight: 19, paddingVertical: 12 },
  cardDelete: { fontSize: 18 },

  // AI recommendation card
  aiCard: {
    backgroundColor: '#1A1814',
    borderWidth: 1,
    borderColor: '#C9A84C',
    borderRadius: 14,
    padding: 16,
    marginTop: 12,
  },
  aiLoadingText: { fontSize: 13.5, color: '#6B6560', fontStyle: 'italic' },
  aiHint: { fontSize: 12.5, color: '#6B6560', lineHeight: 18, paddingLeft: 38, paddingBottom: 10, marginTop: -4 },
  aiCardBadge: { fontSize: 12, fontWeight: '700', color: '#C9A84C', marginBottom: 8 },
  aiCardText: { fontSize: 13.5, color: 'rgba(255,255,255,0.8)', lineHeight: 20, marginBottom: 14 },
  aiCardButton: {
    backgroundColor: '#C9A84C',
    borderRadius: 100,
    paddingVertical: 12,
    alignItems: 'center',
  },
  aiCardButtonText: { color: '#1A1208', fontWeight: '700', fontSize: 14 },
  aiCardTimestamp: { fontSize: 11, color: '#6B6560', textAlign: 'right', marginTop: 8 },

  // Logout
  logoutBtn: {
    backgroundColor: '#FDECEA',
    borderRadius: 100,
    marginHorizontal: 22,
    paddingVertical: 15,
    alignItems: 'center',
    marginBottom: 16,
  },
  logoutBtnText: { color: '#C0392B', fontWeight: '700', fontSize: 14.5 },

  // Delete account
  deleteAccountBtn: {
    backgroundColor: '#C0392B',
    borderRadius: 100,
    marginHorizontal: 22,
    paddingVertical: 15,
    alignItems: 'center',
    marginBottom: 16,
  },
  deleteAccountBtnText: { color: '#fff', fontWeight: '700', fontSize: 14.5 },

  version: { fontSize: 11.5, color: 'rgba(255,255,255,0.3)', textAlign: 'center', marginBottom: 8 },

  // Buttons
  btnPrimary: {
    backgroundColor: '#C9A84C',
    borderRadius: 100,
    paddingVertical: 15,
    alignItems: 'center',
    shadowColor: '#C9A84C',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.35,
    shadowRadius: 14,
    elevation: 5,
    marginTop: 8,
  },
  btnPrimaryText: { color: '#1A1208', fontWeight: '700', fontSize: 15 },

  // Modal
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.7)', justifyContent: 'flex-end' },
  overlayTablet: { justifyContent: 'center', alignItems: 'center' },
  modal: {
    backgroundColor: '#1A1814',
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
    maxHeight: '85%',
    borderTopWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    paddingBottom: Platform.OS === 'ios' ? 40 : 24,
  },
  modalTablet: {
    borderRadius: 24,
    width: '90%',
    maxWidth: 480,
    paddingBottom: 24,
  },
  modalHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 20 },
  modalTitle: { fontFamily: Fonts.semiBold, fontSize: 22, fontWeight: '600', color: '#fff' },
  modalClose: { fontSize: 18, color: 'rgba(255,255,255,0.45)', padding: 4 },

  mfWrap: { marginBottom: 14 },
  mfLabel: { fontSize: 11, fontWeight: '600', letterSpacing: 1, color: 'rgba(255,255,255,0.5)', textTransform: 'uppercase', marginBottom: 7 },
  mfInput: {
    backgroundColor: '#252018',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.08)',
    padding: 13,
    fontSize: 14,
    color: '#fff',
    minHeight: 46,
  },
  switchRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 10, marginBottom: 8 },
  switchLabel: { fontSize: 14.5, color: '#fff' },
});
