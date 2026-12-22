"""Calcul de distance géodésique via la formule de Haversine (pas de dep).

Utilisé par l'endpoint QR check-in salon (cf. `/api/checkin/`) pour vérifier
que le téléphone du client est bien physiquement au salon avant d'enregistrer
l'arrivée. Précision largement suffisante pour un rayon de 100 m à Bruxelles.
"""
from math import asin, cos, radians, sin, sqrt

EARTH_RADIUS_METERS = 6_371_000


def haversine_meters(lat1, lon1, lat2, lon2):
    lat1_r, lat2_r = radians(lat1), radians(lat2)
    dlat = radians(lat2 - lat1)
    dlon = radians(lon2 - lon1)
    a = sin(dlat / 2) ** 2 + cos(lat1_r) * cos(lat2_r) * sin(dlon / 2) ** 2
    return 2 * EARTH_RADIUS_METERS * asin(sqrt(a))
