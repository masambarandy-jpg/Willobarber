"""Chantier "service variantes V1.5" partie 2/2 — propagation panier.

Un item panier porte désormais la variante choisie, qui est recopiée sur la
Reservation au checkout. SET_NULL : la désactivation d'une variante côté
admin ne doit pas détruire un panier déjà payé.
"""
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('cart', '0005_barbers_fk_cleanup'),
        ('core', '0059_reservation_variant'),
    ]

    operations = [
        migrations.AddField(
            model_name='cartitem',
            name='variant',
            field=models.ForeignKey(
                blank=True,
                null=True,
                on_delete=models.deletion.SET_NULL,
                related_name='cart_items',
                to='core.servicevariant',
            ),
        ),
    ]
