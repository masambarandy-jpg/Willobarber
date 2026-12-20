# Blacklist clients

Le salon peut bannir un client problématique (no-show répétés, par exemple).
Un client banni ne peut plus prendre de rendez-vous. Son compte et son
historique sont conservés.

## Qui peut bannir

L'API autorise les rôles `barber` et `admin`, mais l'écran Clients de
l'application est réservé aux admins.

**V1 : seul l'admin bannit dans la pratique, les barbers y auront accès quand
l'écran Clients leur sera ouvert.**

## Règles

- Le ban vaut pour tout le salon, pas pour un seul barber.
- Seul un client ayant déjà eu un rendez-vous au salon peut être banni.
- Le motif est obligatoire. Il est visible par le salon, jamais affiché au
  client, qui voit seulement « Réservation impossible. Contactez le salon. »
- Les rendez-vous existants ne sont pas annulés : le salon les gère via
  l'annulation habituelle.
- Les commandes de la boutique restent possibles.
- Débannir efface le motif, la date et l'auteur du ban.

## Endpoints

| Méthode | URL | Rôle |
|---|---|---|
| POST | `/api/users/<id>/ban/` | Bannir (`reason` obligatoire) |
| POST | `/api/users/<id>/unban/` | Débannir |
| GET | `/api/users/banned/` | Lister les clients bannis |

## Tests

Depuis `backend/` : `pytest core/test_blacklist.py`
