import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Animated, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  RecordingPresets,
  requestRecordingPermissionsAsync,
  setAudioModeAsync,
  useAudioPlayer,
  useAudioRecorder,
  useAudioRecorderState,
} from 'expo-audio';
import { useLanguage } from '@/contexts/LanguageContext';
import { MicIcon, PauseIcon, PlayIcon, StopSquareIcon, TrashIcon } from '@/components/willo/WilloIcons';
import { ArrowUpIcon } from '@/components/willo/WilloIcons';

const GOLD = '#C9A14D';
// Rafraîchissement du meter : cible ~10 Hz pour une waveform fluide sans
// saturer le bridge RN. (Dette : à ajuster empiriquement si Randy perçoit
// un stuttering — meter côté natif tourne ~500 ms sinon.)
const METER_INTERVAL_MS = 100;
// Durée min retenue : évite d'envoyer un clic parasite à Whisper.
const MIN_DURATION_MS = 500;
// Durée max cliente : garde-fou en plus de la limite 5 MB côté serveur.
const MAX_DURATION_MS = 60_000;
// Nombre de barres du waveform affiché pendant l'enregistrement.
const BAR_COUNT = 24;

export type VoiceState = 'idle' | 'recording' | 'preview';

type Props = {
  disabled?: boolean;
  onSend: (uri: string, mimeType: string, filename: string) => Promise<boolean>;
  /** Appelé quand l'état bascule — permet au parent de masquer les autres
   *  éléments de la barre (caméra, saisie texte) pendant enregistrement/preview. */
  onStateChange?: (state: VoiceState) => void;
};

function formatDuration(ms: number): string {
  const total = Math.floor(ms / 1000);
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

/**
 * Métring expo-audio = dBFS (-160..0). On reporte sur [0..1] en traitant tout
 * ce qui est sous -45 dB comme du silence (seuil d'une voix normale en
 * environnement silencieux). Sans metering (Expo Web), fallback aléatoire doux.
 */
function normalizeMeter(metering: number | undefined): number {
  if (metering == null || !Number.isFinite(metering)) return 0.1 + Math.random() * 0.2;
  const normalized = Math.max(0, Math.min(1, (metering + 45) / 45));
  return 0.08 + normalized * 0.92;
}

function guessMimeAndName(uri: string): { mime: string; name: string } {
  if (Platform.OS === 'web' || uri.endsWith('.webm')) return { mime: 'audio/webm', name: 'voice.webm' };
  if (uri.endsWith('.mp3')) return { mime: 'audio/mpeg', name: 'voice.mp3' };
  return { mime: 'audio/m4a', name: 'voice.m4a' };
}

export function VoiceRecorder({ disabled, onSend, onStateChange }: Props) {
  const { t } = useLanguage();
  const [state, setStateRaw] = useState<VoiceState>('idle');
  const [previewUri, setPreviewUri] = useState<string | null>(null);
  const [previewDurationMs, setPreviewDurationMs] = useState(0);
  const [sending, setSending] = useState(false);

  const setState = useCallback(
    (next: VoiceState) => {
      setStateRaw(next);
      onStateChange?.(next);
    },
    [onStateChange],
  );

  // Enregistreur monté en permanence : prepareToRecordAsync alloue les
  // ressources à la volée au premier tap pour ne pas bloquer le mic au boot.
  const recorder = useAudioRecorder({
    ...RecordingPresets.HIGH_QUALITY,
    isMeteringEnabled: true,
  });
  const recorderState = useAudioRecorderState(recorder, METER_INTERVAL_MS);

  const barsRef = useRef<Animated.Value[]>(
    Array.from({ length: BAR_COUNT }, () => new Animated.Value(0.1)),
  );
  const barCursor = useRef(0);

  // Mise à jour de la waveform à chaque tick du meter : on fait avancer un
  // curseur qui remplit les barres en rotation (sample rolling window).
  useEffect(() => {
    if (state !== 'recording') return;
    const value = normalizeMeter(recorderState.metering);
    const bar = barsRef.current[barCursor.current];
    barCursor.current = (barCursor.current + 1) % BAR_COUNT;
    Animated.timing(bar, {
      toValue: value,
      duration: METER_INTERVAL_MS,
      useNativeDriver: false,
    }).start();
  }, [recorderState.metering, state]);

  // Coupure dure si on dépasse la limite serveur : évite un 413 UX dégradé.
  useEffect(() => {
    if (state !== 'recording') return;
    if (recorderState.durationMillis >= MAX_DURATION_MS) {
      void stopRecording();
    }
  }, [recorderState.durationMillis, state]); // eslint-disable-line react-hooks/exhaustive-deps

  const resetBars = useCallback(() => {
    barsRef.current.forEach((b) => b.setValue(0.1));
    barCursor.current = 0;
  }, []);

  const startRecording = useCallback(async () => {
    if (disabled || state !== 'idle') return;
    try {
      const permission = await requestRecordingPermissionsAsync();
      if (!permission.granted) {
        Alert.alert(t('willo.voice.permission.title'), t('willo.voice.permission.message'));
        return;
      }
      // Routage iOS/Android : enregistrer malgré un mode silencieux, et
      // préparer le haut-parleur pour la lecture TTS qui suivra. Les quatre
      // champs sont requis par AudioMode même si on ne personnalise que deux.
      await setAudioModeAsync({
        playsInSilentMode: true,
        allowsRecording: true,
        interruptionMode: 'duckOthers',
        shouldPlayInBackground: false,
        shouldRouteThroughEarpiece: false,
      });
      await recorder.prepareToRecordAsync();
      resetBars();
      recorder.record();
      setState('recording');
    } catch (error) {
      console.log('[VOICE] startRecording error:', error);
    }
  }, [disabled, recorder, resetBars, state, t]);

  const stopRecording = useCallback(async () => {
    if (state !== 'recording') return;
    const durationMs = recorderState.durationMillis;
    try {
      await recorder.stop();
    } catch (error) {
      console.log('[VOICE] stopRecording error:', error);
    }
    if (durationMs < MIN_DURATION_MS || !recorder.uri) {
      // Trop court : on jette, l'utilisateur recommence s'il veut.
      setState('idle');
      setPreviewUri(null);
      setPreviewDurationMs(0);
      Alert.alert(t('willo.voice.tooShort'), '');
      return;
    }
    setPreviewUri(recorder.uri);
    setPreviewDurationMs(durationMs);
    setState('preview');
  }, [recorder, recorderState.durationMillis, state, t]);

  const discardPreview = useCallback(() => {
    setState('idle');
    setPreviewUri(null);
    setPreviewDurationMs(0);
    resetBars();
  }, [resetBars]);

  const sendPreview = useCallback(async () => {
    if (!previewUri || sending) return;
    setSending(true);
    const { mime, name } = guessMimeAndName(previewUri);
    const sent = await onSend(previewUri, mime, name);
    setSending(false);
    if (sent) discardPreview();
  }, [discardPreview, onSend, previewUri, sending]);

  if (state === 'idle') {
    return (
      <Pressable
        onPress={startRecording}
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={t('willo.voice.recordLabel')}
        accessibilityState={{ disabled: !!disabled }}
        style={[styles.iconButton, disabled && styles.iconButtonDisabled]}
        testID="willo-voice-record"
      >
        <MicIcon size={20} color="#EFEFEF" strokeWidth={2} />
      </Pressable>
    );
  }

  if (state === 'recording') {
    return (
      <View style={styles.recordingBar} testID="willo-voice-recording">
        <View style={styles.pulseDot} />
        <Text style={styles.timer} testID="willo-voice-timer">
          {formatDuration(recorderState.durationMillis)}
        </Text>
        <View style={styles.waveform}>
          {barsRef.current.map((bar, i) => (
            <Animated.View
              key={i}
              style={[
                styles.waveBar,
                {
                  height: bar.interpolate({ inputRange: [0, 1], outputRange: [3, 26] }),
                },
              ]}
            />
          ))}
        </View>
        <Pressable
          onPress={stopRecording}
          accessibilityRole="button"
          accessibilityLabel={t('willo.voice.stop')}
          style={styles.stopBtn}
          testID="willo-voice-stop"
        >
          <StopSquareIcon size={14} color="#1A1200" strokeWidth={2} />
        </Pressable>
      </View>
    );
  }

  return (
    <PreviewBar
      uri={previewUri!}
      durationMs={previewDurationMs}
      sending={sending}
      onDiscard={discardPreview}
      onSend={sendPreview}
    />
  );
}

function PreviewBar({
  uri,
  durationMs,
  sending,
  onDiscard,
  onSend,
}: {
  uri: string;
  durationMs: number;
  sending: boolean;
  onDiscard: () => void;
  onSend: () => void;
}) {
  const { t } = useLanguage();
  const player = useAudioPlayer({ uri });
  const [playing, setPlaying] = useState(false);

  // player.playing n'est pas réactif : on écoute l'événement onPlaybackStatusUpdate.
  useEffect(() => {
    const sub = player.addListener('playbackStatusUpdate', (status) => {
      setPlaying(!!status.playing);
      if (status.didJustFinish) {
        setPlaying(false);
        player.seekTo(0);
      }
    });
    return () => sub.remove();
  }, [player]);

  const togglePlayback = useCallback(() => {
    if (playing) player.pause();
    else player.play();
  }, [player, playing]);

  return (
    <View style={styles.previewBar} testID="willo-voice-preview">
      <Pressable
        onPress={onDiscard}
        disabled={sending}
        accessibilityRole="button"
        accessibilityLabel={t('willo.voice.previewDelete')}
        style={[styles.iconButton, sending && styles.iconButtonDisabled]}
        testID="willo-voice-trash"
      >
        <TrashIcon size={18} color="#EFEFEF" strokeWidth={2} />
      </Pressable>
      <Pressable
        onPress={togglePlayback}
        disabled={sending}
        accessibilityRole="button"
        accessibilityLabel={playing ? t('willo.voice.previewStop') : t('willo.voice.previewPlay')}
        style={[styles.iconButton, sending && styles.iconButtonDisabled]}
        testID="willo-voice-play"
      >
        {playing ? (
          <PauseIcon size={16} color="#EFEFEF" strokeWidth={2} />
        ) : (
          <PlayIcon size={16} color="#EFEFEF" strokeWidth={2} />
        )}
      </Pressable>
      <Text style={styles.previewTime}>{formatDuration(durationMs)}</Text>
      <Pressable
        onPress={onSend}
        disabled={sending}
        accessibilityRole="button"
        accessibilityLabel={t('willo.voice.previewSend')}
        style={[styles.sendBtn, sending && styles.iconButtonDisabled]}
        testID="willo-voice-send"
      >
        <ArrowUpIcon size={18} color="#1A1200" strokeWidth={2.5} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  iconButton: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#1E1E1E',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 0.5,
    borderColor: '#333',
  },
  iconButtonDisabled: { opacity: 0.4 },
  recordingBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    height: 42,
    borderRadius: 999,
    backgroundColor: '#1E1E1E',
    borderWidth: 0.5,
    borderColor: '#333',
  },
  pulseDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#E74C3C',
  },
  timer: { color: '#EFEFEF', fontSize: 13, fontVariant: ['tabular-nums'], minWidth: 36 },
  waveform: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    height: 30,
  },
  waveBar: {
    width: 2,
    borderRadius: 1,
    backgroundColor: GOLD,
  },
  stopBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: GOLD,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewBar: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  previewTime: {
    flex: 1,
    color: '#8A8A8A',
    fontSize: 13,
    fontVariant: ['tabular-nums'],
    textAlign: 'center',
  },
  sendBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: GOLD,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
