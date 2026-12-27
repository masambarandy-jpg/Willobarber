"""Chantier #16 Phase 3 Commit 4 — point de non-retour : drop du CharField
`barber` sur Reservation / WaitlistEntry / BarberLeave, et passage de la FK
`barber_fk` en NOT NULL.

À appliquer SEULEMENT après avoir lancé `python manage.py check_barber_fk_duplicates`
qui doit répondre « OK, safe to migrate ». Sinon la contrainte unique
`unique_active_reservation_slot_per_barber_fk` tombera avec IntegrityError.

Flux :
1. Vérifier qu'aucune ligne active n'a `barber_fk` NULL (sécurité : si la
   migration 0056 a laissé des trous — string de barbier vide par ex. — on
   stoppe au lieu d'écrire NULL dans NOT NULL).
2. Drop de l'ancienne contrainte unique string `(barber, date, time)` sur
   Reservation.
3. Drop de la nouvelle contrainte FK pour la recréer sans la condition
   `barber_fk__isnull=False` (devenue redondante une fois la FK NOT NULL).
4. Passage de `barber_fk` en NOT NULL sur les 3 modèles.
5. Drop du CharField `barber` sur les 3 modèles.
6. Rebuild de la contrainte unique FK dans sa forme finale.
7. Met à jour le `unique_together` de WaitlistEntry (`(client, barber_fk, date, time)`).

Pas de reverse praticable : on ne peut pas reconstituer la CharField à partir
de la FK sans pertes (prénom tronqué, choices V1). La reverse est écrite mais
re-crée seulement une colonne vide + l'ancienne contrainte : charge à Randy
de restaurer depuis le dump pré-migration.
"""
from django.db import migrations, models


def _guard_no_null_fk(apps, schema_editor):
    """Fail loud si une ligne active a encore barber_fk NULL — le passage en
    NOT NULL écrirait une valeur par défaut invalide (ou refuserait tout)."""
    Reservation = apps.get_model('core', 'Reservation')
    WaitlistEntry = apps.get_model('core', 'WaitlistEntry')
    BarberLeave = apps.get_model('core', 'BarberLeave')

    for model, label in (
        (Reservation, 'Reservation'),
        (WaitlistEntry, 'WaitlistEntry'),
        (BarberLeave, 'BarberLeave'),
    ):
        n = model.objects.filter(barber_fk__isnull=True).count()
        if n:
            raise RuntimeError(
                f"[migration 0057] {n} ligne(s) {label} ont encore barber_fk NULL. "
                f"Lance `python manage.py check_barber_fk_duplicates` et corrige avant d'appliquer."
            )


def _noop_reverse(apps, schema_editor):
    # La guard est idempotente — on la saute en reverse.
    pass


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0056_add_barber_fk'),
    ]

    operations = [
        migrations.RunPython(_guard_no_null_fk, _noop_reverse),

        # 1. Drop de l'ancienne contrainte unique string.
        migrations.RemoveConstraint(
            model_name='reservation',
            name='unique_active_reservation_slot_per_barber',
        ),
        # 2. Drop de la contrainte FK « dual-mode » (avec barber_fk__isnull=False).
        migrations.RemoveConstraint(
            model_name='reservation',
            name='unique_active_reservation_slot_per_barber_fk',
        ),
        # 3. Unique_together V1 de WaitlistEntry (sur la string).
        migrations.AlterUniqueTogether(
            name='waitlistentry',
            unique_together=set(),
        ),

        # 4. Passage NOT NULL de barber_fk sur les 3 modèles.
        migrations.AlterField(
            model_name='reservation',
            name='barber_fk',
            field=models.ForeignKey(
                on_delete=models.deletion.PROTECT,
                related_name='+',
                to='core.barber',
            ),
        ),
        migrations.AlterField(
            model_name='waitlistentry',
            name='barber_fk',
            field=models.ForeignKey(
                on_delete=models.deletion.PROTECT,
                related_name='+',
                to='core.barber',
            ),
        ),
        migrations.AlterField(
            model_name='barberleave',
            name='barber_fk',
            field=models.ForeignKey(
                on_delete=models.deletion.PROTECT,
                related_name='+',
                to='core.barber',
            ),
        ),

        # 5. Drop du CharField `barber`.
        migrations.RemoveField(
            model_name='reservation',
            name='barber',
        ),
        migrations.RemoveField(
            model_name='waitlistentry',
            name='barber',
        ),
        migrations.RemoveField(
            model_name='barberleave',
            name='barber',
        ),

        # 6. Contrainte unique finale, sans condition barber_fk__isnull.
        migrations.AddConstraint(
            model_name='reservation',
            constraint=models.UniqueConstraint(
                fields=('barber_fk', 'date', 'time'),
                condition=models.Q(status__in=('pending', 'pending_payment', 'confirmed')),
                name='unique_active_reservation_slot_per_barber_fk',
            ),
        ),
        # 7. Nouveau unique_together WaitlistEntry (sur la FK).
        migrations.AlterUniqueTogether(
            name='waitlistentry',
            unique_together={('client', 'barber_fk', 'date', 'time')},
        ),
    ]
