"""Chantier #16 Phase 3 Commit 1 — FK nullable vers core.Barber sur CartItem.

Pendant de `core.0056_add_barber_fk` pour le modèle CartItem (app cart). On
réutilise le même helper de résolution string → Barber et le même marqueur
`__orphan_from_0056__` : si `core.0056` a déjà auto-créé un Barber pour la
string, on retombe dessus via le match exact ; sinon on en crée un ici avec
le même marqueur, cohérent avec la reverse migration de `core.0056` qui
nettoie tous les orphelins par marqueur.

NB : `dependencies` pointe sur `core.0056_add_barber_fk` → Django garantit
que la table Barber contient déjà les auto-créés de core quand on tourne ici.
"""
import logging

from django.db import migrations, models


logger = logging.getLogger(__name__)

ORPHAN_MARKER = '__orphan_from_0056__'


def _resolve_barber(Barber, name):
    name = (name or '').strip()
    if not name:
        return None
    match = Barber.objects.filter(name__iexact=name).first()
    if match:
        return match
    first_word = name.split()[0]
    match = Barber.objects.filter(name__istartswith=f'{first_word} ').first()
    if match:
        return match
    logger.info(
        "[migration cart.0004] Barber orphelin créé pour la string %r (is_active=False, status='Absent')",
        name,
    )
    return Barber.objects.create(
        name=name,
        role='Barbier',
        status='Absent',
        is_active=False,
        specialties=[ORPHAN_MARKER],
    )


def populate_cartitem_barber_fk(apps, schema_editor):
    Barber = apps.get_model('core', 'Barber')
    CartItem = apps.get_model('cart', 'CartItem')

    cache = {}
    updated = 0
    for item in CartItem.objects.filter(barber_fk__isnull=True).iterator():
        name = (item.barber or '').strip()
        if not name:
            continue
        if name not in cache:
            cache[name] = _resolve_barber(Barber, name)
        barber = cache[name]
        if barber is None:
            continue
        item.barber_fk = barber
        item.save(update_fields=['barber_fk'])
        updated += 1
    logger.info("[migration cart.0004] CartItem : %d ligne(s) migrée(s) vers barber_fk", updated)


def reverse_populate_cartitem_barber_fk(apps, schema_editor):
    """Set barber_fk à NULL sur CartItem. Les Barber orphelins sont nettoyés
    par la reverse de `core.0056`."""
    CartItem = apps.get_model('cart', 'CartItem')
    CartItem.objects.filter(barber_fk__isnull=False).update(barber_fk=None)


class Migration(migrations.Migration):

    dependencies = [
        ('cart', '0003_cart_refund_id'),
        ('core', '0056_add_barber_fk'),
    ]

    operations = [
        migrations.AddField(
            model_name='cartitem',
            name='barber_fk',
            field=models.ForeignKey(
                null=True, blank=True,
                on_delete=models.deletion.PROTECT,
                related_name='+',
                to='core.barber',
            ),
        ),
        migrations.RunPython(populate_cartitem_barber_fk, reverse_populate_cartitem_barber_fk),
    ]
