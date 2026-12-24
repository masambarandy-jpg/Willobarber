"""Seed des services WilloBarber de base + Barbershop + 3 Barbers (Willo,
Malik, Idris).

Usage (console Railway du service backend, après deploy des migrations) :

    python manage.py seed_initial_services

Idempotente : rejouable sans doubler les lignes (lookup par nom).
Ne crée JAMAIS de migration ni ne modifie le schéma — se contente de
peupler ce qui manque selon models.py.
"""
from decimal import Decimal

from django.core.management.base import BaseCommand
from django.db import transaction

from core.models import Barber, Barbershop, Service, User

SALON_NAME = 'WilloBarber'
SALON_ADDRESS = 'Rue Auguste van Zande 78, 1082 Berchem-Sainte-Agathe'
SALON_PHONE = ''

# (name, category, duration_min, price_eur) — depuis le site HTML Randy.
SERVICES = [
    ('Signature WilloBarber', 'coupe_homme', 45, Decimal('45.00')),
    ("Taille & rasage à l'ancienne", 'barbe', 30, Decimal('28.00')),
    ('Le Rituel', 'package', 75, Decimal('50.00')),
    ('Coupe express', 'coupe_homme', 25, Decimal('28.00')),
    ('Camouflage gris', 'coloration', 40, Decimal('35.00')),
    ('Soin du visage', 'soin', 30, Decimal('32.00')),
    ('Coupe enfant \u221215 ans', 'enfant', 25, Decimal('15.00')),
    ('Coupe enfant +15 ans', 'enfant', 30, Decimal('20.00')),
]

BARBERS = [
    {
        'name': 'Willo',
        'role': 'Fondateur & Master Barber',
        'status': 'Actif',
        'specialties': ['Fade', 'Texturé', 'Rasoir'],
    },
    {
        'name': 'Malik',
        'role': 'Barbier senior',
        'status': 'Actif',
        'specialties': ['Barbe', 'Rasage', 'Classique'],
    },
    {
        'name': 'Idris',
        'role': 'Barbier & coloriste',
        'status': 'Actif',
        'specialties': ['Color', 'Crop', 'Soin'],
    },
]


def _resolve_owner(stdout):
    """Fallback en 4 étapes, en loggant laquelle a matché."""
    user = User.objects.filter(email='masamba.randy@gmail.com').first()
    if user:
        stdout.write(f'Owner Barbershop : {user.email} (match email Randy)')
        return user
    user = User.objects.filter(role='admin').first()
    if user:
        stdout.write(f'Owner Barbershop : {user.email or user.username} (match role=admin)')
        return user
    user = User.objects.filter(is_superuser=True).first()
    if user:
        stdout.write(f'Owner Barbershop : {user.email or user.username} (match is_superuser)')
        return user
    return None


class Command(BaseCommand):
    help = 'Seed idempotent du Barbershop, des 8 services de base et des 3 barbers WilloBarber.'

    @transaction.atomic
    def handle(self, *args, **options):
        owner = _resolve_owner(self.stdout)
        if owner is None:
            self.stderr.write(
                'Aucun User admin trouvé — créer un compte admin d\'abord via '
                "l'admin Django (makesuperuser ou createsuperuser)."
            )
            return

        barbershop, created = Barbershop.objects.get_or_create(
            name=SALON_NAME,
            defaults={
                'address': SALON_ADDRESS,
                'phone': SALON_PHONE,
                'owner': owner,
            },
        )
        if created:
            self.stdout.write(f'Created Barbershop: {barbershop.name}')
        else:
            self.stdout.write(f'Skipped (already exists): Barbershop {barbershop.name}')

        services_created = 0
        services_skipped = 0
        for name, category, duration, price in SERVICES:
            _, was_created = Service.objects.get_or_create(
                name=name,
                defaults={
                    'category': category,
                    'duration': duration,
                    'price': price,
                    'barbershop': barbershop,
                },
            )
            if was_created:
                self.stdout.write(
                    f'Created Service: {name} ({price} EUR, {duration} min)'
                )
                services_created += 1
            else:
                self.stdout.write(f'Skipped (already exists): {name}')
                services_skipped += 1

        # La migration 0018_barber seede déjà « Willo Diallo », « Malik Haddad »
        # et « Idris Camara ». On matche sur le prénom pour ne pas dupliquer, et
        # on ne touche pas aux lignes existantes (seed, pas update).
        barbers_created = 0
        barbers_skipped = 0
        for spec in BARBERS:
            existing = Barber.objects.filter(name__icontains=spec['name']).first()
            if existing:
                self.stdout.write(
                    f'Skipped (already exists): Barber matching "{spec["name"]}" '
                    f'→ {existing.name}'
                )
                barbers_skipped += 1
            else:
                Barber.objects.create(
                    name=spec['name'],
                    role=spec['role'],
                    status=spec['status'],
                    specialties=spec['specialties'],
                )
                self.stdout.write(f'Created Barber: {spec["name"]} ({spec["role"]})')
                barbers_created += 1

        total_services = len(SERVICES)
        total_barbers = len(BARBERS)
        self.stdout.write('')
        self.stdout.write(
            f'Services: {services_created} created, {services_skipped} skipped '
            f'on {total_services} total'
        )
        self.stdout.write(
            f'Barbers:  {barbers_created} created, {barbers_skipped} skipped '
            f'on {total_barbers} total'
        )
