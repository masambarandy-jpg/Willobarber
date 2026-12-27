"""Chantier #16 Phase 3 Commit 4 — pré-check avant la migration 0057.

Détecte les doublons sur `(barber_fk, date, time)` parmi les statuts actifs
(SLOT_BLOCKING_STATUSES) pour Reservation, et les doublons similaires sur
WaitlistEntry (client, barber_fk, date, time), BarberLeave (barber_fk,
start_date, end_date), CartItem (barber_fk, date, time).

Exit 1 si doublons trouvés : la migration 0057 ne doit pas tourner avant
que Randy les ait résolus manuellement (sinon la future contrainte unique
sur `barber_fk` tombera au `migrate`).

À lancer sur Railway (shell) ou en local avant `migrate` :

    python manage.py check_barber_fk_duplicates
"""
from collections import defaultdict

from django.core.management.base import BaseCommand
from django.db.models import Count

from cart.models import CartItem
from core.models import (
    BarberLeave,
    Reservation,
    SLOT_BLOCKING_STATUSES,
    WaitlistEntry,
)


class Command(BaseCommand):
    help = "Pré-check des doublons sur barber_fk avant la migration 0057."

    def handle(self, *args, **options):
        total_dupes = 0

        total_dupes += self._check_reservations()
        total_dupes += self._check_waitlist()
        total_dupes += self._check_barber_leaves()
        total_dupes += self._check_cart_items()

        if total_dupes:
            self.stderr.write(self.style.ERROR(
                f"KO : {total_dupes} groupe(s) de doublons détecté(s). "
                "Résolvez-les avant d'appliquer la migration 0057."
            ))
            raise SystemExit(1)

        self.stdout.write(self.style.SUCCESS("OK, safe to migrate"))

    def _check_reservations(self):
        qs = (
            Reservation.objects
            .filter(status__in=SLOT_BLOCKING_STATUSES, barber_fk__isnull=False)
            .values('barber_fk_id', 'date', 'time')
            .annotate(n=Count('id'))
            .filter(n__gt=1)
        )
        found = 0
        for row in qs:
            found += 1
            ids = list(
                Reservation.objects.filter(
                    status__in=SLOT_BLOCKING_STATUSES,
                    barber_fk_id=row['barber_fk_id'],
                    date=row['date'],
                    time=row['time'],
                ).values_list('id', flat=True)
            )
            self.stderr.write(
                f"[Reservation] barber_fk={row['barber_fk_id']} "
                f"date={row['date']} time={row['time']} → {row['n']} actives ids={ids}"
            )
        return found

    def _check_waitlist(self):
        qs = (
            WaitlistEntry.objects
            .filter(barber_fk__isnull=False)
            .values('client_id', 'barber_fk_id', 'date', 'time')
            .annotate(n=Count('id'))
            .filter(n__gt=1)
        )
        found = 0
        for row in qs:
            found += 1
            self.stderr.write(
                f"[WaitlistEntry] client={row['client_id']} barber_fk={row['barber_fk_id']} "
                f"date={row['date']} time={row['time']} → {row['n']} entrées"
            )
        return found

    def _check_barber_leaves(self):
        # Pas de contrainte unique sur BarberLeave : on signale les
        # chevauchements exacts (mêmes bornes) comme info, mais sans fail.
        groups = defaultdict(list)
        for lv in BarberLeave.objects.filter(barber_fk__isnull=False):
            key = (lv.barber_fk_id, lv.start_date, lv.end_date)
            groups[key].append(lv.id)
        found = 0
        for (barber_fk_id, start, end), ids in groups.items():
            if len(ids) > 1:
                found += 1
                self.stderr.write(
                    f"[BarberLeave] barber_fk={barber_fk_id} {start}→{end} → "
                    f"{len(ids)} doublons ids={ids}"
                )
        return found

    def _check_cart_items(self):
        # CartItem a sa propre contrainte d'unicité « held » (cf. migration
        # 0002) sur `(barber, date, time, is_held)`. On vérifie l'équivalent
        # sur barber_fk.
        qs = (
            CartItem.objects
            .filter(is_held=True, barber_fk__isnull=False)
            .values('barber_fk_id', 'date', 'time')
            .annotate(n=Count('id'))
            .filter(n__gt=1)
        )
        found = 0
        for row in qs:
            found += 1
            self.stderr.write(
                f"[CartItem held] barber_fk={row['barber_fk_id']} "
                f"date={row['date']} time={row['time']} → {row['n']} hold(s)"
            )
        return found
