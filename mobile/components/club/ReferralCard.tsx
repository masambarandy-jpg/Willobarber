import { useCallback, useState } from 'react';
import { Modal, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import QRCode from 'react-native-qrcode-svg';

interface Props {
  code: string;
  count: number;
}

const palette = {
  bg: '#1a1814',
  cardBg: '#1A1814',
  gold: '#C9A84C',
  goldLight: '#F6E7B8',
  goldDark: '#8A6A2C',
  ivory: '#F5F2EA',
  mute: '#8A857B',
  line: '#26211A',
  black: '#0A0908',
};

// Deep link ouvert par le filleul après avoir scanné le QR. Côté app, la route
// `/parrainage` lit `code` dans l'URL et pré-remplit l'input "Code parrain".
const DEEPLINK_SCHEME = 'willobarber';
const referralUrl = (code: string) => `${DEEPLINK_SCHEME}://parrainage?code=${encodeURIComponent(code)}`;

export function ReferralCard({ code, count }: Props) {
  const [copied, setCopied] = useState(false);
  const [showQR, setShowQR] = useState(false);

  const onCopy = useCallback(async () => {
    await Clipboard.setStringAsync(code);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }, [code]);

  const onShare = useCallback(async () => {
    const message =
      `Rejoins-moi chez WilloBarber avec mon code parrain ${code}. ` +
      `On gagne tous les deux 100 points à ta 1ère coupe. ${referralUrl(code)}`;
    try {
      await Share.share({ message });
    } catch {
      // partage annulé
    }
  }, [code]);

  return (
    <View style={styles.card}>
      <View style={styles.head}>
        <Text style={{ fontSize: 14 }}>🎁</Text>
        <Text style={styles.title}>Partagez votre code</Text>
      </View>
      <Text style={styles.desc}>
        Votre filleul et vous recevez <Text style={styles.strong}>100 pts chacun</Text> après sa première coupe honorée.
      </Text>

      <View style={styles.row}>
        <View style={styles.codeBox}>
          <Text style={styles.codeText}>{code}</Text>
        </View>
        <Pressable onPress={onCopy} style={({ pressed }) => [styles.copyBtn, pressed && { opacity: 0.85 }]}>
          <Text style={styles.copyTxt}>{copied ? 'COPIÉ' : 'COPIER'}</Text>
        </Pressable>
      </View>

      <View style={styles.share}>
        <Pressable onPress={onShare} style={({ pressed }) => [styles.shareBtn, pressed && { opacity: 0.85 }]}>
          <Text style={styles.shareTxt}>📤 Partager</Text>
        </Pressable>
        <Pressable onPress={() => setShowQR(true)} style={({ pressed }) => [styles.shareBtn, pressed && { opacity: 0.85 }]}>
          <Text style={styles.shareTxt}>📱 QR</Text>
        </Pressable>
      </View>

      {count > 0 && (
        <Text style={styles.count}>
          {count === 1 ? '1 filleul inscrit' : `${count} filleuls inscrits`}
        </Text>
      )}

      <Modal transparent animationType="fade" visible={showQR} onRequestClose={() => setShowQR(false)}>
        <Pressable style={styles.modalBg} onPress={() => setShowQR(false)}>
          <Pressable style={styles.modalCard} onPress={(e) => e.stopPropagation()}>
            <Text style={styles.modalTitle}>Scanner pour s'inscrire</Text>
            <View style={styles.qrFrame}>
              <QRCode value={referralUrl(code)} size={200} color={palette.black} backgroundColor={palette.goldLight} />
            </View>
            <Text style={styles.modalCode}>{code}</Text>
            <Pressable onPress={() => setShowQR(false)} style={styles.modalClose}>
              <Text style={styles.modalCloseTxt}>FERMER</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    marginHorizontal: 14, marginBottom: 16, padding: 16,
    backgroundColor: palette.cardBg, borderWidth: 1, borderColor: palette.line, borderRadius: 14,
  },
  head: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 10 },
  title: { fontFamily: 'CormorantGaramond_400Regular_Italic', fontSize: 15, color: palette.ivory },
  desc: { color: palette.mute, fontSize: 11, lineHeight: 16, marginBottom: 12 },
  strong: { color: palette.goldLight, fontWeight: '700' },

  row: { flexDirection: 'row', gap: 6, marginBottom: 8 },
  codeBox: {
    flex: 1, backgroundColor: palette.black, borderWidth: 1, borderColor: palette.goldDark, borderRadius: 6,
    paddingVertical: 10, alignItems: 'center',
  },
  codeText: { fontFamily: 'JetBrainsMono_700Bold', color: palette.gold, fontSize: 14, letterSpacing: 1.5 },
  copyBtn: { backgroundColor: palette.gold, paddingHorizontal: 14, borderRadius: 6, justifyContent: 'center' },
  copyTxt: { color: palette.black, fontSize: 10, fontFamily: 'JetBrainsMono_700Bold', letterSpacing: 0.5 },

  share: { flexDirection: 'row', gap: 6 },
  shareBtn: {
    flex: 1, backgroundColor: 'rgba(201,168,76,0.08)', borderWidth: 1, borderColor: palette.goldDark,
    paddingVertical: 10, borderRadius: 6, alignItems: 'center',
  },
  shareTxt: { color: palette.gold, fontSize: 11, fontWeight: '600' },

  count: { marginTop: 10, color: palette.mute, fontSize: 11, fontFamily: 'CormorantGaramond_400Regular_Italic' },

  // Modal QR
  modalBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.75)', alignItems: 'center', justifyContent: 'center' },
  modalCard: {
    backgroundColor: palette.cardBg, borderWidth: 1, borderColor: palette.goldDark,
    borderRadius: 18, padding: 24, alignItems: 'center',
  },
  modalTitle: { fontFamily: 'CormorantGaramond_400Regular_Italic', color: palette.ivory, fontSize: 18, marginBottom: 16 },
  qrFrame: { padding: 12, backgroundColor: palette.goldLight, borderRadius: 8 },
  modalCode: {
    marginTop: 14, fontFamily: 'JetBrainsMono_700Bold', color: palette.gold, letterSpacing: 2, fontSize: 14,
  },
  modalClose: {
    marginTop: 16, backgroundColor: palette.gold, paddingHorizontal: 20, paddingVertical: 10, borderRadius: 6,
  },
  modalCloseTxt: { color: palette.black, fontFamily: 'JetBrainsMono_700Bold', fontSize: 11, letterSpacing: 1 },
});
