// Queue d'upload différé pour la photo de profil choisie au register.
//
// Le register renvoie une réponse 201 sans JWT (le compte doit d'abord vérifier
// son email). On ne peut donc pas uploader la photo au moment où l'utilisateur
// clique « Créer mon compte ». À la place, on stocke l'URI locale du fichier
// sélectionné (indexée par l'email du compte), et l'`AuthModalContext` consomme
// la queue au premier login réussi avec cet email : dès que le JWT arrive,
// l'upload part vers `/auth/me/photo/`, puis l'entrée est purgée.
//
// Le fichier local reste dans le cache de l'OS entre-temps ; si l'utilisateur
// supprime manuellement le binaire avant son premier login, l'upload échoue
// silencieusement — la photo peut toujours être ajoutée depuis le profil.
import AsyncStorage from '@react-native-async-storage/async-storage';
import { authApi } from './api';

const STORAGE_KEY = 'willo_pending_avatar_upload';

export interface PendingAvatar {
  email: string;
  uri: string;
  name: string;
  type: string;
}

export const pendingAvatarStore = {
  async set(entry: PendingAvatar): Promise<void> {
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(entry));
  },

  async get(): Promise<PendingAvatar | null> {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as PendingAvatar;
      if (!parsed?.email || !parsed?.uri) return null;
      return parsed;
    } catch {
      return null;
    }
  },

  async clear(): Promise<void> {
    await AsyncStorage.removeItem(STORAGE_KEY);
  },

  // À appeler juste après un login réussi : si l'email correspond à une photo
  // mise en file au register, on tente l'upload. On consomme la file dans
  // tous les cas (sauf erreur réseau transitoire) pour ne pas re-tenter
  // indéfiniment à chaque login.
  async consumeIfMatches(loggedInEmail: string): Promise<boolean> {
    const pending = await this.get();
    if (!pending) return false;
    // Email différent (ex. l'utilisateur a fini par se connecter avec un
    // autre compte) : on garde la file au cas où.
    if (pending.email.toLowerCase() !== loggedInEmail.toLowerCase()) return false;
    try {
      await authApi.uploadProfilePicture({
        uri: pending.uri,
        name: pending.name,
        type: pending.type,
      });
      await this.clear();
      return true;
    } catch (err: unknown) {
      const status = (err as { response?: { status?: number } })?.response?.status;
      // 413 / 415 / 400 : l'asset ne passera jamais, on purge la file pour
      // éviter d'ennuyer l'utilisateur à chaque login. Pour les erreurs
      // réseau (undefined status), on garde pour réessayer au prochain login.
      if (status && status >= 400 && status < 500) {
        await this.clear();
      }
      return false;
    }
  },
};
