"""Chantier "admin variantes" — CRUD mobile pour les variantes de service.

Willo n'ouvre pas `/admin/core/service/` : il gère ses coupes depuis l'app
coiffeur. Ce ViewSet expose un CRUD complet, avec upload Cloudinary direct
depuis le multipart (même pattern que `upload_profile_picture` dans views.py).

Permissions calquées sur `BarberViewSet` : lecture publique, écriture
réservée au staff (gérant / superuser). Filtres :
- `?service=<id>` : variantes d'un service donné
- `?include_inactive=1` : voir aussi les variantes désactivées (admin only)
"""
import logging

import cloudinary.uploader
from rest_framework import status, viewsets
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

from .permissions import IsStaffRole
from .serializers import ServiceVariantAdminSerializer
from .service_variants import ServiceVariant


logger = logging.getLogger(__name__)

VARIANT_IMAGE_MAX_BYTES = 5 * 1024 * 1024
VARIANT_IMAGE_ALLOWED_MIME = {'image/jpeg', 'image/jpg', 'image/png'}
VARIANT_CLOUDINARY_FOLDER = 'willobarber/service-variants'


class ServiceVariantViewSet(viewsets.ModelViewSet):
    queryset = ServiceVariant.objects.all().select_related('service')
    serializer_class = ServiceVariantAdminSerializer

    def get_permissions(self):
        if self.action in ('list', 'retrieve'):
            return [AllowAny()]
        return [IsStaffRole()]

    def get_queryset(self):
        qs = ServiceVariant.objects.all().select_related('service')
        # Côté client, on ne montre que les variantes actives ; côté admin,
        # on passe `?include_inactive=1` pour les voir toutes (avec un toggle
        # pour réactiver celles masquées).
        # IMPORTANT : le filtre `is_active=True` s'applique UNIQUEMENT à l'action
        # `list`. Pour retrieve/update/partial_update/destroy ciblées par ID,
        # on doit toujours pouvoir atteindre l'objet — sinon on ne peut pas
        # réactiver une variante désactivée (PATCH is_active=true échouait en
        # 404 parce que `get_object()` ne la trouvait pas dans le queryset
        # filtré).
        if self.action == 'list':
            include_inactive = self.request.query_params.get('include_inactive') in ('1', 'true')
            if not (include_inactive and IsStaffRole().has_permission(self.request, self)):
                qs = qs.filter(is_active=True)
        service_id = self.request.query_params.get('service')
        if service_id:
            qs = qs.filter(service_id=service_id)
        return qs.order_by('display_order', 'id')

    # ─── Upload image partagé par create / update ──────────────────────────

    def _reject_image(self, uploaded_file):
        """Retourne un Response d'erreur si l'image ne passe pas les gardes.

        None sinon. Appelé AVANT `cloudinary.uploader.upload` pour ne pas
        brûler du quota sur un fichier qu'on va de toute façon refuser.
        """
        if uploaded_file.size > VARIANT_IMAGE_MAX_BYTES:
            return Response(
                {'error': 'image_too_large', 'detail': 'Taille maximale : 5 Mo.'},
                status=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            )
        content_type = (uploaded_file.content_type or '').lower()
        if content_type not in VARIANT_IMAGE_ALLOWED_MIME:
            return Response(
                {'error': 'unsupported_media_type', 'detail': 'Formats acceptés : JPEG, PNG.'},
                status=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            )
        return None

    def _upload_image(self, uploaded_file):
        """Upload sur Cloudinary et retourne (secure_url, public_id).

        Lève l'exception d'origine si Cloudinary refuse : la vue appelante la
        convertit en 500 propre.
        """
        result = cloudinary.uploader.upload(
            uploaded_file,
            resource_type='image',
            folder=VARIANT_CLOUDINARY_FOLDER,
        )
        logger.info(
            f"[CLOUDINARY VARIANT UPLOAD] public_id={result.get('public_id')} "
            f"url={result.get('secure_url')}"
        )
        return result.get('secure_url') or '', result.get('public_id') or ''

    def _destroy_old_image(self, public_id):
        if not public_id:
            return
        try:
            cloudinary.uploader.destroy(public_id, resource_type='image', invalidate=True)
        except Exception as e:  # noqa: BLE001
            # Ne bloque jamais l'écriture : la nouvelle photo est déjà posée.
            logger.warning(f"[CLOUDINARY VARIANT DESTROY WARN] public_id={public_id} err={e}")

    def create(self, request, *args, **kwargs):
        uploaded_file = request.FILES.get('image')
        serializer = self.get_serializer(data=request.data)
        serializer.is_valid(raise_exception=True)

        if uploaded_file is not None:
            rejection = self._reject_image(uploaded_file)
            if rejection is not None:
                return rejection
            try:
                secure_url, public_id = self._upload_image(uploaded_file)
            except Exception as e:  # noqa: BLE001
                logger.error(f"[CLOUDINARY VARIANT UPLOAD ERROR] {e}")
                return Response({'error': str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
            instance = serializer.save(image=secure_url, image_cloudinary_id=public_id)
        else:
            instance = serializer.save()

        headers = self.get_success_headers(serializer.data)
        return Response(
            self.get_serializer(instance).data,
            status=status.HTTP_201_CREATED,
            headers=headers,
        )

    def update(self, request, *args, **kwargs):
        partial = kwargs.pop('partial', False)
        instance = self.get_object()
        uploaded_file = request.FILES.get('image')
        serializer = self.get_serializer(instance, data=request.data, partial=partial)
        serializer.is_valid(raise_exception=True)

        if uploaded_file is not None:
            rejection = self._reject_image(uploaded_file)
            if rejection is not None:
                return rejection
            try:
                secure_url, public_id = self._upload_image(uploaded_file)
            except Exception as e:  # noqa: BLE001
                logger.error(f"[CLOUDINARY VARIANT UPLOAD ERROR] {e}")
                return Response({'error': str(e)}, status=status.HTTP_500_INTERNAL_SERVER_ERROR)
            old_public_id = instance.image_cloudinary_id
            instance = serializer.save(image=secure_url, image_cloudinary_id=public_id)
            # Destroy APRÈS save : si Cloudinary 500 sur destroy, la nouvelle
            # photo est déjà en base, on n'a rien perdu.
            self._destroy_old_image(old_public_id)
        else:
            instance = serializer.save()

        return Response(self.get_serializer(instance).data)

    def destroy(self, request, *args, **kwargs):
        # Hard-delete : Reservation.variant est `on_delete=SET_NULL` (cf.
        # models.py), donc les RDV historiques perdent juste leur libellé
        # variante — pas de perte d'historique côté caisse. On purge aussi
        # l'asset Cloudinary.
        instance = self.get_object()
        old_public_id = instance.image_cloudinary_id
        instance.delete()
        self._destroy_old_image(old_public_id)
        return Response(status=status.HTTP_204_NO_CONTENT)
