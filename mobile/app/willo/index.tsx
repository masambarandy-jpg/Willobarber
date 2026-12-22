import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ListRenderItem,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { setStatusBarStyle } from 'expo-status-bar';
import { useFocusEffect, useRouter } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import * as Speech from 'expo-speech';
import { useAuth } from '@/hooks/useAuth';
import { useReservations } from '@/hooks/useReservations';
import { useWilloChat, type WilloChatMessage } from '@/hooks/useWilloChat';
import { useAuthModal } from '@/contexts/AuthModalContext';
import { useLanguage } from '@/contexts/LanguageContext';
import { NotificationToast, type ToastData } from '@/components/NotificationToast';
import { ActionCard } from '@/components/willo/ActionCard';
import { MessageBubble } from '@/components/willo/MessageBubble';
import { PhotoAnalysisCard } from '@/components/willo/PhotoAnalysisCard';
import { TypingIndicator } from '@/components/willo/TypingIndicator';
import { VoiceRecorder, type VoiceState } from '@/components/willo/VoiceRecorder';
import { ArrowUpIcon, CameraIcon, ChevronLeftIcon, StopSquareIcon, WilloAvatar } from '@/components/willo/WilloIcons';
import { WilloPaymentSheet, type WilloPaymentRequest } from '@/components/willo/WilloPaymentSheet';
import { reservationsApi } from '@/services/api';
import { goBackOr } from '@/services/navigation';
import type { WilloAction } from '@/services/willo';
import type { Reservation } from '@/types';

const BG = '#121212';
const GOLD = '#C9A14D';
/** Au-delà, le badge « N restants » s'affiche (transparence, pas de blocage). */
const REMAINING_BADGE_THRESHOLD = 5;
/** Limite du backend (MAX_MESSAGE_LENGTH). */
const MAX_MESSAGE_LENGTH = 2000;

/** Attend que le webhook Stripe ait confirmé le RDV (10 s au plus). */
async function waitForConfirmation(reservationId: number) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const reservation = await reservationsApi.get(reservationId).catch(() => null);
    if (reservation && reservation.status !== 'pending_payment') return;
    await new Promise((resolve) => setTimeout(resolve, 2000));
  }
}

type ChatItem =
  | { kind: 'message'; key: string; message: WilloChatMessage }
  | { kind: 'action'; key: string; action: WilloAction };

export default function WilloScreen() {
  const router = useRouter();
  const { isAuthenticated, isLoading } = useAuth();
  const { showLoginModal } = useAuthModal();
  const { t } = useLanguage();

  // Garde-fou : le bouton flottant ouvre déjà la connexion pour un visiteur,
  // mais l'URL /willo peut être ouverte directement (web, lien profond).
  useEffect(() => {
    if (isLoading || isAuthenticated) return;
    goBackOr('/(tabs)');
    showLoginModal(() => router.push('/willo'), t('willo.auth.prompt'));
  }, [isAuthenticated, isLoading, router, showLoginModal, t]);

  useFocusEffect(
    useCallback(() => {
      setStatusBarStyle('light');
    }, []),
  );

  return (
    <SafeAreaView style={styles.root} edges={['top', 'bottom']}>
      <Header onBack={() => goBackOr('/(tabs)')} />
      {/* Le chat (et ses appels API) ne démarre qu'une fois la session confirmée */}
      {isAuthenticated ? (
        <Chat />
      ) : (
        <View style={styles.center}>
          <ActivityIndicator color={GOLD} />
        </View>
      )}
    </SafeAreaView>
  );
}

// ─── Header ──────────────────────────────────────────────────────────────────

function Header({ onBack }: { onBack: () => void }) {
  const { t } = useLanguage();
  return (
    <View style={styles.header}>
      <Pressable
        onPress={onBack}
        hitSlop={12}
        accessibilityRole="button"
        accessibilityLabel={t('willo.header.back')}
        style={styles.backBtn}
        testID="willo-back"
      >
        <ChevronLeftIcon size={24} color="#EFEFEF" />
      </Pressable>
      <WilloAvatar size={28} />
      <View style={styles.headerText}>
        <Text style={styles.headerTitle} accessibilityRole="header">
          {t('willo.header.title')}
        </Text>
        <View style={styles.subtitleRow}>
          <View style={styles.onlineDot} />
          <Text style={styles.headerSubtitle}>{t('willo.header.subtitle')}</Text>
        </View>
      </View>
    </View>
  );
}

// ─── Fil de discussion + saisie ──────────────────────────────────────────────

function Chat() {
  const { user, refreshUser } = useAuth();
  const { refetch } = useReservations();
  const { t, language } = useLanguage();
  const chat = useWilloChat();
  const [input, setInput] = useState('');
  const [localToast, setLocalToast] = useState<ToastData | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');

  // Accueil local (non persisté) : affiché pour une conversation neuve et
  // gardé en tête de fil une fois l'échange commencé, pour ne pas disparaître
  // au premier conversation_id reçu.
  const [freshStart, setFreshStart] = useState(false);
  const wasLoading = useRef(true);
  useEffect(() => {
    if (wasLoading.current && !chat.isLoadingHistory) setFreshStart(chat.conversationId == null);
    wasLoading.current = chat.isLoadingHistory;
  }, [chat.isLoadingHistory, chat.conversationId]);
  const showWelcome = !chat.isLoadingHistory && (freshStart || chat.messages.length === 0);

  const firstName = user?.first_name?.trim();
  const welcome = firstName ? t('willo.welcome').replace('{name}', firstName) : t('willo.welcomeNoName');

  // FlatList inversée : l'élément 0 est affiché en bas, d'où l'ordre du plus
  // récent au plus ancien. Les actions suivent le message qui les a produites.
  const items = useMemo<ChatItem[]>(() => {
    const out: ChatItem[] = [];
    for (const message of chat.messages) {
      out.push({ kind: 'message', key: message.id, message });
      message.actions.forEach((action, i) => out.push({ kind: 'action', key: `${message.id}-action-${i}`, action }));
    }
    return out.reverse();
  }, [chat.messages]);

  // Callbacks stables pour les items mémoïsés
  const retryRef = useRef(chat.retry);
  retryRef.current = chat.retry;
  const handleRetry = useCallback((id: string) => {
    void retryRef.current(id);
  }, []);

  const [payment, setPayment] = useState<WilloPaymentRequest | null>(null);
  const [paidIds, setPaidIds] = useState<number[]>([]);
  const payDeposit = useCallback((reservation: Reservation) => setPayment({ reservation, type: 'deposit' }), []);
  const payFull = useCallback((reservation: Reservation) => setPayment({ reservation, type: 'full' }), []);
  const handlePaymentCancel = () => {
    setPayment(null);
    setLocalToast({ message: t('willo.payment.cancelled'), color: '#C0392B' });
  };
  const handlePaid = async (reservationId: number) => {
    setPayment(null);
    setPaidIds((ids) => [...ids, reservationId]);
    setLocalToast({ message: t('willo.payment.success'), color: '#3FB950' });
    await waitForConfirmation(reservationId);
    void refetch();
    refreshUser().catch(() => {}); // points fidélité
  };

  const sendRef = useRef(chat.send);
  sendRef.current = chat.send;
  const pickRecommendation = useCallback(
    (serviceName: string) => {
      const prompt = t('willo.vision.recos.chatPrompt').replace('{name}', serviceName);
      void sendRef.current(prompt);
    },
    [t],
  );

  // TTS : quand une réponse assistant arrive après un message vocal du client,
  // on la lit à voix haute (expo-speech, provider 'native'). L'id est consommé
  // pour ne pas relire si l'utilisateur fait défiler / revient sur l'écran.
  const consumeRef = useRef(chat.consumePendingSpeak);
  consumeRef.current = chat.consumePendingSpeak;
  useEffect(() => {
    const id = chat.pendingSpeakMessageId;
    if (!id || chat.ttsProvider !== 'native') return;
    const target = chat.messages.find((m) => m.id === id);
    if (!target) return;
    const speechLang = language === 'nl' ? 'nl-BE' : language === 'en' ? 'en-US' : 'fr-FR';
    setSpeaking(true);
    Speech.speak(target.content, {
      language: speechLang,
      onDone: () => setSpeaking(false),
      onStopped: () => setSpeaking(false),
      onError: () => setSpeaking(false),
    });
    consumeRef.current();
  }, [chat.messages, chat.pendingSpeakMessageId, chat.ttsProvider, language]);

  const stopSpeaking = useCallback(() => {
    Speech.stop();
    setSpeaking(false);
  }, []);
  // Rendu démonté (changement d'écran) : on coupe la voix pour éviter qu'elle
  // continue dans le vide.
  useEffect(() => () => void Speech.stop(), []);

  const renderItem = useCallback<ListRenderItem<ChatItem>>(
    ({ item }) => {
      if (item.kind === 'message') {
        return (
          <MessageBubble
            id={item.message.id}
            role={item.message.role}
            content={item.message.content}
            failed={item.message.status === 'failed'}
            onRetry={handleRetry}
          />
        );
      }
      if (item.action.type === 'photo_analysis_result') {
        return <PhotoAnalysisCard action={item.action} onPickRecommendation={pickRecommendation} />;
      }
      return (
        <ActionCard
          action={item.action}
          paid={paidIds.includes(item.action.reservation_id)}
          onPayDeposit={payDeposit}
          onPayFull={payFull}
        />
      );
    },
    [handleRetry, paidIds, payDeposit, payFull, pickRecommendation],
  );

  const trimmed = input.trim();
  const canSend = trimmed.length > 0 && !chat.isTyping && !chat.isRateLimited;

  const submit = useCallback(() => {
    if (!canSend) return;
    setInput('');
    void chat.send(trimmed);
  }, [canSend, chat, trimmed]);

  const [sheetOpen, setSheetOpen] = useState(false);
  const launch = useCallback(
    async (source: 'camera' | 'library') => {
      setSheetOpen(false);
      const permission =
        source === 'camera'
          ? await ImagePicker.requestCameraPermissionsAsync()
          : await ImagePicker.requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(t('willo.vision.permission.title'), t('willo.vision.permission.message'));
        return;
      }
      const picker = source === 'camera' ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
      const result = await picker({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.7,
      });
      if (result.canceled) return;
      const asset = result.assets?.[0];
      if (!asset?.uri) return;
      void chat.sendPhoto(asset.uri);
    },
    [chat, t],
  );

  const openSheet = useCallback(() => {
    if (chat.isTyping || chat.isRateLimited) return;
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title: t('willo.vision.sheet.title'),
          options: [t('willo.vision.sheet.camera'), t('willo.vision.sheet.library'), t('willo.vision.sheet.cancel')],
          cancelButtonIndex: 2,
        },
        (index) => {
          if (index === 0) void launch('camera');
          else if (index === 1) void launch('library');
        },
      );
    } else {
      setSheetOpen(true);
    }
  }, [chat.isRateLimited, chat.isTyping, launch, t]);

  const canOpenCamera = !chat.isTyping && !chat.isRateLimited;

  const handleSendVoice = useCallback(
    async (uri: string, mimeType: string, filename: string) => {
      // Interrompt la lecture en cours si l'utilisateur relance tout de suite
      // une question avant que Willo ait fini de parler.
      Speech.stop();
      setSpeaking(false);
      return chat.sendVoice(uri, mimeType, filename);
    },
    [chat],
  );

  const toast = localToast ?? chat.toast;
  const hideToast = useCallback(() => {
    setLocalToast(null);
    chat.hideToast();
  }, [chat]);

  return (
    <>
    <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      {chat.isLoadingHistory ? (
        <View style={styles.center}>
          <ActivityIndicator color={GOLD} />
        </View>
      ) : (
        <FlatList
          inverted
          data={items}
          keyExtractor={(item) => item.key}
          renderItem={renderItem}
          style={styles.flex}
          contentContainerStyle={styles.listContent}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          // Inversée : le header s'affiche en bas (sous le dernier message),
          // le footer en haut (avant le premier).
          ListHeaderComponent={chat.isTyping ? <TypingIndicator /> : null}
          ListFooterComponent={
            showWelcome ? <MessageBubble id="willo-welcome" role="assistant" content={welcome} /> : null
          }
          testID="willo-messages"
        />
      )}

      {chat.remainingHour <= REMAINING_BADGE_THRESHOLD && (
        <View style={styles.remainingRow}>
          <Text style={styles.remainingBadge} testID="willo-remaining">
            {t('willo.remaining').replace('{n}', String(chat.remainingHour))}
          </Text>
        </View>
      )}

      {speaking && (
        <Pressable
          onPress={stopSpeaking}
          accessibilityRole="button"
          accessibilityLabel={t('willo.voice.speakingStop')}
          style={styles.speakingBar}
          testID="willo-tts-stop"
        >
          <View style={styles.speakingDot} />
          <Text style={styles.speakingLabel}>{t('willo.voice.speaking')}</Text>
          <View style={styles.speakingStop}>
            <StopSquareIcon size={12} color="#1A1200" strokeWidth={2} />
          </View>
        </Pressable>
      )}

      <View style={styles.inputBar}>
        {voiceState === 'idle' && (
          <>
            <Pressable
              onPress={openSheet}
              disabled={!canOpenCamera}
              accessibilityRole="button"
              accessibilityLabel={t('willo.vision.camera.button')}
              accessibilityState={{ disabled: !canOpenCamera }}
              style={[styles.cameraBtn, !canOpenCamera && styles.cameraBtnDisabled]}
              testID="willo-camera"
            >
              <CameraIcon size={20} color="#EFEFEF" strokeWidth={2} />
            </Pressable>
            <TextInput
              value={input}
              onChangeText={setInput}
              placeholder={t('willo.input.placeholder')}
              placeholderTextColor="#666"
              style={styles.input}
              maxLength={MAX_MESSAGE_LENGTH}
              returnKeyType="send"
              submitBehavior="submit"
              onSubmitEditing={submit}
              accessibilityLabel={t('willo.input.placeholder')}
              testID="willo-input"
            />
          </>
        )}
        {canSend && voiceState === 'idle' ? (
          <Pressable
            onPress={submit}
            accessibilityRole="button"
            accessibilityLabel={t('willo.input.send')}
            style={styles.sendBtn}
            testID="willo-send"
          >
            <ArrowUpIcon size={18} color="#1A1200" strokeWidth={2.5} />
          </Pressable>
        ) : (
          // Micro à la place de l'envoi tant que le champ texte est vide
          // (pattern WhatsApp). En recording/preview, le composant prend toute
          // la barre et le TextInput + caméra sont masqués.
          <VoiceRecorder
            disabled={chat.isTyping || chat.isRateLimited}
            onSend={handleSendVoice}
            onStateChange={setVoiceState}
          />
        )}
      </View>
    </KeyboardAvoidingView>

    {/* Hors du KeyboardAvoidingView : positionné depuis le haut de l'écran */}
    <NotificationToast toast={toast} onHide={hideToast} />
    {payment && <WilloPaymentSheet request={payment} onCancel={handlePaymentCancel} onPaid={handlePaid} />}
    {sheetOpen && (
      <Modal
        transparent
        animationType="fade"
        visible={sheetOpen}
        onRequestClose={() => setSheetOpen(false)}
      >
        <Pressable style={styles.sheetBackdrop} onPress={() => setSheetOpen(false)}>
          <View style={styles.sheet} onStartShouldSetResponder={() => true}>
            <Text style={styles.sheetTitle}>{t('willo.vision.sheet.title')}</Text>
            <Pressable
              onPress={() => launch('camera')}
              style={styles.sheetBtn}
              testID="willo-camera-sheet-camera"
            >
              <Text style={styles.sheetBtnLabel}>{t('willo.vision.sheet.camera')}</Text>
            </Pressable>
            <Pressable
              onPress={() => launch('library')}
              style={styles.sheetBtn}
              testID="willo-camera-sheet-library"
            >
              <Text style={styles.sheetBtnLabel}>{t('willo.vision.sheet.library')}</Text>
            </Pressable>
            <Pressable
              onPress={() => setSheetOpen(false)}
              style={[styles.sheetBtn, styles.sheetBtnCancel]}
            >
              <Text style={[styles.sheetBtnLabel, styles.sheetBtnCancelLabel]}>
                {t('willo.vision.sheet.cancel')}
              </Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>
    )}
    </>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: BG },
  flex: { flex: 1, backgroundColor: BG },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: BG },

  header: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#222',
  },
  backBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  headerText: { flex: 1 },
  headerTitle: { color: '#FFFFFF', fontSize: 16, fontWeight: '600' },
  subtitleRow: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 1 },
  onlineDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: '#3FB950' },
  headerSubtitle: { color: '#8A8A8A', fontSize: 12 },

  listContent: { paddingVertical: 12 },

  remainingRow: { alignItems: 'center', paddingBottom: 6 },
  remainingBadge: {
    color: '#C9A14D',
    fontSize: 11,
    backgroundColor: 'rgba(201,161,77,0.12)',
    borderRadius: 999,
    paddingHorizontal: 10,
    paddingVertical: 3,
    overflow: 'hidden',
  },

  inputBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    backgroundColor: BG,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: '#222',
  },
  input: {
    flex: 1,
    backgroundColor: '#1E1E1E',
    borderWidth: 0.5,
    borderColor: '#333',
    borderRadius: 999,
    paddingVertical: 11,
    paddingHorizontal: 16,
    color: '#FFFFFF',
    fontSize: 15,
  },
  sendBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: GOLD,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnDisabled: { opacity: 0.35 },

  cameraBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#1E1E1E',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 0.5,
    borderColor: '#333',
  },
  cameraBtnDisabled: { opacity: 0.4 },

  speakingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'center',
    gap: 8,
    paddingLeft: 12,
    paddingRight: 4,
    paddingVertical: 4,
    marginHorizontal: 12,
    marginBottom: 6,
    borderRadius: 999,
    backgroundColor: 'rgba(201,161,77,0.15)',
    borderWidth: 0.5,
    borderColor: 'rgba(201,161,77,0.4)',
  },
  speakingDot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: GOLD },
  speakingLabel: { color: GOLD, fontSize: 12 },
  speakingStop: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: GOLD,
    alignItems: 'center',
    justifyContent: 'center',
  },

  sheetBackdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  sheet: {
    backgroundColor: '#1A1A1A',
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingHorizontal: 16,
    paddingTop: 12,
    paddingBottom: 24,
    gap: 6,
  },
  sheetTitle: {
    color: '#8A8A8A',
    fontSize: 12,
    textAlign: 'center',
    textTransform: 'uppercase',
    letterSpacing: 0.9,
    marginBottom: 6,
  },
  sheetBtn: {
    paddingVertical: 14,
    alignItems: 'center',
    borderRadius: 12,
    backgroundColor: '#242424',
  },
  sheetBtnLabel: { color: '#EFEFEF', fontSize: 15 },
  sheetBtnCancel: { marginTop: 6, backgroundColor: 'transparent' },
  sheetBtnCancelLabel: { color: '#B5B5B5' },
});
