import logging
from collections import defaultdict

from django.db import migrations
from django.db.models import Count

from core.phone import normalize_phone

logger = logging.getLogger(__name__)


def backfill(apps, schema_editor):
    """Attribue chaque numéro au compte non supprimé qui a le plus de
    réservations (à égalité, le plus ancien). Les autres gardent leur phone
    avec phone_e164 à NULL : rien n'est fusionné ni supprimé."""
    User = apps.get_model('core', 'User')
    users = User.objects.using(schema_editor.connection.alias)

    ids_by_phone = defaultdict(list)
    candidates = (
        users.filter(is_deleted=False, phone__isnull=False)
        .annotate(reservation_count=Count('reservation'))
        .order_by('-reservation_count', 'pk')
        .values_list('pk', 'phone')
    )
    for pk, phone in candidates:
        phone_e164 = normalize_phone(phone)
        if phone_e164:
            ids_by_phone[phone_e164].append(pk)

    for phone_e164, (kept_id, *duplicate_ids) in ids_by_phone.items():
        users.filter(pk=kept_id).update(phone_e164=phone_e164)
        if duplicate_ids:
            # IDs uniquement : pas de numéro de client dans les logs.
            logger.warning(
                '[PHONE] Doublon : user %s garde le numéro, phone_e164=NULL pour %s',
                kept_id, duplicate_ids,
            )


def clear(apps, schema_editor):
    User = apps.get_model('core', 'User')
    User.objects.using(schema_editor.connection.alias).update(phone_e164=None)


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0043_user_walk_in_account'),
    ]

    operations = [
        migrations.RunPython(backfill, clear),
    ]
