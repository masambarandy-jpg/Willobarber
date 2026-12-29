"""Chantier "service variantes V1.5" partie 1/2 — table ServiceVariant + seed.

Seed gracieux : si aucun Service nommé "Signature" n'existe (DB fraîche de
test, par ex.), on skip le seed sans faire exploser la migration.
"""
import cloudinary.models
from django.db import migrations, models


SIGNATURE_VARIANTS = [
    ('Taper bas', 'Fondu discret'),
    ('Taper mid', 'Fondu moyen'),
    ('Taper haut', 'Fondu marqué'),
    ('Burst fade', 'Autour de l\'oreille'),
    ('Drop fade', 'Descendant sur la nuque'),
]


def seed_signature_variants(apps, schema_editor):
    Service = apps.get_model('core', 'Service')
    ServiceVariant = apps.get_model('core', 'ServiceVariant')
    signature = Service.objects.filter(name='Signature').first()
    if signature is None:
        # DB fraîche sans catalogue seedé : rien à faire.
        return
    for order, (name, description) in enumerate(SIGNATURE_VARIANTS):
        ServiceVariant.objects.get_or_create(
            service=signature,
            name=name,
            defaults={
                'description': description,
                'display_order': order,
                'is_active': True,
            },
        )


def unseed_signature_variants(apps, schema_editor):
    ServiceVariant = apps.get_model('core', 'ServiceVariant')
    names = [n for n, _ in SIGNATURE_VARIANTS]
    ServiceVariant.objects.filter(service__name='Signature', name__in=names).delete()


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0057_barbers_fk_cleanup'),
    ]

    operations = [
        migrations.CreateModel(
            name='ServiceVariant',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('name', models.CharField(max_length=80)),
                ('description', models.CharField(blank=True, max_length=200)),
                ('image', cloudinary.models.CloudinaryField(blank=True, max_length=255, null=True, verbose_name='image')),
                ('display_order', models.PositiveSmallIntegerField(default=0)),
                ('is_active', models.BooleanField(default=True)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('service', models.ForeignKey(on_delete=models.deletion.CASCADE, related_name='variants', to='core.service')),
            ],
            options={
                'ordering': ['display_order', 'id'],
            },
        ),
        migrations.RunPython(seed_signature_variants, unseed_signature_variants),
    ]
