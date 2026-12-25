# WilloBarber — Site vitrine (parking)

Site statique client en attente de branchement au backend Django Railway.

## Pages

- `index.html` — Landing (hero, prestations, équipe, avis, CTA)
- `booking.html` — Flow de réservation (service → barbier → date/heure)
- `payment.html` — Paiement acompte
- `confirmation.html` — Confirmation RDV
- `mon-espace.html` — Espace client (prochain RDV, historique, favoris)

## État actuel

**Phase 1a — auth branchée.** Login + register + logout + garde `/mon-espace` tapent le backend Django prod via JWT (`willo_access` / `willo_refresh` en localStorage). Les autres flows (booking, payment, prochain RDV) restent sur `willo_booking` localStorage en attendant la phase 1b / 1c.

## Modules JS partagés

- `js/config.js` — `window.WILLO_CONFIG` : URL de base API, téléphone du salon pour les messages d'activation. À charger en premier.
- `js/api.js` — `window.WilloAPI` : `login`, `register`, `me`, `logout`, `authFetch` (retry 1× après refresh JWT sur 401), `isAuthenticated`. Toutes les fonctions retournent `{ok, data}` ou `{ok:false, error}` avec un message FR.
- `js/auth.js` — `window.WilloAuth` : helpers UI pour la modale login/register, garde `renderAuthState()`, `handleLogout()`.

## Tester en local

```bash
cd site && python3 -m http.server 8000
```

Puis ouvrir `http://localhost:8000` dans un navigateur. **Ouvrir le fichier directement (`file://`) ne marche pas pour tester l'auth** : l'origine `null` n'est pas whitelistée dans le CORS Django (le regex côté backend autorise `localhost` + `127.0.0.1`).

Scénarios de smoke test (phase 1a) :

1. Login avec `willo@willobarber.fr` / `Willo2026!` → chip user en haut avec "Willo".
2. Login avec email bidon → bannière "Email ou mot de passe incorrect".
3. Logout → chip disparaît, bouton "Se connecter" réapparaît. Le refresh token est blacklisté côté backend (fire-and-forget).
4. Accès direct à `mon-espace.html` sans login → redirection vers `index.html?login=1` qui rouvre la modale.
5. Après login, `mon-espace.html` affiche "Bonjour <prenom>".

## Prochaines étapes (chantier #21)

Phase 1b (2j) — Brancher le flow réservation :
- Liste prestations → GET `/api/services/`
- Création RDV (pending_payment) → POST `/api/reservations/`
- PaymentIntent Stripe inline sur `payment.html`
- Confirmation lue depuis `/api/reservations/<id>/`

Phase 1c (1-2j) — Remplir `mon-espace.html` depuis le backend :
- Prochain RDV, historique, favoris, points fidélité → GET `/api/reservations/?user=me`, `/api/fidelity/me/`
- Facture → GET `/api/reservations/<id>/acompte-invoice/`

Phase 2 (1j) — Déploiement Netlify, DNS vers `willobarber.be` (ou domaine choisi), autoriser le domaine dans `CORS_ALLOWED_ORIGINS` Railway.

**Pas de dashboard admin web** — décision du 2026-12-24 : Willo pilote depuis l'app mobile sur iPad.
