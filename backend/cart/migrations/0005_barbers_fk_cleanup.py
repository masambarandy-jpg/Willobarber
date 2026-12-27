"""Chantier #16 Phase 3 Commit 4 — pendant de `core.0057` pour CartItem.

Drop du CharField `barber` + passage NOT NULL de `barber_fk`. Les deux
contraintes uniques (`unique_cart_item_slot` et `unique_held_slot`) sont
reconstruites sur la FK au lieu de la string.

À appliquer après `core.0057` (dépendance explicite). Lance d'abord
`python manage.py check_barber_fk_duplicates` : il couvre aussi les CartItem
held.
"""
from django.db import migrations, models


def _guard_no_null_fk(apps, schema_editor):
    CartItem = apps.get_model('cart', 'CartItem')
    n = CartItem.objects.filter(barber_fk__isnull=True).count()
    if n:
        raise RuntimeError(
            f"[migration cart.0005] {n} CartItem ont encore barber_fk NULL. "
            f"Lance `python manage.py check_barber_fk_duplicates` et corrige avant d'appliquer."
        )


def _noop_reverse(apps, schema_editor):
    pass


class Migration(migrations.Migration):

    dependencies = [
        ('cart', '0004_add_barber_fk'),
        ('core', '0057_barbers_fk_cleanup'),
    ]

    operations = [
        migrations.RunPython(_guard_no_null_fk, _noop_reverse),

        # 1. Drop des contraintes qui référencent le CharField `barber`.
        migrations.RemoveConstraint(
            model_name='cartitem',
            name='unique_cart_item_slot',
        ),
        migrations.RemoveConstraint(
            model_name='cartitem',
            name='unique_held_slot',
        ),

        # 2. Passage NOT NULL de barber_fk.
        migrations.AlterField(
            model_name='cartitem',
            name='barber_fk',
            field=models.ForeignKey(
                on_delete=models.deletion.PROTECT,
                related_name='+',
                to='core.barber',
            ),
        ),

        # 3. Drop du CharField `barber`.
        migrations.RemoveField(
            model_name='cartitem',
            name='barber',
        ),

        # 4. Nouvelles contraintes uniques, sur la FK.
        migrations.AddConstraint(
            model_name='cartitem',
            constraint=models.UniqueConstraint(
                fields=('cart', 'barber_fk', 'date', 'time'),
                name='unique_cart_item_slot',
            ),
        ),
        migrations.AddConstraint(
            model_name='cartitem',
            constraint=models.UniqueConstraint(
                fields=('barber_fk', 'date', 'time'),
                condition=models.Q(is_held=True),
                name='unique_held_slot',
            ),
        ),
    ]
