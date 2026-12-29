import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  View,
  Text,
  Image,
  ScrollView,
  TouchableOpacity,
  ActivityIndicator,
  Switch,
  StyleSheet,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { router, useLocalSearchParams } from 'expo-router';

import CoiffeurScreen from '@/components/coiffeur/CoiffeurScreen';
import {
  ArrowUpIcon,
  ArrowDownIcon,
  ChevronLeftIcon,
  EditIcon,
  TrashIcon,
} from '@/components/coiffeur/Icons';
import { VariantUserIcon } from '@/components/booking/VariantIcons';
import { CC, SERIF } from '@/components/coiffeur/theme';
import {
  VariantFormModal,
  makeEmptyVariantForm,
  type VariantFormValues,
} from '@/components/coiffeur/VariantFormModal';
import { DeleteVariantConfirmModal } from '@/components/coiffeur/DeleteVariantConfirmModal';
import type { AvatarPickerAsset } from '@/components/AvatarPicker';
import { API_BASE_URL } from '@/constants';

interface AdminVariant {
  id: number;
  service: number;
  name: string;
  description: string;
  image_url: string | null;
  display_order: number;
  is_active: boolean;
}

interface ApiService {
  id: number;
  name: string;
  price: string;
}

/**
 * CRUD admin des variantes d'une prestation.
 *
 * Route : `/coiffeur/service-variants?serviceId=X` (navigation depuis la card
 * prestations correspondante). Pattern "coiffeur_token + fetch brut"
 * identique à `prestations.tsx` et `equipe.tsx` : la session gérant n'utilise
 * pas l'axios `http` du client.
 */
export default function CoiffeurServiceVariantsScreen() {
  const params = useLocalSearchParams<{ serviceId?: string }>();
  const serviceId = Number(params.serviceId);

  const [service, setService] = useState<ApiService | null>(null);
  const [variants, setVariants] = useState<AdminVariant[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [formVisible, setFormVisible] = useState(false);
  const [formMode, setFormMode] = useState<'create' | 'edit'>('create');
  const [formEditingVariant, setFormEditingVariant] = useState<AdminVariant | null>(null);
  const [formInitial, setFormInitial] = useState<VariantFormValues>(makeEmptyVariantForm());
  const [isSaving, setIsSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const [deleteVisible, setDeleteVisible] = useState(false);
  const [deletingVariant, setDeletingVariant] = useState<AdminVariant | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const getToken = useCallback(async () => {
    return AsyncStorage.getItem('coiffeur_token');
  }, []);

  const fetchData = useCallback(async () => {
    if (!Number.isFinite(serviceId) || serviceId <= 0) {
      setLoadError('Prestation introuvable.');
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    setLoadError(null);
    try {
      const token = await getToken();
      const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
      const [svcRes, varRes] = await Promise.all([
        fetch(`${API_BASE_URL}/services/${serviceId}/`, { headers }),
        fetch(`${API_BASE_URL}/service-variants/?service=${serviceId}&include_inactive=1`, {
          headers,
        }),
      ]);
      if (!svcRes.ok || !varRes.ok) {
        setLoadError('Impossible de charger les variantes.');
        return;
      }
      const svc = (await svcRes.json()) as ApiService;
      const rawList = (await varRes.json()) as AdminVariant[];
      const list = Array.isArray(rawList) ? rawList : [];
      list.sort(sortVariants);
      setService(svc);
      setVariants(list);
    } catch (e) {
      console.log('[SERVICE-VARIANTS] fetch error', e);
      setLoadError('Impossible de charger les variantes.');
    } finally {
      setIsLoading(false);
    }
  }, [serviceId, getToken]);

  useEffect(() => {
    void fetchData();
  }, [fetchData]);

  const ouvrirAjout = () => {
    const nextOrder = variants.length
      ? Math.max(...variants.map((v) => v.display_order)) + 1
      : 0;
    setFormMode('create');
    setFormEditingVariant(null);
    setFormInitial(makeEmptyVariantForm(nextOrder));
    setFormError(null);
    setFormVisible(true);
  };

  const ouvrirEdition = (variant: AdminVariant) => {
    setFormMode('edit');
    setFormEditingVariant(variant);
    setFormInitial({
      name: variant.name,
      description: variant.description,
      display_order: String(variant.display_order),
      is_active: variant.is_active,
    });
    setFormError(null);
    setFormVisible(true);
  };

  const fermerForm = () => {
    if (isSaving) return;
    setFormVisible(false);
    setFormEditingVariant(null);
    setFormError(null);
  };

  const buildFormData = (values: VariantFormValues, image: AvatarPickerAsset | null) => {
    // FormData sert pour les deux cas : permet d'envoyer l'image en multipart
    // sans brancher un second chemin JSON. Le backend lit `name`, `description`,
    // `display_order`, `is_active`, `service`, `image` indifféremment.
    const fd = new FormData();
    fd.append('name', values.name.trim());
    fd.append('description', values.description.trim());
    fd.append('display_order', String(parseInt(values.display_order, 10) || 0));
    fd.append('is_active', values.is_active ? 'true' : 'false');
    if (formMode === 'create') {
      fd.append('service', String(serviceId));
    }
    if (image) {
      // React Native FormData : { uri, name, type } est accepté tel quel par
      // l'écosystème RN (polyfill FileReader).
      fd.append('image', {
        uri: image.uri,
        name: image.name,
        type: image.type,
      } as unknown as Blob);
    }
    return fd;
  };

  const sauvegarder = async (values: VariantFormValues, image: AvatarPickerAsset | null) => {
    const trimmedName = values.name.trim();
    if (trimmedName.length < 2) {
      setFormError('Le nom doit faire au moins 2 caractères.');
      return;
    }
    const token = await getToken();
    if (!token) {
      setFormError('Session gérant expirée — reconnectez-vous.');
      return;
    }
    setIsSaving(true);
    setFormError(null);
    try {
      const body = buildFormData(values, image);
      const url =
        formMode === 'create'
          ? `${API_BASE_URL}/service-variants/`
          : `${API_BASE_URL}/service-variants/${formEditingVariant?.id}/`;
      const res = await fetch(url, {
        method: formMode === 'create' ? 'POST' : 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
        body,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        const apiMessage = data ? extractApiError(data) : '';
        throw new Error(apiMessage || `Erreur ${res.status}`);
      }
      setVariants((prev) => {
        if (formMode === 'create') return [...prev, data as AdminVariant].sort(sortVariants);
        return prev.map((v) => (v.id === data.id ? (data as AdminVariant) : v)).sort(sortVariants);
      });
      setFormVisible(false);
      setFormEditingVariant(null);
    } catch (error) {
      console.log('[SERVICE-VARIANTS] save error', error);
      setFormError(error instanceof Error ? error.message : 'Erreur lors de la sauvegarde.');
    } finally {
      setIsSaving(false);
    }
  };

  const demanderSuppression = (variant: AdminVariant) => {
    setDeletingVariant(variant);
    setDeleteError(null);
    setDeleteVisible(true);
  };

  const fermerSuppression = () => {
    if (isDeleting) return;
    setDeleteVisible(false);
    setDeletingVariant(null);
    setDeleteError(null);
  };

  const confirmerSuppression = async () => {
    if (!deletingVariant) return;
    const token = await getToken();
    if (!token) {
      setDeleteError('Session gérant expirée — reconnectez-vous.');
      return;
    }
    setIsDeleting(true);
    try {
      const res = await fetch(`${API_BASE_URL}/service-variants/${deletingVariant.id}/`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) throw new Error(`Erreur ${res.status}`);
      setVariants((prev) => prev.filter((v) => v.id !== deletingVariant.id));
      setDeleteVisible(false);
      setDeletingVariant(null);
    } catch (error) {
      console.log('[SERVICE-VARIANTS] delete error', error);
      setDeleteError(error instanceof Error ? error.message : 'Erreur lors de la suppression.');
    } finally {
      setIsDeleting(false);
    }
  };

  // Toggle actif/inactif : PATCH direct, optimistic UI avec rollback. Évite
  // d'ouvrir le modal entier pour un geste 1-clic.
  const toggleActive = async (variant: AdminVariant, nextValue: boolean) => {
    const token = await getToken();
    if (!token) return;
    const previous = variant.is_active;
    setVariants((prev) =>
      prev.map((v) => (v.id === variant.id ? { ...v, is_active: nextValue } : v)),
    );
    try {
      const fd = new FormData();
      fd.append('is_active', nextValue ? 'true' : 'false');
      const res = await fetch(`${API_BASE_URL}/service-variants/${variant.id}/`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
        body: fd,
      });
      if (!res.ok) throw new Error(`Erreur ${res.status}`);
    } catch (error) {
      console.log('[SERVICE-VARIANTS] toggle error, rollback', error);
      setVariants((prev) =>
        prev.map((v) => (v.id === variant.id ? { ...v, is_active: previous } : v)),
      );
    }
  };

  // Réordonnancement : permutation deux à deux (même pattern que equipe.tsx),
  // optimistic avec reload au moindre KO pour que le serveur reste source de
  // vérité.
  const deplacerVariant = async (variant: AdminVariant, direction: -1 | 1) => {
    const token = await getToken();
    if (!token) return;
    const sorted = [...variants].sort(sortVariants);
    const idx = sorted.findIndex((v) => v.id === variant.id);
    const neighbourIdx = idx + direction;
    if (idx < 0 || neighbourIdx < 0 || neighbourIdx >= sorted.length) return;
    const neighbour = sorted[neighbourIdx];
    const myNewOrder = neighbour.display_order;
    const neighbourNewOrder = variant.display_order;

    setVariants((prev) =>
      prev
        .map((v) => {
          if (v.id === variant.id) return { ...v, display_order: myNewOrder };
          if (v.id === neighbour.id) return { ...v, display_order: neighbourNewOrder };
          return v;
        })
        .sort(sortVariants),
    );

    try {
      const headers = { Authorization: `Bearer ${token}` };
      const fd1 = new FormData();
      fd1.append('display_order', String(myNewOrder));
      const fd2 = new FormData();
      fd2.append('display_order', String(neighbourNewOrder));
      const [r1, r2] = await Promise.all([
        fetch(`${API_BASE_URL}/service-variants/${variant.id}/`, {
          method: 'PATCH',
          headers,
          body: fd1,
        }),
        fetch(`${API_BASE_URL}/service-variants/${neighbour.id}/`, {
          method: 'PATCH',
          headers,
          body: fd2,
        }),
      ]);
      if (!r1.ok || !r2.ok) throw new Error('reorder-failed');
    } catch (error) {
      console.log('[SERVICE-VARIANTS] reorder error, reload', error);
      void fetchData();
    }
  };

  const sortedVariants = useMemo(() => [...variants].sort(sortVariants), [variants]);

  return (
    <>
      <CoiffeurScreen active="prestations">
        <View style={styles.headerRow}>
          <TouchableOpacity
            onPress={() => {
              // Si le stack navigation est vide (deep link direct, refresh de
              // la page sur l'URL variants, ouverture en web dans un nouvel
              // onglet, etc.), router.back() throw "GO_BACK was not handled".
              // Fallback : navigation explicite vers la liste prestations.
              if (router.canGoBack()) {
                router.back();
              } else {
                router.replace('/coiffeur/prestations');
              }
            }}
            style={styles.backBtn}
            accessibilityLabel="Retour aux prestations"
          >
            <ChevronLeftIcon size={18} />
          </TouchableOpacity>
          <View style={{ flex: 1 }}>
            <Text style={styles.title}>Variantes</Text>
            {service && (
              <Text style={styles.subtitle}>
                {service.name} · {sortedVariants.length}{' '}
                {sortedVariants.length <= 1 ? 'variante' : 'variantes'}
              </Text>
            )}
          </View>
          <TouchableOpacity onPress={ouvrirAjout} style={styles.addBtn}>
            <Text style={styles.addBtnText}>+ Ajouter</Text>
          </TouchableOpacity>
        </View>

        {isLoading && (
          <ActivityIndicator color={CC.gold} size="large" style={{ marginTop: 40 }} />
        )}

        {!isLoading && loadError && (
          <View style={styles.errorWrap}>
            <Text style={styles.errorText}>{loadError}</Text>
            <TouchableOpacity style={styles.retryBtn} onPress={() => void fetchData()}>
              <Text style={styles.retryBtnText}>Réessayer</Text>
            </TouchableOpacity>
          </View>
        )}

        {!isLoading && !loadError && sortedVariants.length === 0 && (
          <View style={styles.emptyWrap}>
            <Text style={styles.emptyTitle}>Aucune variante</Text>
            <Text style={styles.emptyText}>
              Ajoutez la première variante pour que les clients puissent la choisir
              lors de la réservation.
            </Text>
          </View>
        )}

        {!isLoading && !loadError && sortedVariants.map((variant, idx, arr) => {
          const isFirst = idx === 0;
          const isLast = idx === arr.length - 1;
          return (
            <View
              key={variant.id}
              style={[styles.card, !variant.is_active && styles.cardInactive]}
            >
              <View style={styles.cardLeft}>
                {variant.image_url ? (
                  <Image source={{ uri: variant.image_url }} style={styles.thumb} />
                ) : (
                  <View style={[styles.thumb, styles.thumbPlaceholder]}>
                    <VariantUserIcon size={32} color="rgba(201,168,76,0.75)" />
                  </View>
                )}
              </View>
              <View style={styles.cardMiddle}>
                <Text style={styles.variantName}>{variant.name}</Text>
                {!!variant.description && (
                  <Text style={styles.variantDesc} numberOfLines={2}>
                    {variant.description}
                  </Text>
                )}
                <View style={styles.cardMeta}>
                  <Text style={styles.cardMetaText}>
                    Ordre : {variant.display_order}
                  </Text>
                  <View style={styles.switchInlineWrap}>
                    <Switch
                      value={variant.is_active}
                      onValueChange={(v) => toggleActive(variant, v)}
                      trackColor={{ false: CC.trackBg, true: CC.gold }}
                      thumbColor={CC.white}
                    />
                    <Text
                      style={[
                        styles.switchInlineLabel,
                        variant.is_active ? styles.activeLabel : styles.inactiveLabel,
                      ]}
                    >
                      {variant.is_active ? 'Visible' : 'Masquée'}
                    </Text>
                  </View>
                </View>
              </View>
              <View style={styles.cardActions}>
                <View style={styles.reorderCol}>
                  <TouchableOpacity
                    style={[styles.reorderBtn, isFirst && styles.reorderBtnDisabled]}
                    onPress={() => deplacerVariant(variant, -1)}
                    disabled={isFirst}
                    accessibilityLabel="Monter d'une position"
                  >
                    <ArrowUpIcon size={14} />
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.reorderBtn, isLast && styles.reorderBtnDisabled]}
                    onPress={() => deplacerVariant(variant, 1)}
                    disabled={isLast}
                    accessibilityLabel="Descendre d'une position"
                  >
                    <ArrowDownIcon size={14} />
                  </TouchableOpacity>
                </View>
                <TouchableOpacity
                  style={styles.actionBtn}
                  onPress={() => ouvrirEdition(variant)}
                  accessibilityLabel="Modifier"
                >
                  <EditIcon size={15} />
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.actionBtn, styles.actionBtnDanger]}
                  onPress={() => demanderSuppression(variant)}
                  accessibilityLabel="Supprimer"
                >
                  <TrashIcon size={15} />
                </TouchableOpacity>
              </View>
            </View>
          );
        })}
      </CoiffeurScreen>

      <VariantFormModal
        visible={formVisible}
        mode={formMode}
        initialValues={formInitial}
        initialImageUrl={formMode === 'edit' ? formEditingVariant?.image_url ?? null : null}
        isSaving={isSaving}
        errorText={formError}
        onCancel={fermerForm}
        onSubmit={sauvegarder}
      />

      <DeleteVariantConfirmModal
        visible={deleteVisible}
        variantName={deletingVariant?.name ?? null}
        isDeleting={isDeleting}
        errorText={deleteError}
        onCancel={fermerSuppression}
        onConfirm={confirmerSuppression}
      />
    </>
  );
}

function sortVariants(a: AdminVariant, b: AdminVariant): number {
  if (a.display_order !== b.display_order) return a.display_order - b.display_order;
  return a.id - b.id;
}

// DRF renvoie des erreurs sous plusieurs formes selon la couche qui refuse :
// { error, detail } pour les gardes image, { field: [messages] } pour les
// validators serializer. On concatène ce qu'on trouve pour un message lisible.
function extractApiError(data: unknown): string {
  if (!data || typeof data !== 'object') return '';
  const obj = data as Record<string, unknown>;
  if (typeof obj.detail === 'string') return obj.detail;
  if (typeof obj.error === 'string' && obj.error !== 'image_too_large' && obj.error !== 'unsupported_media_type') {
    return obj.error;
  }
  const parts: string[] = [];
  for (const value of Object.values(obj)) {
    if (Array.isArray(value)) {
      for (const v of value) {
        if (typeof v === 'string') parts.push(v);
      }
    } else if (typeof value === 'string') {
      parts.push(value);
    }
  }
  return parts.join(' ');
}

const styles = StyleSheet.create({
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 18,
  },
  backBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: CC.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: CC.white,
  },
  title: {
    fontFamily: SERIF,
    fontWeight: '600',
    fontSize: 24,
    color: CC.black,
  },
  subtitle: {
    fontSize: 12.5,
    color: CC.textSecondary,
    marginTop: 2,
  },
  addBtn: {
    backgroundColor: CC.gold,
    borderRadius: 100,
    paddingVertical: 10,
    paddingHorizontal: 16,
  },
  addBtnText: {
    color: CC.white,
    fontWeight: '700',
    fontSize: 13,
  },
  errorWrap: {
    marginTop: 30,
    alignItems: 'center',
  },
  errorText: {
    fontSize: 13.5,
    color: CC.errorText,
    textAlign: 'center',
    marginBottom: 12,
  },
  retryBtn: {
    borderWidth: 1,
    borderColor: CC.border,
    borderRadius: 100,
    paddingVertical: 10,
    paddingHorizontal: 18,
    backgroundColor: CC.white,
  },
  retryBtnText: {
    fontWeight: '600',
    color: CC.black,
  },
  emptyWrap: {
    marginTop: 30,
    padding: 20,
    borderRadius: 16,
    borderWidth: 1,
    borderColor: CC.border,
    borderStyle: 'dashed',
    backgroundColor: CC.white,
  },
  emptyTitle: {
    fontFamily: SERIF,
    fontSize: 18,
    fontWeight: '600',
    color: CC.black,
    marginBottom: 6,
    textAlign: 'center',
  },
  emptyText: {
    fontSize: 13,
    color: CC.textSecondary,
    lineHeight: 19,
    textAlign: 'center',
  },
  card: {
    flexDirection: 'row',
    gap: 12,
    backgroundColor: CC.white,
    borderRadius: 16,
    padding: 14,
    marginBottom: 12,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.04,
    shadowRadius: 6,
    elevation: 1,
  },
  cardInactive: {
    opacity: 0.6,
  },
  cardLeft: {
    width: 64,
  },
  thumb: {
    width: 64,
    height: 64,
    borderRadius: 12,
    backgroundColor: CC.trackBg,
  },
  thumbPlaceholder: {
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: 'rgba(201,168,76,0.3)',
    borderStyle: 'dashed',
    backgroundColor: 'rgba(201,168,76,0.08)',
  },
  cardMiddle: {
    flex: 1,
  },
  variantName: {
    fontFamily: SERIF,
    fontSize: 16,
    fontWeight: '700',
    fontStyle: 'italic',
    color: CC.black,
    marginBottom: 2,
  },
  variantDesc: {
    fontSize: 12.5,
    color: CC.textSecondary,
    lineHeight: 17,
  },
  cardMeta: {
    marginTop: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  cardMetaText: {
    fontSize: 11.5,
    color: CC.textSecondary,
  },
  switchInlineWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  switchInlineLabel: {
    fontSize: 11,
    fontWeight: '700',
  },
  activeLabel: {
    color: CC.successText,
  },
  inactiveLabel: {
    color: CC.textSecondary,
  },
  cardActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  reorderCol: {
    gap: 4,
  },
  reorderBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: CC.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: CC.white,
  },
  reorderBtnDisabled: {
    opacity: 0.35,
  },
  actionBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: CC.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: CC.white,
  },
  actionBtnDanger: {
    borderColor: 'rgba(192,57,43,0.3)',
  },
});
