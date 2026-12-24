# WilloBarber — Site vitrine (parking)

Site statique client en attente de branchement au backend Django Railway.

## Pages

- `index.html` — Landing (hero, prestations, équipe, avis, CTA)
- `booking.html` — Flow de réservation (service → barbier → date/heure)
- `payment.html` — Paiement acompte
- `confirmation.html` — Confirmation RDV
- `mon-espace.html` — Espace client (prochain RDV, historique, favoris)

## État actuel

**Parqué, non actif.** Les pages utilisent `localStorage` comme stockage temporaire côté navigateur. Pas encore branchées sur l'API Django Railway.

## Prochaines étapes (chantier #21)

Phase 1 (2-3j) — Remplacer tous les `localStorage` par des appels API JWT contre le backend prod :
- Login / Register → POST `/api/auth/login/` et `/api/auth/register/`
- Liste prestations → GET `/api/services/`
- Création RDV → POST `/api/reservations/`
- Historique → GET `/api/reservations/?user=me`
- Facture → GET `/api/reservations/<id>/invoice/`

Phase 2 (1j) — Déploiement Netlify, DNS vers `willobarber.be` (ou domaine choisi), autoriser le domaine dans `CORS_ALLOWED_ORIGINS` Railway.

**Pas de dashboard admin web** — décision du 2026-12-24 : Willo pilote depuis l'app mobile sur iPad.
