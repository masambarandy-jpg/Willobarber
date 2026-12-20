# Walk-in : RDV rapide et comptes légers

Un client arrive ou téléphone sans compte. Le coiffeur crée son RDV depuis le
planning avec un prénom et un numéro ; un **compte léger** (`walk_in`) est créé.
Le client peut ensuite l'**activer** grâce à un lien reçu par email ou SMS, et
retrouver ses points et son historique.

| Rôle | Fichier |
|---|---|
| Endpoints et page | [walk_in.py](walk_in.py), [templates/activation.html](templates/activation.html) |
| Compte, token, unicité du numéro | [models.py](models.py) (`User`), [phone.py](phone.py) |
| Envois | [emails.py](emails.py) (`render_activation_email`), [sms.py](sms.py) (`send_activation_sms`) |
| Migrations | `0043_user_walk_in_account`, `0044_backfill_phone_e164` |
| Mobile | `app/coiffeur/planning.tsx`, `components/coiffeur/DaySchedule.tsx`, `components/coiffeur/QuickBookingModal.tsx`, `hooks/useQuickBooking.ts` |

## Workflow

```
Planning (vue Jour) ── créneau libre ──► modal « Nouveau RDV »
      │
      ▼
POST /api/reservations/quick-create/
      ├─ numéro inconnu ───────────────► compte walk_in + RDV confirmé
      ├─ numéro connu, même prénom ────► RDV rattaché au compte existant
      └─ numéro connu, autre prénom ───► 409 name_mismatch
                                          └─ « C'est bien lui » : même requête + confirm_existing
      ▼
POST /api/clients/<id>/send-activation-link/
      ├─ automatique si un email a été saisi dans le modal → email
      └─ bouton 📧 du planning → SMS
      ▼
GET  /api/auth/activate/page/?user_id=…&token=…   (page ouverte par le client)
      ▼
compte active, username = email ──► connexion normale (POST /api/auth/login/)
```

## Endpoints

Erreurs : `{"error": "message", "code": "…"}`.

### `POST /api/reservations/quick-create/` — barbier ou gérant

```json
{
  "first_name": "Lucas", "phone": "0470 11 22 33", "service_id": 1,
  "date": "2026-12-23", "time": "14:30",
  "barber": "Willo", "confirm_existing": false
}
```

`barber` : `Willo`, `Malik` ou `Idris`. Facultatif pour un gérant (agenda par
défaut : Willo), obligatoire pour un compte `role=barber`.

Réponse `201` : `reservation_id`, `user_id`, `user_first_name`,
`user_was_existing`, `user_account_status`.

| Code | HTTP | Cause |
|---|---|---|
| `invalid_data` | 400 | Champ manquant ou mal formé (`details`) |
| `invalid_phone` | 400 | Numéro vide ou non reconnu |
| `barber_required` | 400 | Compte barbier sans `barber` |
| `past_date` | 400 | Jour déjà passé |
| `staff_phone` | 400 | Numéro d'un membre de l'équipe |
| `service_not_found` | 404 | Prestation inconnue |
| `slot_taken` | 409 | Créneau réservé, ou bloqué par un panier |
| `name_mismatch` | 409 | Numéro connu sous un autre prénom (`existing_first_name`, `existing_last_name`) |

### `POST /api/clients/<id>/send-activation-link/` — barbier ou gérant

Corps `{"email": "lucas@example.com"}` : envoi par email. Corps vide : SMS au
numéro du client. L'adresse n'est pas enregistrée sur le compte.

Réponse `200` : `activation_link_sent`, `channel` (`email`, `sms` ou `null`),
`expires_at`. **Un envoi raté répond aussi 200**, avec `activation_link_sent: false`.

Erreurs : `client_not_found` (404), `already_active` (400), `invalid_data` (400).

### `POST /api/auth/activate/` — public

Corps : `user_id`, `token`, `email`, `password`. Erreurs (400) : `invalid_token`,
`already_active`, `email_taken`, `weak_password`, `invalid_data`.

### `GET|POST /api/auth/activate/page/` — public

Page HTML du lien, avec les mêmes règles que l'endpoint ci-dessus. L'afficher ne
consomme pas le token (les messageries ouvrent les liens pour un aperçu).

## Variables d'environnement

| Variable | Rôle |
|---|---|
| `SENDGRID_API_KEY` | Obligatoire pour les emails |
| `SENDGRID_FROM_EMAIL` | Expéditeur, **vérifié dans SendGrid** (sinon 403) |
| `SENDGRID_FROM_NAME` | Nom affiché (défaut : WilloBarber) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_PHONE_NUMBER` | Les trois sont obligatoires pour les SMS |

Sans ces variables, les RDV se créent normalement ; seul le lien ne part pas.

## Tester en local

```bash
# API (SendGrid et Twilio mockés) — depuis backend/
python -m pytest core/test_walk_in.py core/test_walk_in_api.py cart

# E2E — depuis mobile/
npm run test:e2e:walk-in
```

Les E2E lancent eux-mêmes un vrai Django (port 8001) et l'app web (port 8091),
sur une base SQLite temporaire. Aucun email ni SMS ne part : les envois sont lus
dans une boîte en mémoire. `python` doit être l'environnement où
`backend/requirements.txt` est installé.

- Specs et serveur de test : `mobile/tests/e2e/walk-in/`
- Captures : `mobile/tests/screenshots/walk-in/`
- Ces deux dossiers sont ignorés par git (règle `tests/` du `.gitignore` racine).
- macOS 12 : Playwright n'y publie plus de Chromium. Indiquer un navigateur déjà
  installé avec `PLAYWRIGHT_CHROMIUM_PATH=/chemin/vers/l'exécutable`.

Pour essayer à la main : backend avec `DEBUG=True`, puis l'app avec
`EXPO_PUBLIC_API_URL=http://localhost:8000/api npx expo start --web`. L'écran
gérant se connecte toujours avec le username `willo` : créer ce compte avec
`role=admin`.

## Cas limites couverts

- **Même numéro, formats différents** (`0470 11 22 33`, `+32470112233`…) : un
  seul client, grâce à `phone_e164`. Un numéro sans préfixe est lu comme belge :
  un `06…` français sans `+33` est refusé.
- **Prénoms** : accents, casse et tirets ignorés (`Jean-Noël` = `jean noel`).
- **Deux réservations simultanées** : une seule passe ; pour l'autre, rien n'est
  créé, client compris.
- **Horaires** : le salon peut réserver hors horaires, ainsi que la demi-heure en
  cours (le client est déjà là).
- **Client supprimé par le salon** : restauré s'il revient.
- **Points fidélité** : crédités au client, retirés en cas d'annulation.
- **Lien** : valable 7 jours, utilisable une fois ; un nouvel envoi annule le
  précédent. Seul le hash du token est en base.
- **Connexion** : la casse de l'email est ignorée, sauf si deux comptes ne
  diffèrent que par elle.
- **Aucun RDV en base** : le planning affiche la démo, mais les créneaux restent
  réservables.

## Limites connues

- Le planning reconnaît un compte walk-in au préfixe `walkin-` de son username :
  l'API des RDV n'expose pas `account_status`.
- `GET /api/reservations/` ne renvoie pas l'agenda du salon à un compte
  `role=barber`. Le planning est donc réservé au gérant, même si `quick-create`
  accepte ce rôle.
