import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { View, Text, TextInput, TouchableOpacity, Modal, ScrollView, ActivityIndicator, StyleSheet, Alert, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router, useLocalSearchParams } from 'expo-router';
import { format } from 'date-fns';
import { fr } from 'date-fns/locale';
import { API_BASE_URL } from '@/constants';
import { clientsApi, CoiffeurApiError } from '@/services/api';
import { useLanguage } from '@/contexts/LanguageContext';
import type { ClientBanStatus, ClientStatus, CoiffeurClient } from '@/types';
import CoiffeurScreen from '@/components/coiffeur/CoiffeurScreen';
import Avatar from '@/components/coiffeur/Avatar';
import { BanDialog, BannedBadge, ClientBanSection } from '@/components/coiffeur/ClientBan';
import { EditIcon, MailIcon, PhoneIcon, PersonIcon, CloseIcon } from '@/components/coiffeur/Icons';
import { CC, SERIF } from '@/components/coiffeur/theme';
import { useIsTablet } from '@/components/coiffeur/useIsTablet';
import { useClientMedia } from '@/hooks/useClientMedia';
import ClientMediaGrid from '@/components/media/ClientMediaGrid';
import AddMediaButton from '@/components/media/AddMediaButton';

type Badge = 'Nouveau' | 'VIP' | 'Fidèle' | 'Inactif' | 'À risque';

// Le statut est choisi manuellement par le coiffeur (crayon ✏️) : aucun calcul
// automatique à partir du nombre de RDV ou des annulations.
const STATUS_TO_BADGE: Record<ClientStatus, Badge> = {
  nouveau: 'Nouveau',
  vip: 'VIP',
  fidele: 'Fidèle',
  inactif: 'Inactif',
  a_risque: 'À risque',
};
const STATUS_OPTIONS = Object.keys(STATUS_TO_BADGE) as ClientStatus[];

type Client = {
  id: number;
  letter: string;
  name: string;
  status: ClientStatus;
  badge: Badge;
  email: string;
  phone: string;
  rdv: number;
  last: string;
  total: string;
  dateJoined: string;
  ban: ClientBanStatus;
};

type ApiClient = CoiffeurClient;

type ArchivedClient = {
  id: number;
  name: string;
  email: string;
  phone: string;
  deletedAt: string | null;
  deletedByClient: boolean;
};

function mapArchivedApiClient(c: ApiClient): ArchivedClient {
  const firstName = (c.first_name ?? '').trim();
  const lastName = (c.last_name ?? '').trim();
  const name = `${firstName} ${lastName}`.trim() || c.email;

  return {
    id: c.id,
    name,
    email: c.email ?? '',
    phone: c.phone ?? '',
    deletedAt: c.deleted_at,
    deletedByClient: c.deletion_reason === 'client',
  };
}

const DEMO_ARCHIVED_CLIENTS: ArchivedClient[] = [
  { id: -1, name: 'Jean Dupont', email: 'jean.dupont@email.com', phone: '0470 12 34 56', deletedAt: '2026-06-15T10:00:00Z', deletedByClient: false },
  { id: -2, name: 'Marie Martin', email: 'marie.martin@email.com', phone: '0475 98 76 54', deletedAt: '2026-05-02T10:00:00Z', deletedByClient: false },
  { id: -3, name: 'Client supprimé', email: 'deleted_20260420100000_ahmed@willobarber.fr', phone: '', deletedAt: '2026-04-20T10:00:00Z', deletedByClient: true },
];

const NOT_BANNED: ClientBanStatus = { is_banned: false, ban_reason: '', banned_at: null, banned_by_name: null };

const banStatus = ({ is_banned, ban_reason, banned_at, banned_by_name }: ApiClient): ClientBanStatus => ({
  is_banned, ban_reason, banned_at, banned_by_name,
});

function mapApiClient(c: ApiClient): Client {
  const firstName = (c.first_name ?? '').trim();
  const lastName = (c.last_name ?? '').trim();
  const name = `${firstName} ${lastName}`.trim() || c.email;

  return {
    id: c.id,
    letter: (firstName || name).charAt(0).toUpperCase() || '?',
    name,
    status: c.status,
    badge: STATUS_TO_BADGE[c.status] ?? 'Nouveau',
    email: c.email ?? '',
    phone: c.phone ?? '',
    rdv: c.total_reservations,
    last: c.last_visit ? format(new Date(c.last_visit), 'd MMM', { locale: fr }) : '—',
    total: `${Math.round(c.total_spent)}€`,
    dateJoined: c.date_joined,
    ban: banStatus(c),
  };
}

const TABS = ['Tous', 'VIP', 'Nouveaux', 'Fidèles', 'Inactifs', 'À risque'] as const;
const TAB_TO_BADGE: Record<(typeof TABS)[number], Badge | 'ALL'> = {
  Tous: 'ALL',
  VIP: 'VIP',
  Nouveaux: 'Nouveau',
  Fidèles: 'Fidèle',
  Inactifs: 'Inactif',
  'À risque': 'À risque',
};

const EMPTY_FORM = { firstName: '', lastName: '', email: '', phone: '' };

const EMPTY_EDIT_FORM = { name: '', email: '', phone: '' };

// Alert.alert() avec plusieurs boutons ne déclenche pas onPress sur Expo Web
// (cf. planning.tsx) — window.confirm sur web, Alert.alert en natif.
function confirmer(title: string, message: string, confirmLabel: string): Promise<boolean> {
  if (Platform.OS === 'web') {
    return Promise.resolve(window.confirm(`${title}\n\n${message}`));
  }
  return new Promise<boolean>((resolve) => {
    Alert.alert(title, message, [
      { text: 'Annuler', onPress: () => resolve(false), style: 'cancel' },
      { text: confirmLabel, onPress: () => resolve(true) },
    ]);
  });
}

export default function CoiffeurClientsScreen() {
  const isTablet = useIsTablet();
  const { t } = useLanguage();
  // ?clientId=… : ouverture directe d'une fiche (« Voir l'historique complet »
  // depuis le scan QR du dashboard).
  const { clientId } = useLocalSearchParams<{ clientId?: string }>();
  const [activeTab, setActiveTab] = useState<(typeof TABS)[number]>('Tous');
  const [searchQuery, setSearchQuery] = useState('');
  const [clients, setClients] = useState<Client[]>([]);
  const [isLoadingClients, setIsLoadingClients] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [modalVisible, setModalVisible] = useState(false);
  const [form, setForm] = useState(EMPTY_FORM);
  const [addClientErrors, setAddClientErrors] = useState<{ phone?: string }>({});

  const [clientEnEdition, setClientEnEdition] = useState<Client | null>(null);
  const [editForm, setEditForm] = useState(EMPTY_EDIT_FORM);
  const [panelEditing, setPanelEditing] = useState(false);
  const [detailModalVisible, setDetailModalVisible] = useState(false);

  const [statusModalClient, setStatusModalClient] = useState<Client | null>(null);
  const [selectedStatus, setSelectedStatus] = useState<ClientStatus>('nouveau');
  const [isSavingStatus, setIsSavingStatus] = useState(false);
  const [archivingId, setArchivingId] = useState<number | null>(null);
  const [banDialogVisible, setBanDialogVisible] = useState(false);
  const [isSavingBan, setIsSavingBan] = useState(false);

  const [archivedModalVisible, setArchivedModalVisible] = useState(false);
  const [archivedClients, setArchivedClients] = useState<ArchivedClient[]>(DEMO_ARCHIVED_CLIENTS);
  const [isLoadingArchived, setIsLoadingArchived] = useState(false);
  const [archivedError, setArchivedError] = useState<string | null>(null);
  const [restoringId, setRestoringId] = useState<number | null>(null);

  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = (message: string) => {
    setToastMessage(message);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToastMessage(null), 2500);
  };

  useEffect(() => {
    return () => {
      if (toastTimer.current) clearTimeout(toastTimer.current);
    };
  }, []);

  const { media, isLoading: mediaLoading, isUploading, sharingId, upload, share } = useClientMedia(clientEnEdition?.id ?? null);

  const fetchClients = useCallback(async () => {
    setIsLoadingClients(true);
    setLoadError(null);
    try {
      const token = await AsyncStorage.getItem('coiffeur_token');
      if (!token) {
        console.log('[CLIENTS] aucun coiffeur_token en AsyncStorage');
        setLoadError('Impossible de charger les clients');
        return;
      }

      const url = `${API_BASE_URL}/clients/`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      const bodyText = await res.text();
      console.log('[CLIENTS] GET', url, '→', res.status);

      if (!res.ok) {
        setLoadError('Impossible de charger les clients');
        return;
      }

      const data: ApiClient[] = JSON.parse(bodyText);
      setClients(data.map(mapApiClient));
    } catch (e) {
      console.log('[CLIENTS] fetch error', e);
      setLoadError('Impossible de charger les clients');
    } finally {
      setIsLoadingClients(false);
    }
  }, []);

  useEffect(() => {
    fetchClients();
  }, [fetchClients]);

  const fetchArchivedClients = useCallback(async () => {
    setIsLoadingArchived(true);
    setArchivedError(null);
    try {
      const token = await AsyncStorage.getItem('coiffeur_token');
      if (!token) {
        console.log('[CLIENTS ARCHIVÉS] aucun coiffeur_token en AsyncStorage');
        setArchivedError('Impossible de charger les clients archivés');
        return;
      }

      const url = `${API_BASE_URL}/clients/deleted/`;
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      const bodyText = await res.text();
      console.log('[CLIENTS ARCHIVÉS] GET', url, '→', res.status);

      if (!res.ok) {
        setArchivedError('Impossible de charger les clients archivés');
        return;
      }

      const data: ApiClient[] = JSON.parse(bodyText);
      const mapped = data.map(mapArchivedApiClient);
      setArchivedClients(mapped.length > 0 ? mapped : DEMO_ARCHIVED_CLIENTS);
    } catch (e) {
      console.log('[CLIENTS ARCHIVÉS] fetch error', e);
      setArchivedError('Impossible de charger les clients archivés');
    } finally {
      setIsLoadingArchived(false);
    }
  }, []);

  useEffect(() => {
    if (archivedModalVisible) fetchArchivedClients();
  }, [archivedModalVisible, fetchArchivedClients]);

  const restoreClient = async (id: number) => {
    if (id < 0) {
      setArchivedClients((prev) => prev.filter((c) => c.id !== id));
      showToast('Client réactivé avec succès');
      return;
    }

    setRestoringId(id);
    try {
      const token = await AsyncStorage.getItem('coiffeur_token');
      if (!token) return;

      const url = `${API_BASE_URL}/clients/${id}/restore/`;
      const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      console.log('[CLIENTS ARCHIVÉS] POST', url, '→', res.status);

      if (!res.ok) return;
      setArchivedClients((prev) => prev.filter((c) => c.id !== id));
      fetchClients();
      showToast('Client réactivé avec succès');
    } catch (e) {
      console.log('[CLIENTS ARCHIVÉS] restore error', e);
    } finally {
      setRestoringId(null);
    }
  };

  const filter = TAB_TO_BADGE[activeTab];
  const badgeFiltered = filter === 'ALL' ? clients : clients.filter((c) => c.badge === filter);

  const searchQueryNormalized = searchQuery.trim().toLowerCase();
  const filtered = searchQueryNormalized
    ? badgeFiltered.filter(
        (c) => c.name.toLowerCase().includes(searchQueryNormalized) || c.email.toLowerCase().includes(searchQueryNormalized)
      )
    : badgeFiltered;

  const stats = useMemo(() => {
    const now = new Date();
    const startOfThisMonth = new Date(now.getFullYear(), now.getMonth(), 1);

    const totalClients = clients.length;
    const vipCount = clients.filter((c) => c.badge === 'VIP').length;
    const atRiskCount = clients.filter((c) => c.badge === 'À risque').length;
    const newThisMonth = clients.filter((c) => new Date(c.dateJoined) >= startOfThisMonth).length;
    const totalLastMonth = clients.filter((c) => new Date(c.dateJoined) < startOfThisMonth).length;
    const growthPercent = totalLastMonth > 0 ? Math.round((newThisMonth / totalLastMonth) * 100) : 0;

    return { totalClients, vipCount, atRiskCount, newThisMonth, growthPercent };
  }, [clients]);

  const updateField = (key: keyof typeof EMPTY_FORM, value: string) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (key === 'phone') setAddClientErrors((prev) => ({ ...prev, phone: undefined }));
  };

  const closeModal = () => {
    setForm(EMPTY_FORM);
    setAddClientErrors({});
    setModalVisible(false);
  };

  const handleAddClient = () => {
    if (!form.firstName.trim() || !form.lastName.trim()) return;

    if (!form.phone.trim()) {
      setAddClientErrors({ phone: 'Le téléphone est obligatoire' });
      return;
    }

    const newClient: Client = {
      id: Date.now(),
      letter: (form.firstName ?? '').trim().charAt(0).toUpperCase(),
      name: `${form.firstName.trim()} ${form.lastName.trim()}`,
      status: 'nouveau',
      badge: 'Nouveau',
      email: form.email.trim(),
      phone: form.phone.trim(),
      rdv: 0,
      last: '—',
      total: '0€',
      dateJoined: new Date().toISOString(),
      ban: NOT_BANNED,
    };

    setClients((prev) => [newClient, ...prev]);
    closeModal();
  };

  const fillEditForm = (client: Client) => {
    setClientEnEdition(client);
    setEditForm({ name: client.name, email: client.email, phone: client.phone });
  };

  const selectClient = (client: Client) => {
    fillEditForm(client);
    setPanelEditing(false);
    if (!isTablet) setDetailModalVisible(true);
  };

  useEffect(() => {
    if (!clientId || clients.length === 0) return;
    const target = clients.find((c) => String(c.id) === clientId);
    if (target) selectClient(target);
    router.setParams({ clientId: undefined });
    // selectClient est recréé à chaque rendu : on ne réagit qu'au paramètre et au chargement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clientId, clients]);

  const ouvrirStatut = (client: Client) => {
    setSelectedStatus(client.status);
    setStatusModalClient(client);
  };

  const fermerStatut = () => {
    if (isSavingStatus) return;
    setStatusModalClient(null);
  };

  const enregistrerStatut = async () => {
    if (!statusModalClient) return;
    setIsSavingStatus(true);
    try {
      const updated = await clientsApi.setStatus(statusModalClient.id, selectedStatus);
      if (!updated) {
        showToast('Impossible de mettre à jour le statut');
        return;
      }
      const badge = STATUS_TO_BADGE[updated.status];
      setClientEnEdition((prev) => (prev?.id === updated.id ? { ...prev, status: updated.status, badge } : prev));
      setStatusModalClient(null);
      fetchClients();
      showToast(`Statut mis à jour : ${badge}`);
    } catch (e) {
      console.log('[CLIENTS] status error', e);
      showToast('Impossible de mettre à jour le statut');
    } finally {
      setIsSavingStatus(false);
    }
  };

  const archiverClient = async (client: Client) => {
    const ok = await confirmer(
      'Archiver ce client ?',
      "Le client sera déplacé dans l'onglet Archivés. Vous pourrez le restaurer à tout moment.",
      'Archiver',
    );
    if (!ok) return;

    setArchivingId(client.id);
    try {
      const updated = await clientsApi.archive(client.id);
      if (!updated) {
        showToast("Impossible d'archiver le client");
        return;
      }
      setClients((prev) => prev.filter((c) => c.id !== client.id));
      if (clientEnEdition?.id === client.id) {
        setClientEnEdition(null);
        setDetailModalVisible(false);
      }
      fetchClients();
      showToast('Client archivé');
    } catch (e) {
      console.log('[CLIENTS] archive error', e);
      showToast("Impossible d'archiver le client");
    } finally {
      setArchivingId(null);
    }
  };

  const fermerBan = () => {
    if (!isSavingBan) setBanDialogVisible(false);
  };

  const changerBan = async (action: () => Promise<ApiClient>, successMessage: string) => {
    if (isSavingBan) return;
    setIsSavingBan(true);
    try {
      const updated = await action();
      const ban = banStatus(updated);
      setClients((prev) => prev.map((c) => (c.id === updated.id ? { ...c, ban } : c)));
      setClientEnEdition((prev) => (prev?.id === updated.id ? { ...prev, ban } : prev));
      showToast(successMessage);
    } catch (e) {
      const code = e instanceof CoiffeurApiError ? e.data?.code : undefined;
      showToast(t(code === 'no_relationship' ? 'coiffeur.ban.noRelationship' : 'coiffeur.ban.error'));
    } finally {
      setIsSavingBan(false);
      setBanDialogVisible(false);
    }
  };

  const updateEditField = (key: 'name' | 'email' | 'phone', value: string) => {
    setEditForm((prev) => ({ ...prev, [key]: value }));
  };

  const fermerPanelEdition = () => {
    if (clientEnEdition) fillEditForm(clientEnEdition);
    setPanelEditing(false);
  };

  const sauvegarderClient = () => {
    if (!clientEnEdition) return;
    const name = editForm.name.trim();
    const updated: Client = {
      ...clientEnEdition,
      name,
      letter: (name ?? '').charAt(0).toUpperCase() || clientEnEdition.letter,
      email: editForm.email.trim(),
      phone: editForm.phone.trim(),
    };

    setClients((prev) => prev.map((c) => (c.id === clientEnEdition.id ? updated : c)));
    setClientEnEdition(updated);
    setPanelEditing(false);
  };

  useEffect(() => {
    if (isTablet && !clientEnEdition && clients.length) {
      selectClient(clients[0]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isTablet, clients]);

  const handlePickMedia = async (file: any) => {
    await upload(file);
  };

  const mediaSection = (
    <>
      <View style={styles.detailDivider} />
      <View style={styles.mediaHeaderRow}>
        <Text style={styles.mediaTitle}>Photos & vidéos</Text>
        <AddMediaButton
          label="📸 Ajouter photo/vidéo"
          busy={isUploading}
          onPick={handlePickMedia}
          style={styles.addMediaBtn}
          textStyle={styles.addMediaBtnText}
        />
      </View>
      <ClientMediaGrid
        media={media}
        isLoading={mediaLoading}
        emptyLabel="Aucune photo ou vidéo pour ce client."
        mutedColor={CC.textSecondary}
        onShare={(item) => share(item.id)}
        sharingId={sharingId}
      />
    </>
  );

  const banSection = clientEnEdition && (
    <ClientBanSection
      ban={clientEnEdition.ban}
      busy={isSavingBan}
      onBan={() => setBanDialogVisible(true)}
      onUnban={() => changerBan(() => clientsApi.unban(clientEnEdition.id), t('coiffeur.ban.unbanned'))}
    />
  );

  const banDialog = banDialogVisible && clientEnEdition && (
    <BanDialog
      clientName={clientEnEdition.name}
      busy={isSavingBan}
      onCancel={fermerBan}
      onConfirm={(reason) => changerBan(() => clientsApi.ban(clientEnEdition.id, reason), t('coiffeur.ban.banned'))}
    />
  );

  const toast = toastMessage && (
    <View style={styles.toastContainer} pointerEvents="none">
      <View style={styles.toast} testID="clients-toast">
        <Text style={styles.toastText}>{toastMessage}</Text>
      </View>
    </View>
  );

  const editFields = (
    <>
      <Text style={styles.fieldLabel}>NOM COMPLET</Text>
      <TextInput
        value={editForm.name}
        onChangeText={(v) => updateEditField('name', v)}
        style={styles.input}
        placeholder="Nom complet"
        placeholderTextColor={CC.textSecondary}
      />

      <Text style={styles.fieldLabel}>EMAIL</Text>
      <TextInput
        value={editForm.email}
        onChangeText={(v) => updateEditField('email', v)}
        style={styles.input}
        placeholder="email@exemple.com"
        placeholderTextColor={CC.textSecondary}
        autoCapitalize="none"
        keyboardType="email-address"
      />

      <Text style={styles.fieldLabel}>TÉLÉPHONE</Text>
      <TextInput
        value={editForm.phone}
        onChangeText={(v) => updateEditField('phone', v)}
        style={styles.input}
        placeholder="06 00 00 00 00"
        placeholderTextColor={CC.textSecondary}
        keyboardType="phone-pad"
      />
    </>
  );

  return (
    <>
      <CoiffeurScreen active="clients">
        <View style={styles.headerRow}>
          <Text style={styles.title}>Clients</Text>
          <View style={styles.headerActionsRow}>
            <TouchableOpacity onPress={() => setArchivedModalVisible(true)} style={styles.archiveBtn}>
              <Text style={styles.archiveBtnText}>🗄️ Archivés</Text>
            </TouchableOpacity>
            <TouchableOpacity onPress={() => setModalVisible(true)} style={styles.addBtn}>
              <Text style={styles.addBtnText}>+ Ajouter un client</Text>
            </TouchableOpacity>
          </View>
        </View>

        <View style={styles.statsGrid}>
          <View style={[styles.statCard, styles.statCardDark]}>
            <Text style={styles.statLabelDark}>CLIENTS TOTAUX</Text>
            <Text style={styles.statValueDark}>{stats.totalClients.toLocaleString('fr-FR')}</Text>
            <Text style={styles.statDeltaGreen}>+{stats.growthPercent}% ce mois</Text>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statLabel}>NOUVEAUX</Text>
            <Text style={styles.statValue}>+{stats.newThisMonth}</Text>
            <Text style={styles.statSub}>ce mois</Text>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statLabel}>VIP</Text>
            <Text style={styles.statValue}>{stats.vipCount}</Text>
            <Text style={styles.statSub}>clients fidèles</Text>
          </View>
          <View style={styles.statCard}>
            <Text style={styles.statLabel}>À RISQUE</Text>
            <Text style={[styles.statValue, stats.atRiskCount > 0 && styles.statValueRisk]}>{stats.atRiskCount}</Text>
            <Text style={styles.statSub}>à surveiller</Text>
          </View>
        </View>

        <View style={isTablet && styles.tabletRow}>
        <View style={isTablet ? styles.listColTablet : undefined}>
        <View style={styles.tabsRow}>
          {TABS.map((tab) => {
            const active = tab === activeTab;
            return (
              <TouchableOpacity
                key={tab}
                style={[styles.tab, active && styles.tabActive]}
                onPress={() => setActiveTab(tab)}
              >
                <Text style={[styles.tabText, active && styles.tabTextActive]}>{tab}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <View style={styles.searchBar}>
          <Text style={styles.searchIcon}>🔍</Text>
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            style={styles.searchInput}
            placeholder="Rechercher un client..."
            placeholderTextColor={CC.textSecondary}
          />
        </View>

        {isLoadingClients && clients.length === 0 && (
          <ActivityIndicator color={CC.gold} style={{ marginVertical: 24 }} />
        )}

        {loadError && !isLoadingClients && (
          <View style={styles.errorWrap}>
            <Text style={styles.errorText}>{loadError}</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={fetchClients}>
              <Text style={styles.retryBtnText}>Réessayer</Text>
            </TouchableOpacity>
          </View>
        )}

        {!isLoadingClients && !loadError && filtered.map((c, i) => {
          const selected = isTablet && clientEnEdition?.name === c.name;
          return (
          <TouchableOpacity
            key={`${c.name}-${i}`}
            activeOpacity={0.6}
            onPress={() => selectClient(c)}
            style={[styles.clientCard, selected && styles.clientCardSelected]}
          >
            <View style={styles.clientTopRow}>
              <Avatar letter={c.letter} size={42} />
              <Text style={styles.clientName} numberOfLines={1}>{c.name}</Text>
              {c.ban.is_banned ? <BannedBadge /> : (
                <View style={[styles.badge, badgeStyle(c.badge)]}>
                  <Text style={[styles.badgeText, badgeTextStyle(c.badge)]}>{badgeLabel(c.badge)}</Text>
                </View>
              )}
              <TouchableOpacity
                style={styles.editBtn}
                onPress={() => ouvrirStatut(c)}
                accessibilityLabel="Modifier le statut"
              >
                <EditIcon size={13} />
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.editBtn}
                onPress={() => archiverClient(c)}
                disabled={archivingId === c.id}
                accessibilityLabel="Archiver ce client"
              >
                {archivingId === c.id
                  ? <ActivityIndicator color={CC.black} size="small" />
                  : <Text style={styles.archiveIconText}>🗄️</Text>
                }
              </TouchableOpacity>
            </View>
            <Text style={styles.clientEmail} numberOfLines={1}>{c.email}</Text>

            <View style={styles.divider} />

            <View style={styles.statsRow}>
              <View style={styles.statColumn}>
                <Text style={styles.statColumnLabel}>RDV</Text>
                <Text style={styles.statColumnValue}>{c.rdv}</Text>
              </View>
              <View style={styles.statColumn}>
                <Text style={styles.statColumnLabel}>Dernière</Text>
                <Text style={styles.statColumnValue}>{c.last}</Text>
              </View>
              <View style={styles.statColumn}>
                <Text style={styles.statColumnLabel}>Total</Text>
                <Text style={styles.statColumnValue}>{c.total}</Text>
              </View>
            </View>
          </TouchableOpacity>
          );
        })}

        {!isLoadingClients && !loadError && filtered.length === 0 && searchQueryNormalized !== '' && (
          <Text style={styles.searchEmptyText}>Aucun client trouvé pour cette recherche</Text>
        )}
        </View>

        {isTablet && (
          <View style={styles.detailColTablet}>
            {clientEnEdition ? (
              <View style={styles.detailPanel}>
                {panelEditing ? (
                  <>
                    <View style={styles.editAvatarWrap}>
                      <Avatar letter={clientEnEdition.letter} size={56} />
                    </View>

                    {editFields}

                    <View style={styles.modalActionsRow}>
                      <TouchableOpacity style={styles.cancelBtn} onPress={fermerPanelEdition}>
                        <Text style={styles.cancelBtnText}>Annuler</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={styles.confirmBtn} onPress={sauvegarderClient}>
                        <Text style={styles.confirmBtnText}>Enregistrer</Text>
                      </TouchableOpacity>
                    </View>
                  </>
                ) : (
                  <>
                    <View style={styles.detailAvatarWrap}>
                      <Avatar letter={clientEnEdition.letter} size={80} />
                    </View>
                    <Text style={styles.detailName}>{clientEnEdition.name}</Text>
                    <View style={[styles.badge, badgeStyle(clientEnEdition.badge), styles.detailBadge]}>
                      <Text style={[styles.badgeText, badgeTextStyle(clientEnEdition.badge)]}>
                        {badgeLabel(clientEnEdition.badge)}
                      </Text>
                    </View>
                    {clientEnEdition.ban.is_banned && <View style={[styles.detailBadge, { marginTop: 6 }]}><BannedBadge /></View>}

                    <View style={styles.detailDivider} />

                    <View style={styles.detailContactBlock}>
                      <View style={styles.detailContactRow}>
                        <MailIcon size={16} color={CC.textSecondary} />
                        <Text style={styles.detailContactText}>{clientEnEdition.email}</Text>
                      </View>
                      <View style={styles.detailContactRow}>
                        <PhoneIcon size={16} color={CC.textSecondary} />
                        <Text style={styles.detailContactText}>{clientEnEdition.phone}</Text>
                      </View>
                    </View>

                    <View style={styles.detailDivider} />

                    <View style={styles.detailStatsRow}>
                      <View style={styles.detailStatCol}>
                        <Text style={styles.detailStatValue}>{clientEnEdition.rdv}</Text>
                        <Text style={styles.detailStatLabel}>RDV</Text>
                      </View>
                      <View style={styles.detailStatCol}>
                        <Text style={styles.detailStatValue}>{clientEnEdition.last}</Text>
                        <Text style={styles.detailStatLabel}>Dernière visite</Text>
                      </View>
                      <View style={styles.detailStatCol}>
                        <Text style={styles.detailStatValue}>{clientEnEdition.total}</Text>
                        <Text style={styles.detailStatLabel}>Total dépensé</Text>
                      </View>
                    </View>

                    <View style={styles.detailDivider} />

                    <View style={styles.detailActionsRow}>
                      <TouchableOpacity style={styles.detailEditBtn} onPress={() => setPanelEditing(true)}>
                        <EditIcon size={14} color={CC.black} />
                        <Text style={styles.detailEditBtnText}>Modifier</Text>
                      </TouchableOpacity>
                      <TouchableOpacity style={styles.detailCallBtn}>
                        <PhoneIcon size={18} color={CC.black} />
                      </TouchableOpacity>
                    </View>

                    {banSection}

                    {mediaSection}
                  </>
                )}
              </View>
            ) : (
              <View style={[styles.detailPanel, styles.detailEmptyPanel]}>
                <PersonIcon size={36} color={CC.textSecondary} />
                <Text style={styles.detailEmptyTitle}>Sélectionner un client</Text>
                <Text style={styles.detailEmptyText}>Cliquez sur un client pour voir ses détails</Text>
              </View>
            )}
          </View>
        )}
        </View>
      </CoiffeurScreen>

      <Modal visible={modalVisible} transparent animationType="fade" onRequestClose={closeModal}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Ajouter un client</Text>

            <Text style={styles.fieldLabel}>PRÉNOM</Text>
            <TextInput
              value={form.firstName}
              onChangeText={(v) => updateField('firstName', v)}
              style={styles.input}
              placeholder="Prénom"
              placeholderTextColor={CC.textSecondary}
            />

            <Text style={styles.fieldLabel}>NOM</Text>
            <TextInput
              value={form.lastName}
              onChangeText={(v) => updateField('lastName', v)}
              style={styles.input}
              placeholder="Nom"
              placeholderTextColor={CC.textSecondary}
            />

            <Text style={styles.fieldLabel}>EMAIL</Text>
            <Text style={styles.fieldOptionalText}>(optionnel)</Text>
            <TextInput
              value={form.email}
              onChangeText={(v) => updateField('email', v)}
              style={styles.input}
              placeholder="email@exemple.com"
              placeholderTextColor={CC.textSecondary}
              autoCapitalize="none"
              keyboardType="email-address"
            />

            <Text style={styles.fieldLabel}>TÉLÉPHONE</Text>
            <TextInput
              value={form.phone}
              onChangeText={(v) => updateField('phone', v)}
              style={styles.input}
              placeholder="06 00 00 00 00"
              placeholderTextColor={CC.textSecondary}
              keyboardType="phone-pad"
            />
            {addClientErrors.phone && (
              <Text style={styles.fieldErrorText}>{addClientErrors.phone}</Text>
            )}

            <View style={styles.modalActionsRow}>
              <TouchableOpacity style={styles.cancelBtn} onPress={closeModal}>
                <Text style={styles.cancelBtnText}>Annuler</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.confirmBtn} onPress={handleAddClient}>
                <Text style={styles.confirmBtnText}>Ajouter</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal visible={statusModalClient !== null} transparent animationType="fade" onRequestClose={fermerStatut}>
        <View style={styles.modalOverlay}>
          <View style={styles.modalCard}>
            <Text style={styles.modalTitle}>Statut du client</Text>
            {statusModalClient && (
              <Text style={styles.statusModalSubtitle}>{statusModalClient.name}</Text>
            )}

            <View style={styles.badgeToggleRow}>
              {STATUS_OPTIONS.map((option) => {
                const badge = STATUS_TO_BADGE[option];
                const active = selectedStatus === option;
                return (
                  <TouchableOpacity
                    key={option}
                    style={[styles.badgeToggleItem, active && badgeToggleActiveStyle(badge)]}
                    onPress={() => setSelectedStatus(option)}
                    disabled={isSavingStatus}
                  >
                    <Text style={[styles.badgeToggleText, active && badgeToggleActiveTextStyle(badge)]}>
                      {badgeLabel(badge)}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <View style={styles.modalActionsRow}>
              <TouchableOpacity style={styles.cancelBtn} onPress={fermerStatut} disabled={isSavingStatus}>
                <Text style={styles.cancelBtnText}>Annuler</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.confirmBtn} onPress={enregistrerStatut} disabled={isSavingStatus}>
                {isSavingStatus
                  ? <ActivityIndicator color={CC.white} size="small" />
                  : <Text style={styles.confirmBtnText}>Enregistrer</Text>
                }
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      <Modal
        visible={detailModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => (banDialogVisible ? fermerBan() : setDetailModalVisible(false))}
      >
        <View style={styles.editOverlay}>
          <ScrollView style={[styles.editCard, { maxHeight: '85%' }]}>
            {clientEnEdition && (
              <>
                <View style={styles.editAvatarWrap}>
                  <Avatar letter={clientEnEdition.letter} size={56} />
                </View>
                <Text style={[styles.detailName, { marginBottom: 4 }]}>{clientEnEdition.name}</Text>
                <View style={[styles.badge, badgeStyle(clientEnEdition.badge), styles.detailBadge]}>
                  <Text style={[styles.badgeText, badgeTextStyle(clientEnEdition.badge)]}>
                    {badgeLabel(clientEnEdition.badge)}
                  </Text>
                </View>
                {clientEnEdition.ban.is_banned && <View style={[styles.detailBadge, { marginTop: 6 }]}><BannedBadge /></View>}

                <View style={styles.detailDivider} />

                <View style={styles.detailContactBlock}>
                  <View style={styles.detailContactRow}>
                    <MailIcon size={16} color={CC.textSecondary} />
                    <Text style={styles.detailContactText}>{clientEnEdition.email}</Text>
                  </View>
                  <View style={styles.detailContactRow}>
                    <PhoneIcon size={16} color={CC.textSecondary} />
                    <Text style={styles.detailContactText}>{clientEnEdition.phone}</Text>
                  </View>
                </View>

                {banSection}

                {mediaSection}

                <TouchableOpacity
                  style={[styles.cancelBtn, { marginTop: 18 }]}
                  onPress={() => setDetailModalVisible(false)}
                >
                  <Text style={styles.cancelBtnText}>Fermer</Text>
                </TouchableOpacity>
              </>
            )}
          </ScrollView>
          {banDialog}
          {toast}
        </View>
      </Modal>

      <Modal visible={isTablet && banDialogVisible} transparent animationType="fade" onRequestClose={fermerBan}>
        {banDialog}
      </Modal>

      <Modal
        visible={archivedModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setArchivedModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={[styles.modalCard, { maxHeight: '80%' }]}>
            <View style={styles.archivedModalHeader}>
              <Text style={[styles.modalTitle, { marginBottom: 0 }]}>Clients archivés</Text>
              <TouchableOpacity
                onPress={() => setArchivedModalVisible(false)}
                style={styles.archivedCloseBtn}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <CloseIcon color={CC.black} size={18} />
              </TouchableOpacity>
            </View>

            {isLoadingArchived && (
              <ActivityIndicator color={CC.gold} style={{ marginVertical: 24 }} />
            )}

            {archivedError && !isLoadingArchived && (
              <View style={styles.errorWrap}>
                <Text style={styles.errorText}>{archivedError}</Text>
                <TouchableOpacity style={styles.retryBtn} onPress={fetchArchivedClients}>
                  <Text style={styles.retryBtnText}>Réessayer</Text>
                </TouchableOpacity>
              </View>
            )}

            {!isLoadingArchived && !archivedError && archivedClients.length === 0 && (
              <Text style={styles.archivedEmptyText}>Aucun client archivé.</Text>
            )}

            {!isLoadingArchived && !archivedError && archivedClients.length > 0 && (
              <ScrollView style={{ maxHeight: 420 }}>
                {archivedClients.map((c) => (
                  <View key={c.id} style={styles.archivedRow}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.archivedName}>{c.name}</Text>
                      <Text style={styles.archivedMeta}>{c.email}</Text>
                      {c.deletedAt && (
                        <Text style={styles.archivedMeta}>
                          Supprimé le {format(new Date(c.deletedAt), 'd MMM yyyy', { locale: fr })}
                        </Text>
                      )}
                      {c.deletedByClient && (
                        <Text style={styles.archivedSelfDeletedBadge}>Compte supprimé par le client</Text>
                      )}
                    </View>
                    <TouchableOpacity
                      style={styles.restoreBtn}
                      onPress={() => restoreClient(c.id)}
                      disabled={restoringId === c.id}
                    >
                      {restoringId === c.id
                        ? <ActivityIndicator color={CC.black} size="small" />
                        : <Text style={styles.restoreBtnText}>Reprendre</Text>
                      }
                    </TouchableOpacity>
                  </View>
                ))}
              </ScrollView>
            )}

            <TouchableOpacity
              style={[styles.cancelBtn, { marginTop: 16 }]}
              onPress={() => setArchivedModalVisible(false)}
            >
              <Text style={styles.cancelBtnText}>Fermer</Text>
            </TouchableOpacity>
          </View>
        </View>
      </Modal>

      {/* Fiche ouverte (téléphone) : le toast est rendu dans son Modal, sinon caché derrière. */}
      {!detailModalVisible && toast}
    </>
  );
}

function badgeLabel(badge: Badge) {
  return badge === 'À risque' ? '🚩 À risque' : badge;
}

function badgeStyle(badge: Badge) {
  if (badge === 'VIP') return { backgroundColor: CC.vipBg };
  if (badge === 'Nouveau') return { backgroundColor: CC.successBg };
  if (badge === 'Fidèle') return { backgroundColor: CC.grayBg };
  return { backgroundColor: CC.errorBg };
}

function badgeTextStyle(badge: Badge) {
  if (badge === 'VIP') return { color: CC.vipText };
  if (badge === 'Nouveau') return { color: CC.successText };
  if (badge === 'Fidèle') return { color: CC.grayText };
  return { color: CC.errorText };
}

function badgeToggleActiveStyle(badge: Badge) {
  if (badge === 'VIP') return { backgroundColor: CC.vipBg, borderColor: CC.vipBg };
  if (badge === 'Nouveau') return { backgroundColor: CC.successBg, borderColor: CC.successBg };
  if (badge === 'Fidèle') return { backgroundColor: CC.grayBg, borderColor: CC.grayBg };
  return { backgroundColor: CC.errorBg, borderColor: CC.errorBg };
}

function badgeToggleActiveTextStyle(badge: Badge) {
  if (badge === 'VIP') return { color: CC.vipText };
  if (badge === 'Nouveau') return { color: CC.successText };
  if (badge === 'Fidèle') return { color: CC.grayText };
  return { color: CC.errorText };
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 16,
    rowGap: 12,
    marginBottom: 18,
  },
  title: {
    fontFamily: SERIF,
    fontWeight: '600',
    fontSize: 30,
    color: CC.black,
  },
  headerActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  addBtn: {
    backgroundColor: CC.gold,
    borderRadius: 100,
    paddingVertical: 13,
    paddingHorizontal: 24,
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    gap: 6,
  },
  addBtnText: {
    color: CC.white,
    fontWeight: '600',
    fontSize: 15,
  },
  archiveBtn: {
    backgroundColor: CC.white,
    borderWidth: 1,
    borderColor: CC.border,
    borderRadius: 100,
    paddingVertical: 13,
    paddingHorizontal: 18,
    flexShrink: 0,
  },
  archiveBtnText: {
    color: CC.black,
    fontWeight: '600',
    fontSize: 14,
  },
  archivedEmptyText: {
    fontSize: 14,
    color: CC.textSecondary,
    textAlign: 'center',
    marginVertical: 24,
  },
  archivedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 14,
    borderBottomWidth: 1,
    borderBottomColor: CC.trackBg,
  },
  archivedName: {
    fontSize: 14.5,
    fontWeight: '700',
    color: CC.black,
    marginBottom: 2,
  },
  archivedMeta: {
    fontSize: 12,
    color: CC.textSecondary,
  },
  archivedSelfDeletedBadge: {
    fontSize: 11,
    fontWeight: '700',
    color: '#C0392B',
    marginTop: 4,
  },
  restoreBtn: {
    backgroundColor: CC.gold,
    borderRadius: 100,
    paddingVertical: 10,
    paddingHorizontal: 16,
    minWidth: 92,
    alignItems: 'center',
  },
  restoreBtnText: {
    color: CC.black,
    fontWeight: '700',
    fontSize: 13,
  },
  toastContainer: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 40,
    alignItems: 'center',
  },
  toast: {
    backgroundColor: CC.black,
    borderRadius: 100,
    paddingVertical: 12,
    paddingHorizontal: 20,
    maxWidth: '90%',
  },
  toastText: {
    color: CC.white,
    fontSize: 13,
    fontWeight: '600',
  },
  statsGrid: {
    flexDirection: 'row',
    gap: 12,
    marginBottom: 18,
  },
  statCard: {
    flex: 1,
    backgroundColor: CC.white,
    borderRadius: 14,
    padding: 14,
  },
  statCardDark: {
    backgroundColor: CC.cardBlack,
  },
  statLabel: {
    fontSize: 10,
    fontWeight: '600',
    color: CC.textSecondary,
    letterSpacing: 1,
    marginBottom: 8,
  },
  statLabelDark: {
    fontSize: 10,
    fontWeight: '600',
    color: 'rgba(255,255,255,0.6)',
    letterSpacing: 1,
    marginBottom: 8,
  },
  statValue: {
    fontFamily: SERIF,
    fontWeight: '700',
    fontSize: 20,
    color: CC.black,
  },
  statValueDark: {
    fontFamily: SERIF,
    fontWeight: '700',
    fontSize: 20,
    color: CC.white,
  },
  statValueRisk: {
    color: CC.errorText,
  },
  statSub: {
    fontSize: 11,
    color: CC.textSecondary,
    marginTop: 2,
  },
  statDeltaGreen: {
    fontSize: 11,
    color: '#6fc191',
    marginTop: 2,
  },
  tabletRow: {
    flexDirection: 'row',
    gap: 16,
    alignItems: 'flex-start',
  },
  listColTablet: {
    width: '40%',
  },
  detailColTablet: {
    flex: 1,
    minWidth: 0,
  },
  detailPanel: {
    backgroundColor: CC.white,
    borderRadius: 20,
    padding: 28,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  detailAvatarWrap: {
    alignSelf: 'center',
    marginBottom: 16,
  },
  detailName: {
    fontFamily: SERIF,
    fontWeight: '700',
    fontSize: 24,
    color: CC.black,
    textAlign: 'center',
    marginBottom: 6,
  },
  detailBadge: {
    alignSelf: 'center',
  },
  detailDivider: {
    height: 1,
    backgroundColor: CC.trackBg,
    marginVertical: 20,
  },
  detailContactBlock: {
    gap: 12,
  },
  detailContactRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  detailContactText: {
    fontSize: 14,
    color: CC.black,
    flexShrink: 1,
  },
  detailStatsRow: {
    flexDirection: 'row',
    justifyContent: 'space-around',
  },
  detailStatCol: {
    alignItems: 'center',
  },
  detailStatValue: {
    fontFamily: SERIF,
    fontWeight: '700',
    fontSize: 22,
    color: CC.black,
  },
  detailStatLabel: {
    fontSize: 11,
    color: CC.textSecondary,
    marginTop: 4,
    textAlign: 'center',
  },
  detailActionsRow: {
    flexDirection: 'row',
    gap: 12,
  },
  detailEditBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: CC.gold,
    borderRadius: 100,
    paddingVertical: 14,
  },
  detailEditBtnText: {
    fontWeight: '700',
    color: CC.black,
    fontSize: 15,
  },
  detailCallBtn: {
    width: 48,
    height: 48,
    borderRadius: 100,
    borderWidth: 1,
    borderColor: CC.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailEmptyPanel: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 48,
  },
  detailEmptyTitle: {
    fontFamily: SERIF,
    fontSize: 18,
    color: CC.black,
    marginTop: 12,
    marginBottom: 6,
  },
  detailEmptyText: {
    fontSize: 14,
    color: CC.textSecondary,
    textAlign: 'center',
  },
  tabsRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 16,
    flexWrap: 'wrap',
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: CC.white,
    borderWidth: 1,
    borderColor: CC.inputBorder,
    borderRadius: 10,
    paddingHorizontal: 14,
    marginBottom: 16,
    gap: 8,
  },
  searchIcon: {
    fontSize: 14,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 12,
    fontSize: 14,
    color: CC.black,
    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
  },
  searchEmptyText: {
    fontSize: 14,
    color: CC.textSecondary,
    textAlign: 'center',
    paddingVertical: 24,
  },
  errorWrap: {
    alignItems: 'center',
    paddingVertical: 32,
    gap: 14,
  },
  errorText: {
    fontSize: 14,
    color: CC.textSecondary,
    textAlign: 'center',
  },
  retryBtn: {
    backgroundColor: CC.gold,
    borderRadius: 100,
    paddingVertical: 11,
    paddingHorizontal: 22,
  },
  retryBtnText: {
    color: CC.white,
    fontWeight: '600',
    fontSize: 14,
  },
  tab: {
    backgroundColor: CC.white,
    borderWidth: 1,
    borderColor: CC.border,
    borderRadius: 100,
    paddingVertical: 8,
    paddingHorizontal: 14,
  },
  tabActive: {
    backgroundColor: CC.black,
    borderColor: CC.black,
  },
  tabText: {
    fontSize: 12.5,
    fontWeight: '600',
    color: CC.textSecondary,
  },
  tabTextActive: {
    color: CC.white,
  },
  clientCard: {
    backgroundColor: CC.white,
    borderRadius: 14,
    padding: 16,
    marginBottom: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  clientCardSelected: {
    borderWidth: 1.5,
    borderColor: CC.gold,
  },
  clientTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 4,
  },
  clientName: {
    fontSize: 15,
    fontWeight: '700',
    color: CC.black,
    flex: 1,
  },
  badge: {
    borderRadius: 100,
    paddingVertical: 4,
    paddingHorizontal: 10,
  },
  badgeText: {
    fontSize: 10.5,
    fontWeight: '700',
  },
  editBtn: {
    width: 28,
    height: 28,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: CC.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  archiveIconText: {
    fontSize: 13,
  },
  clientEmail: {
    fontSize: 11.5,
    color: CC.textSecondary,
    marginLeft: 52,
    marginBottom: 12,
  },
  divider: {
    height: 1,
    backgroundColor: 'rgba(201,168,76,0.2)',
    marginBottom: 12,
  },
  statsRow: {
    flexDirection: 'row',
  },
  statColumn: {
    flex: 1,
  },
  statColumnLabel: {
    fontSize: 11,
    color: CC.textSecondary,
    marginBottom: 3,
  },
  statColumnValue: {
    fontSize: 13.5,
    fontWeight: '700',
    color: CC.black,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    width: '100%',
    maxWidth: 480,
    backgroundColor: CC.cream,
    borderRadius: 20,
    padding: 22,
  },
  modalTitle: {
    fontFamily: SERIF,
    fontWeight: '700',
    fontSize: 20,
    color: CC.black,
    marginBottom: 18,
  },
  statusModalSubtitle: {
    fontSize: 14,
    color: CC.textSecondary,
    marginTop: -12,
    marginBottom: 16,
  },
  archivedModalHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 18,
  },
  archivedCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: CC.grayBg,
  },
  fieldLabel: {
    fontSize: 11,
    fontWeight: '600',
    color: CC.textSecondary,
    letterSpacing: 0.5,
    marginBottom: 7,
  },
  fieldOptionalText: {
    fontSize: 12,
    color: CC.textSecondary,
    marginTop: -5,
    marginBottom: 7,
  },
  fieldErrorText: {
    fontSize: 12,
    color: CC.errorText,
    marginTop: -10,
    marginBottom: 12,
  },
  input: {
    backgroundColor: CC.white,
    borderWidth: 1,
    borderColor: CC.inputBorder,
    borderRadius: 10,
    padding: 13,
    fontSize: 14,
    color: CC.black,
    marginBottom: 14,
  },
  modalActionsRow: {
    flexDirection: 'row',
    gap: 10,
    marginTop: 6,
  },
  cancelBtn: {
    flex: 1,
    borderWidth: 1,
    borderColor: CC.border,
    borderRadius: 100,
    paddingVertical: 14,
    alignItems: 'center',
    backgroundColor: CC.white,
  },
  cancelBtnText: {
    fontSize: 14,
    fontWeight: '600',
    color: CC.black,
  },
  confirmBtn: {
    flex: 1,
    backgroundColor: CC.gold,
    borderRadius: 100,
    paddingVertical: 14,
    alignItems: 'center',
  },
  confirmBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: CC.black,
  },
  editOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  editCard: {
    backgroundColor: CC.cream,
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 24,
  },
  editAvatarWrap: {
    alignSelf: 'center',
    marginBottom: 20,
  },
  badgeToggleRow: {
    flexDirection: 'row',
    gap: 8,
    marginBottom: 20,
  },
  badgeToggleItem: {
    flex: 1,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: CC.border,
    alignItems: 'center',
    backgroundColor: CC.white,
  },
  badgeToggleText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: CC.textSecondary,
  },
  mediaHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 14,
    gap: 10,
  },
  mediaTitle: {
    fontFamily: SERIF,
    fontWeight: '700',
    fontSize: 16,
    color: CC.black,
  },
  addMediaBtn: {
    backgroundColor: CC.gold,
    borderRadius: 100,
    paddingVertical: 9,
    paddingHorizontal: 14,
  },
  addMediaBtnText: {
    color: CC.white,
    fontWeight: '600',
    fontSize: 12.5,
  },
});
