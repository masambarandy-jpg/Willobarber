"""Chantier #16 Phase 3 Commit 1 — FK nullable vers Barber (NON-DESTRUCTIF).

Ajoute `barber_fk` à Reservation / WaitlistEntry / BarberLeave sans toucher au
champ `barber` (string). Les reads/writes continuent de passer par la string ;
les commits 2-3 feront migrer les call-sites et le commit 4 droppera string +
ancienne contrainte unique.

Data migration — pour chaque row avec un `barber` non vide :
1. match sur `Barber.name` (iexact, puis fallback `istartswith` sur le premier
   mot de la string — la seed 0018 crée « Willo Diallo » / « Malik Haddad »
   / « Idris Camara » tandis que `Reservation.barber` stocke juste « Willo »…)
2. si pas de match → auto-créer `Barber(name=<string>, status='Absent',
   is_active=False, role='Barbier')` avec marqueur `__orphan_from_0056__` dans
   `specialties`, pour que la reverse migration puisse les retrouver et les
   supprimer proprement.

Zéro perte de donnée : le marqueur dans `specialties` est le seul moyen fiable
d'identifier les Barber auto-créés (pas de colonne dédiée, on ne veut pas
polluer le schéma pour une migration transitoire).

Dual constraint sur Reservation : une nouvelle `UniqueConstraint` sur
`(barber_fk, date, time)` cohabite avec l'ancienne sur `(barber, date, time)`
pour éviter toute fenêtre de double-booking pendant que les call-sites
migrent.
"""
import logging

from django.db import migrations, models


logger = logging.getLogger(__name__)

ORPHAN_MARKER = '__orphan_from_0056__'


def _resolve_barber(Barber, name):
    """Résout un `Barber` à partir d'une string type « Willo »/« Malik ».

    Retourne `(barber, created)` — `created=True` si auto-créé pour un
    orphelin (log INFO).
    """
    name = (name or '').strip()
    if not name:
        return None, False
    # 1) match exact (insensible à la casse) sur le prénom seul.
    match = Barber.objects.filter(name__iexact=name).first()
    if match:
        return match, False
    # 2) fallback : seed 0018 crée « Willo Diallo »… donc on cherche sur
    #    `name__istartswith=<premier mot>` (avec un espace pour éviter de
    #    matcher « Willo2 »).
    first_word = name.split()[0]
    match = Barber.objects.filter(name__istartswith=f'{first_word} ').first()
    if match:
        return match, False
    # 3) orphelin → auto-create, marqué pour reverse.
    logger.info(
        "[migration 0056] Barber orphelin créé pour la string %r (is_active=False, status='Absent')",
        name,
    )
    barber = Barber.objects.create(
        name=name,
        role='Barbier',
        status='Absent',
        is_active=False,
        specialties=[ORPHAN_MARKER],
    )
    return barber, True


def populate_barber_fk(apps, schema_editor):
    Barber = apps.get_model('core', 'Barber')
    Reservation = apps.get_model('core', 'Reservation')
    WaitlistEntry = apps.get_model('core', 'WaitlistEntry')
    BarberLeave = apps.get_model('core', 'BarberLeave')

    cache = {}  # {barber_string: Barber instance} pour éviter N requêtes.

    def resolve_cached(name):
        name = (name or '').strip()
        if not name:
            return None
        if name in cache:
            return cache[name]
        barber, _ = _resolve_barber(Barber, name)
        cache[name] = barber
        return barber

    for model, label in (
        (Reservation, 'Reservation'),
        (WaitlistEntry, 'WaitlistEntry'),
        (BarberLeave, 'BarberLeave'),
    ):
        updated = 0
        for row in model.objects.filter(barber_fk__isnull=True).iterator():
            barber = resolve_cached(row.barber)
            if barber is None:
                continue
            row.barber_fk = barber
            row.save(update_fields=['barber_fk'])
            updated += 1
        logger.info("[migration 0056] %s : %d ligne(s) migrée(s) vers barber_fk", label, updated)


def reverse_populate_barber_fk(apps, schema_editor):
    """Supprime les Barber auto-créés et remet barber_fk à NULL partout."""
    Barber = apps.get_model('core', 'Barber')
    Reservation = apps.get_model('core', 'Reservation')
    WaitlistEntry = apps.get_model('core', 'WaitlistEntry')
    BarberLeave = apps.get_model('core', 'BarberLeave')

    for model in (Reservation, WaitlistEntry, BarberLeave):
        model.objects.filter(barber_fk__isnull=False).update(barber_fk=None)

    # Les orphelins sont retrouvés via le marqueur dans `specialties`. On
    # filtre en Python plutôt qu'avec un lookup JSON `contains` : la data
    # migration peut tourner sur SQLite (tests, dev local) qui ne supporte
    # pas `JSONField__contains`. Volume négligeable (une poignée de lignes
    # au pire).
    count = 0
    for barber in Barber.objects.filter(is_active=False).iterator():
        specs = barber.specialties or []
        if isinstance(specs, list) and ORPHAN_MARKER in specs:
            barber.delete()
            count += 1
    logger.info("[migration 0056] reverse : %d Barber orphelin(s) supprimé(s)", count)


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0055_barber_is_active_display_order'),
    ]

    operations = [
        migrations.AddField(
            model_name='reservation',
            name='barber_fk',
            field=models.ForeignKey(
                null=True, blank=True,
                on_delete=models.deletion.PROTECT,
                related_name='+',
                to='core.barber',
            ),
        ),
        migrations.AddField(
            model_name='waitlistentry',
            name='barber_fk',
            field=models.ForeignKey(
                null=True, blank=True,
                on_delete=models.deletion.PROTECT,
                related_name='+',
                to='core.barber',
            ),
        ),
        migrations.AddField(
            model_name='barberleave',
            name='barber_fk',
            field=models.ForeignKey(
                null=True, blank=True,
                on_delete=models.deletion.PROTECT,
                related_name='+',
                to='core.barber',
            ),
        ),
        migrations.AddConstraint(
            model_name='reservation',
            constraint=models.UniqueConstraint(
                fields=('barber_fk', 'date', 'time'),
                condition=models.Q(
                    status__in=('pending', 'pending_payment', 'confirmed'),
                    barber_fk__isnull=False,
                ),
                name='unique_active_reservation_slot_per_barber_fk',
            ),
        ),
        migrations.RunPython(populate_barber_fk, reverse_populate_barber_fk),
    ]
