"""Chantier "service variantes V1.5" partie 2/2 — FK sur Reservation.

Nullable + SET_NULL : les RDV antérieurs au chantier n'ont pas de variante,
et un admin qui désactive/supprime une variante laisse les RDV historiques
intacts (le service parent suffit à les décrire).
"""
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0058_service_variant'),
    ]

    operations = [
        migrations.AddField(
            model_name='reservation',
            name='variant',
            field=models.ForeignKey(
                blank=True,
                null=True,
                on_delete=models.deletion.SET_NULL,
                related_name='reservations',
                to='core.servicevariant',
            ),
        ),
    ]
