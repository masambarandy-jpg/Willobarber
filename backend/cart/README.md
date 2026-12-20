# Panier multi-prestations (`cart`)

Réserver plusieurs créneaux (pour soi, ses enfants…) et les régler en **un seul
paiement Stripe**. Le panier **coexiste** avec le flow simple « 1 réservation =
1 paiement » de `core`, qui n'est pas modifié.

- API : `/api/cart/` ([urls.py](urls.py), [views.py](views.py))
- Issue du paiement : [payments.py](payments.py)
- Blocage des créneaux : [availability.py](availability.py)
- Emails : [emails.py](emails.py) (gabarit et envoi SendGrid de `core.emails`)
- Cron : [management/commands/expire_carts.py](management/commands/expire_carts.py)
- Mobile : `mobile/app/booking-cart/`, `mobile/contexts/BookingCartContext.tsx`,
  `bookingCartApi` dans `mobile/services/api.ts`

Ne pas confondre avec le panier **boutique** (`boutique`, `CartContext` côté mobile).

---

## 1. Modèles

```
core.User ──1───────N── Cart
                         │ status              open | checkout | paid | cancelled | expired
                         │ stripe_payment_intent_id   unique, NULL avant le checkout
                         │ total_amount        figé au checkout (calculé par le serveur)
                         │ expires_at          fin du blocage (open) / délai de paiement (checkout)
                         │ paid_at, refund_id  refund_id = remboursement auto + garde d'idempotence
                         │
                         │ contrainte : 1 seul panier open|checkout par utilisateur
                         │
                         └──1───N── CartItem
                                     │ service ──────► core.Service   (PROTECT)
                                     │ barber, date, time             (comme Reservation)
                                     │ beneficiary_name               (vide = le payeur)
                                     │ price_at_add                   (prix figé à l'ajout)
                                     │ is_held                        (créneau bloqué)
                                     │ reservation ──► core.Reservation (OneToOne, rempli au paiement)
                                     │
                                     │ contraintes :
                                     │  - unique (cart, barber, date, time)
                                     │  - unique (barber, date, time) WHERE is_held
                                     │    → un créneau n'est bloqué que par un seul panier
```

### Cycle de vie d'un panier

```
            add / remove item
              ┌─────────┐
              ▼         │
  (GET current) ──► open ──── checkout ────► checkout ── succeeded ──► paid
                    │  ▲                       │   │
       cancel /     │  └─── payment_failed ────┘   │ cancel / expire_carts
       expire_carts │       (PI annulé, rouvert)   │
                    ▼                              ▼
          cancelled | expired               cancelled | expired
```

Un paiement qui réussit alors que le panier est `cancelled`/`expired`, ou dont un
créneau a été pris entre-temps, est **remboursé intégralement et automatiquement**
(email au client et à l'admin). Si le remboursement échoue, l'alerte existante
de `core` est envoyée à `ADMIN_EMAIL` pour un traitement manuel.

### Blocage des créneaux (`is_held`)

| Panier | Le créneau reste bloqué… |
|---|---|
| `open` | jusqu'à `expires_at` = dernier ajout + **15 min** (`HOLD_MINUTES`) |
| `checkout` | **sans limite** : seul `expire_carts` le libère, après avoir vérifié le PaymentIntent chez Stripe (un 3DS lent ne doit pas perdre son créneau) |
| autre | libéré |

Les créneaux bloqués par les paniers des **autres** clients disparaissent des
disponibilités du flow simple (`core.views` → `held_times`, `is_slot_held`).

---

## 2. Endpoints

Authentification JWT (`Authorization: Bearer …`) sur tout, sauf le webhook.

| Méthode | URL | Permission | Rôle |
|---|---|---|---|
| GET | `/api/cart/current/` | `IsAuthenticated` | Panier actif, créé s'il n'existe pas |
| POST | `/api/cart/items/` | `IsAuthenticated` | Ajoute un item et bloque son créneau |
| DELETE | `/api/cart/items/<id>/` | `IsAuthenticated` + propriétaire | Retire un item (panier `open` uniquement) |
| POST | `/api/cart/checkout/` | `IsAuthenticated` | Fige le total, crée le PaymentIntent |
| POST | `/api/cart/cancel/` | `IsAuthenticated` | Annule le panier (et son PaymentIntent) |
| POST | `/api/cart/webhook/` | `AllowAny`, **signature Stripe** | Issue du paiement |

Corps de `POST /items/` :
`{"service_id": 3, "barber": "Willo", "date": "2027-01-15", "time": "10:30", "beneficiary_name": "Lucas"}`

Corps de `POST /checkout/` : `{}` (nouvelle carte) ou `{"payment_method_id": "pm_…"}`
(carte enregistrée du client, vérifiée côté serveur).

Codes utiles pour le mobile : `409` = conflit (créneau pris, panier figé en
paiement), `502` = Stripe indisponible (panier conservé, l'utilisateur peut réessayer).

---

## 3. Workflow complet

```
Mobile                          Backend                                Stripe
──────                          ───────                                ──────
GET  /cart/current/  ─────────► crée ou renvoie le panier open
POST /cart/items/    ─────────► vérifie le créneau (grille, fermeture,
                                congé, RDV, autres paniers) sous verrou
                                → CartItem(is_held=True), price_at_add
                                → expires_at = maintenant + 15 min
   (répété pour chaque prestation)

POST /cart/checkout/ ─────────► revérifie chaque créneau
                                status = checkout, total_amount = Σ price_at_add
                                expires_at = maintenant + 10 min
                                PaymentIntent(amount=total, ────────────► création
                                  metadata.kind=cart, cart_id)
                     ◄───────── client_secret + status
Paiement / 3DS dans l'app ──────────────────────────────────────────────► confirmation
                                                                         │
                                POST /api/cart/webhook/ ◄────────────────┘
                                payment_intent.succeeded :
                                  confirm_paid_cart()
                                  → 1 Reservation par item (status pending,
                                    paid_online). La 1re porte le PI et le
                                    total ; les suivantes pointent vers elle
                                    (parent_reservation, amount_paid=0)
                                  → points fidélité, panier paid
                                  → email de confirmation (un seul)
                                payment_intent.payment_failed :
                                  PI annulé chez Stripe, panier rouvert
                                  (créneaux toujours bloqués)
```

- **Carte enregistrée sans 3DS** : le PaymentIntent est confirmé directement au
  checkout (`status: succeeded`), `confirm_paid_cart` est appelé tout de suite ;
  le webhook qui arrive ensuite ne fait rien (idempotent).
- **Carte enregistrée avec 3DS** : le checkout renvoie `requires_action` et le
  mobile confirme le PaymentIntent.
- Le groupe de réservations réutilise `parent_reservation` de `core`, donc les
  remboursements, l'annulation en cascade, les frais tardifs et les stats
  existants fonctionnent sans modification.
- Les PaymentIntents hors panier (flow simple, boutique) qui arrivent sur ce
  webhook sont ignorés.

---

## 4. Variables d'environnement

### Backend (Railway)

| Variable | Nouvelle ? | Rôle pour le panier |
|---|---|---|
| `STRIPE_CART_WEBHOOK_SECRET` | **oui** | Secret de signature (`whsec_…`) de l'endpoint `/api/cart/webhook/`. Sans lui le webhook répond `503` |
| `STRIPE_SECRET_KEY` | non | PaymentIntents, remboursements, cartes enregistrées |
| `STRIPE_WEBHOOK_SECRET` | non | Webhook de `core` (remboursements), **distinct** de celui du panier |
| `DATABASE_URL` | non | Également nécessaire au service cron |
| `SENDGRID_API_KEY`, `SENDGRID_FROM_EMAIL` | non | Email de confirmation / remboursement |
| `ADMIN_EMAIL` | non | Alertes de remboursement automatique |
| `APP_URL` | non | Lien du bouton « Voir mes RDV » de l'email (à défaut : racine du site) |

### Mobile (au build)

| Variable | Rôle |
|---|---|
| `EXPO_PUBLIC_API_URL` | URL de l'API, suffixe `/api` inclus. **Si elle n'est pas définie, un build publié vise la production et le serveur de développement (`expo start`) vise `http://localhost:8000/api`.** Elle est inscrite dans le bundle au moment du build : un `mobile/.env` qui pointe vers `localhost` ne doit pas être présent lors d'un build de prod |

La clé publique Stripe est en dur dans `mobile/constants/index.ts`
(`STRIPE_PUBLISHABLE_KEY`, actuellement `pk_test_…`). Elle doit être du **même
mode** (test/live) que `STRIPE_SECRET_KEY` côté backend.

---

## 5. Cron `expire_carts`

```bash
python manage.py expire_carts            # toutes les 5 min
python manage.py expire_carts --dry-run  # affiche sans rien modifier ni appeler Stripe
```

**Fréquence recommandée : toutes les 5 minutes** (`*/5 * * * *`). C'est aussi le
minimum autorisé par les cron Railway.

| Panier dépassé | Action |
|---|---|
| `open` | → `expired`, créneaux libérés |
| `checkout`, PI `succeeded` | confirmé comme par le webhook (webhook perdu ou en retard) |
| `checkout`, PI `processing` | laissé tel quel, repris au passage suivant |
| `checkout`, PI `requires_*` | PI annulé chez Stripe, panier → `expired` |
| `checkout`, PI `canceled` ou absent | → `expired` |
| erreur Stripe | panier intact, repris au passage suivant |

**Sans cron**, les paniers `open` abandonnés cessent quand même de bloquer
l'agenda après 15 min (filet dans `availability.py`), mais :
- les paniers `checkout` abandonnés **bloquent leurs créneaux indéfiniment** ;
- un paiement dont le webhook est perdu n'est jamais transformé en réservations.

Le cron est donc indispensable en production.

---

## 6. Tester en local

### Backend

```bash
cd backend
source venv/bin/activate
export DEBUG=True
export STRIPE_SECRET_KEY=sk_test_…          # clé de test du compte Stripe
export STRIPE_CART_WEBHOOK_SECRET=whsec_…   # donné par `stripe listen`, voir plus bas
python manage.py migrate
python manage.py runserver 0.0.0.0:8000     # 0.0.0.0 pour un téléphone physique
```

### Webhook Stripe (terminal séparé)

```bash
stripe login
stripe listen \
  --events payment_intent.succeeded,payment_intent.payment_failed \
  --forward-to localhost:8000/api/cart/webhook/
```

`stripe listen` affiche un secret `whsec_…` à mettre dans
`STRIPE_CART_WEBHOOK_SECRET`, puis relancer `runserver`. Sans `stripe listen`,
un paiement réussi reste en `checkout` jusqu'au passage manuel de
`python manage.py expire_carts` (une fois les 10 min écoulées).

### Mobile

```bash
cd mobile
cp .env.example .env    # EXPO_PUBLIC_API_URL=http://localhost:8000/api
npx expo start --clear  # « w » pour le web
```

URL selon la cible : `localhost` (web, simulateur iOS), `10.0.2.2` (émulateur
Android), IP locale du Mac (téléphone physique). Voir `mobile/.env.example`.

### Tests automatisés

```bash
cd backend && python -m pytest          # 37 tests, `testpaths = cart` dans pytest.ini
cd mobile  && npm run test:e2e          # Playwright, app web sur http://localhost:8090
```

> Le dossier `tests/` est ignoré par git (`.gitignore`) : les specs Playwright
> ne sont pas versionnées et ne sont donc disponibles que sur la machine où
> elles ont été écrites.

### Cartes de test Stripe

| Carte | Comportement |
|---|---|
| `4242 4242 4242 4242` | Paiement accepté |
| `4000 0025 0000 3155` | 3DS exigé |
| `4000 0000 0000 0002` | Refusée → `payment_intent.payment_failed`, panier rouvert |

N'importe quelle date d'expiration **future** (ex. `12/34`) et n'importe quel CVC.

---

## 7. Points d'attention pour le déploiement

1. **Deux webhooks Stripe distincts**, avec deux secrets différents :
   `/api/payments/stripe-webhook/` (core, `STRIPE_WEBHOOK_SECRET`) et
   `/api/cart/webhook/` (panier, `STRIPE_CART_WEBHOOK_SECRET`). Inverser les
   secrets donne des `400 Signature invalide`.
2. **Migrations** : `core.views` importe `cart.availability`. Les migrations
   `cart` (0001 à 0003) doivent donc être appliquées avant que le serveur ne
   réponde, sinon même le flow simple échoue. Le `startCommand` de
   `railway.toml` lance déjà `migrate` avant gunicorn.
3. **Cron = service Railway séparé.** Un cron Railway lance la commande de
   démarrage du service et attend qu'elle se termine. Or `railway.toml` (lu par
   tout service dont le dossier racine est `backend/`) impose
   `migrate && … && gunicorn`, qui ne se termine jamais, et la configuration du
   fichier prime sur celle du dashboard. Le service cron doit donc exécuter
   `python manage.py expire_carts` sans reprendre ce `startCommand` (voir
   `DEPLOYMENT_CART.md`).
4. **Mode Stripe cohérent** : `STRIPE_SECRET_KEY` (backend), la clé publique
   (mobile) et l'endpoint webhook doivent tous être en test, ou tous en live.
   Le secret webhook d'un endpoint en mode test ne valide pas les événements live.
5. **Ordre de mise en production** : backend (migrations + variables) et
   webhook Stripe d'abord, build mobile ensuite. Un mobile qui appelle
   `/api/cart/` sur un backend sans le module reçoit des 404.
6. **Webhook non configuré** : il répond `503` et Stripe réessaie pendant
   plusieurs jours. `expire_carts` rattrape aussi les paiements réussis. Un
   oubli n'entraîne donc pas de perte de paiement, mais les réservations
   n'apparaissent qu'avec du retard.
7. **Un seul worker gunicorn** (`railway.toml`) : les emails partent dans des
   threads après le commit. Un redéploiement au mauvais moment peut faire
   perdre un email, mais jamais une réservation.
