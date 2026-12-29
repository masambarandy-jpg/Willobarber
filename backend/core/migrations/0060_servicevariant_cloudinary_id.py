"""Chantier "admin variantes" — tracker le public_id Cloudinary.

L'admin mobile (chantier CRUD variantes) remplace la photo d'une variante
depuis l'app : on a besoin du `public_id` pour appeler `destroy()` sur
l'ancien asset et éviter d'accumuler des images orphelines sur Cloudinary.
Même pattern que `User.profile_picture_cloudinary_id` (migration 0054).
"""
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0059_reservation_variant'),
    ]

    operations = [
        migrations.AddField(
            model_name='servicevariant',
            name='image_cloudinary_id',
            field=models.CharField(blank=True, default='', max_length=255),
        ),
    ]
