from django.db import migrations, models


def backfill_completed_at(apps, schema_editor):
    """RDV déjà checked_in + date passée → `completed_at` fixé à date+time.

    Approximation : on n'a pas l'heure de fin exacte historique, mais ça
    permet au dashboard « Clients du jour » de classer les anciens RDV
    comme `termine` sans migration de données manuelle.
    """
    Reservation = apps.get_model('core', 'Reservation')
    from datetime import datetime
    from django.utils import timezone
    today = timezone.localdate()
    qs = Reservation.objects.filter(
        checked_in=True, completed_at__isnull=True, date__lt=today,
    )
    for r in qs.iterator():
        naive = datetime.combine(r.date, r.time)
        r.completed_at = timezone.make_aware(naive) if timezone.is_naive(naive) else naive
        r.save(update_fields=['completed_at'])


def noop(apps, schema_editor):
    pass


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0051_waitlist_v2'),
    ]

    operations = [
        migrations.AddField(
            model_name='reservation',
            name='started_at',
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name='reservation',
            name='completed_at',
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.RunPython(backfill_completed_at, noop),
        migrations.AlterField(
            model_name='notification',
            name='type',
            field=models.CharField(
                max_length=20,
                choices=[
                    ('rdv', 'Rendez-vous'),
                    ('avis', 'Avis'),
                    ('paiement', 'Paiement'),
                    ('annulation', 'Annulation'),
                    ('rappel', 'Rappel'),
                    ('recommendation', 'Recommandation'),
                    ('seasonal_reminder', 'Rappel de visite'),
                    ('invoice', 'Facture'),
                    ('boutique_invoice', 'Facture boutique'),
                    ('order_status', 'Suivi de commande'),
                    ('comment_reply', 'Réponse du barbier'),
                    ('waitlist_available', 'Créneau libéré'),
                    ('boutique_order', 'Commande boutique'),
                    ('client_checked_in', 'Arrivée client (RDV)'),
                    ('walkin_scanned', 'Arrivée client (walk-in)'),
                ],
            ),
        ),
    ]
