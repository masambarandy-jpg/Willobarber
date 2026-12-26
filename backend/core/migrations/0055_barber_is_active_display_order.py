"""Chantier #16 Phase 1 — barbiers dynamiques.

- `is_active` : soft-delete (le ViewSet override `destroy` pour basculer le flag
  plutôt que supprimer, cf. `BARBER_CHOICES` toujours en dur dans Reservation).
- `display_order` : ordre d'affichage côté site/mobile, réglable via flèches
  ↑↓ depuis l'écran équipe coiffeur.

Backfill : les barbiers existants (seed 0018) gardent leur ordre `id` courant
(10, 20, 30…) pour laisser de la place à des insertions futures sans tout
renuméroter.
"""
from django.db import migrations, models


def backfill_display_order(apps, schema_editor):
    Barber = apps.get_model('core', 'Barber')
    for idx, barber in enumerate(Barber.objects.order_by('id'), start=1):
        barber.display_order = idx * 10
        barber.save(update_fields=['display_order'])


def noop_reverse(apps, schema_editor):
    pass


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0054_user_profile_picture_cloudinary_id'),
    ]

    operations = [
        migrations.AddField(
            model_name='barber',
            name='is_active',
            field=models.BooleanField(default=True),
        ),
        migrations.AddField(
            model_name='barber',
            name='display_order',
            field=models.PositiveIntegerField(default=0),
        ),
        migrations.AlterModelOptions(
            name='barber',
            options={'ordering': ['display_order', 'id']},
        ),
        migrations.RunPython(backfill_display_order, noop_reverse),
    ]
