import React, { useCallback, useState } from 'react';
import {
  ActionSheetIOS,
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Fonts } from '@/constants';

export interface AvatarPickerAsset {
  uri: string;
  name: string;
  type: string;
}

interface AvatarPickerProps {
  // URL actuelle du serveur (Cloudinary), affichée tant que l'utilisateur n'a
  // pas sélectionné un nouveau fichier local.
  remoteUri?: string | null;
  // Taille du rond en points (dp).
  size?: number;
  // `localAsset` est non-null si l'utilisateur a choisi un fichier qui n'est
  // pas encore uploadé. Le parent décide quand envoyer au serveur (post-submit
  // register, ou immédiatement sur l'écran profil).
  onAssetSelected: (asset: AvatarPickerAsset | null) => void;
  // Label affiché sous le rond quand aucune photo n'est choisie.
  helperText?: string;
  // Désactive les interactions pendant un upload en cours côté parent.
  disabled?: boolean;
  // Initiale de repli affichée quand il n'y a ni photo locale ni remote.
  fallbackInitial?: string;
}

export function AvatarPicker({
  remoteUri,
  size = 96,
  onAssetSelected,
  helperText,
  disabled,
  fallbackInitial,
}: AvatarPickerProps) {
  const [local, setLocal] = useState<AvatarPickerAsset | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [busy, setBusy] = useState(false);

  const launch = useCallback(
    async (source: 'camera' | 'library') => {
      setSheetOpen(false);
      setBusy(true);
      try {
        const permission =
          source === 'camera'
            ? await ImagePicker.requestCameraPermissionsAsync()
            : await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!permission.granted) {
          Alert.alert(
            'Permission requise',
            source === 'camera'
              ? "Autorisez l'accès à l'appareil photo pour prendre une photo de profil."
              : "Autorisez l'accès à vos photos pour choisir une photo de profil.",
          );
          return;
        }
        const picker =
          source === 'camera' ? ImagePicker.launchCameraAsync : ImagePicker.launchImageLibraryAsync;
        // allowsEditing + aspect [1,1] → crop carré natif ; quality 0.7 → jpeg
        // compressé. Pas besoin d'expo-image-manipulator en V1 : le serveur
        // borne à 5 Mo et JPEG 70 % d'un crop tient largement sous cette taille.
        const result = await picker({
          mediaTypes: ImagePicker.MediaTypeOptions.Images,
          allowsEditing: true,
          aspect: [1, 1],
          quality: 0.7,
        });
        if (result.canceled) return;
        const asset = result.assets?.[0];
        if (!asset?.uri) return;
        const chosen: AvatarPickerAsset = {
          uri: asset.uri,
          name: asset.fileName || 'avatar.jpg',
          type: asset.mimeType || 'image/jpeg',
        };
        setLocal(chosen);
        onAssetSelected(chosen);
      } finally {
        setBusy(false);
      }
    },
    [onAssetSelected],
  );

  const openSheet = useCallback(() => {
    if (disabled || busy) return;
    // Sur desktop web, expo-image-picker « camera » retombe silencieusement sur un
    // <input type="file"> qui ouvre la galerie : proposer un choix « Prendre une photo »
    // qui finit en galerie est source de confusion. On bypasse le sheet et on appelle
    // directement la galerie.
    if (Platform.OS === 'web') {
      void launch('library');
      return;
    }
    if (Platform.OS === 'ios') {
      ActionSheetIOS.showActionSheetWithOptions(
        {
          title: 'Photo de profil',
          options: ['Prendre une photo', 'Choisir dans la galerie', 'Annuler'],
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
  }, [disabled, busy, launch]);

  const clear = useCallback(() => {
    setLocal(null);
    onAssetSelected(null);
  }, [onAssetSelected]);

  const displayUri = local?.uri || remoteUri || null;
  const showClear = !!local;

  return (
    <View style={styles.wrap}>
      <Pressable
        onPress={openSheet}
        disabled={disabled || busy}
        style={({ pressed }) => [
          styles.avatarWrap,
          { width: size, height: size, borderRadius: size / 2 },
          pressed && !disabled && !busy && { opacity: 0.85 },
        ]}
        accessibilityLabel="Modifier la photo de profil"
        accessibilityRole="button"
      >
        {displayUri ? (
          <Image source={{ uri: displayUri }} style={{ width: size, height: size, borderRadius: size / 2 }} />
        ) : (
          <View style={[styles.placeholder, { width: size, height: size, borderRadius: size / 2 }]}>
            <Text style={[styles.placeholderText, { fontSize: size * 0.32 }]}>
              {fallbackInitial?.toUpperCase() || '+'}
            </Text>
          </View>
        )}
        <View style={[styles.cameraBadge, { right: size * 0.02, bottom: size * 0.02 }]}>
          {busy ? <ActivityIndicator size="small" color="#1A1208" /> : <Text style={styles.cameraIcon}>📷</Text>}
        </View>
      </Pressable>

      {showClear && (
        <Pressable onPress={clear} style={styles.clearBtn} hitSlop={8} accessibilityRole="button">
          <Text style={styles.clearIcon}>✕</Text>
        </Pressable>
      )}

      {!!helperText && <Text style={styles.helper}>{helperText}</Text>}

      {/* Sheet Android : ActionSheetIOS n'existe pas, on fait un petit modal. */}
      <Modal visible={sheetOpen} transparent animationType="fade" onRequestClose={() => setSheetOpen(false)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setSheetOpen(false)}>
          <View style={styles.sheet}>
            <Pressable style={styles.sheetBtn} onPress={() => void launch('camera')}>
              <Text style={styles.sheetBtnText}>Prendre une photo</Text>
            </Pressable>
            <View style={styles.sheetDivider} />
            <Pressable style={styles.sheetBtn} onPress={() => void launch('library')}>
              <Text style={styles.sheetBtnText}>Choisir dans la galerie</Text>
            </Pressable>
            <View style={styles.sheetDivider} />
            <Pressable style={styles.sheetBtn} onPress={() => setSheetOpen(false)}>
              <Text style={[styles.sheetBtnText, { color: '#C0392B' }]}>Annuler</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center' },
  avatarWrap: {
    backgroundColor: '#2a241a',
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'visible',
  },
  placeholder: {
    backgroundColor: '#2a241a',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: 'rgba(201,168,76,0.5)',
    borderStyle: 'dashed',
  },
  placeholderText: { color: '#C9A84C', fontFamily: Fonts.bold, fontWeight: '700' },
  cameraBadge: {
    position: 'absolute',
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: '#C9A84C',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: '#F5F0E8',
  },
  cameraIcon: { fontSize: 13 },
  clearBtn: {
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 100,
    backgroundColor: 'rgba(192,57,43,0.1)',
  },
  clearIcon: { fontSize: 14, color: '#C0392B', fontWeight: '700' },
  helper: { marginTop: 10, fontSize: 12, color: '#6B6560', textAlign: 'center' },

  sheetBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  sheet: { backgroundColor: '#fff', borderTopLeftRadius: 16, borderTopRightRadius: 16, paddingVertical: 8 },
  sheetBtn: { paddingVertical: 16, alignItems: 'center' },
  sheetBtnText: { fontSize: 15, color: '#1A1208', fontWeight: '600' },
  sheetDivider: { height: 1, backgroundColor: 'rgba(0,0,0,0.08)' },
});
