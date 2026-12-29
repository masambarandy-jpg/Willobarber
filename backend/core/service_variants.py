"""Chantier "service variantes V1.5" partie 1/2 — catalogue.

Willo saisit ses variantes de coupes (ex. Signature → Taper bas / Taper mid /
Taper haut / Burst fade / Drop fade) depuis l'admin Django. L'UI mobile et
site consomme ensuite `/api/services/` qui expose `variants` en nested.

Pas de FK depuis Reservation en V1.5 : on ne persiste pas encore le choix
client. Un éventuel `reservation.variant` viendra au chantier 2 avec l'UI.
"""
from cloudinary.models import CloudinaryField
from django.db import models

from .models import Service


class ServiceVariant(models.Model):
    service = models.ForeignKey(
        Service,
        related_name='variants',
        on_delete=models.CASCADE,
    )
    name = models.CharField(max_length=80)
    description = models.CharField(max_length=200, blank=True)
    # Photo optionnelle : Willo l'ajoutera via l'admin, plus tard.
    image = CloudinaryField('image', blank=True, null=True)
    # `public_id` Cloudinary de l'image courante, utilisé par l'admin mobile
    # pour `destroy()` l'ancien asset au remplacement (migration 0060).
    image_cloudinary_id = models.CharField(max_length=255, blank=True, default='')
    display_order = models.PositiveSmallIntegerField(default=0)
    is_active = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['display_order', 'id']

    def __str__(self):
        return f"{self.service.name} — {self.name}"
