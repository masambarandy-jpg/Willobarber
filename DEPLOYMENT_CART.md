# Déploiement du panier multi-prestations — checklist Railway

Branche : `feat/panier-multi-prestations`. Documentation technique :
[backend/cart/README.md](backend/cart/README.md).

Domaine de production : `https://willobarber-production-6951.up.railway.app`

Faire les étapes **dans l'ordre** : backend et Stripe d'abord, mobile ensuite.

---

## 0. Avant de merger

- [ ] `cd backend && python -m pytest` → 37 tests au vert
- [ ] Choisir le mode Stripe de la mise en ligne (**test** ou **live**) et s'y
      tenir pour les étapes 2 à 5 : clé secrète, endpoint webhook, secret de
      signature et clé publique mobile doivent tous être du même mode

## 1. Variables d'environnement

- [ ] **`SECRET_KEY` à définir dans Railway AVANT le déploiement.** `settings.py`
      n'a plus de valeur par défaut : sans cette variable, le backend (et le
      service cron) plantent au démarrage (`KeyError: 'SECRET_KEY'`).
  - Générer une nouvelle valeur :
    `python -c "from django.core.management.utils import get_random_secret_key; print(get_random_secret_key())"`
  - Railway → service backend → Variables → `SECRET_KEY` = la nouvelle valeur
    (ne jamais la versionner)
  - ⚠️ Changer la clé **déconnecte tous les utilisateurs** : les JWT
    (SimpleJWT les signe avec `SECRET_KEY`) et les liens de réinitialisation
    de mot de passe déjà envoyés deviennent invalides. Chacun devra se
    reconnecter une fois.
- [ ] **`ALLOWED_HOSTS` à définir dans Railway AVANT le déploiement.** Il n'y a
      plus de valeur par défaut `*` : sans cette variable, toutes les requêtes
      (API, landing, webhooks Stripe) reçoivent une **400**.
      Valeur : `willobarber-production-6951.up.railway.app` (plus tout domaine
      personnalisé), sans `https://`, séparés par des virgules
- [ ] **`CORS_ALLOWED_ORIGINS`** dans Railway : origines web autorisées à
      appeler l'API depuis un navigateur (app web Expo / Netlify), avec
      `https://`, séparées par des virgules, ex. `https://willobarber.netlify.app`.
      L'app native n'est pas concernée par CORS
- [ ] Ne **pas** définir `DEBUG=True` sur Railway (cela ouvrirait aussi
      `localhost` dans `ALLOWED_HOSTS` et CORS)
- [ ] Railway → service backend → Variables : créer `STRIPE_CART_WEBHOOK_SECRET`
      (valeur provisoire possible, remplacée à l'étape 2)
- [ ] Vérifier que les variables existantes sont présentes : `STRIPE_SECRET_KEY`,
      `STRIPE_WEBHOOK_SECRET`, `DATABASE_URL`, `SENDGRID_API_KEY`, `ADMIN_EMAIL`,
      `APP_URL`

## 2. Webhook Stripe

- [ ] Dashboard Stripe → Développeurs → Webhooks → **Ajouter un endpoint**
      (un endpoint **nouveau et distinct** de celui de core) :
  - URL : `https://willobarber-production-6951.up.railway.app/api/cart/webhook/`
  - Événements : `payment_intent.succeeded`, `payment_intent.payment_failed`
- [ ] Copier le **signing secret** (`whsec_…`) de cet endpoint dans
      `STRIPE_CART_WEBHOOK_SECRET` sur Railway
- [ ] Ne pas réutiliser le secret de l'endpoint core
      (`/api/payments/stripe-webhook/`, `STRIPE_WEBHOOK_SECRET`)

## 3. Déploiement et migrations

- [ ] Merger, puis laisser Railway redéployer le backend
- [ ] Migrations : le `startCommand` de `backend/railway.toml` lance déjà
      `python manage.py migrate` avant gunicorn. Vérifier dans les logs de
      déploiement :
      ```
      Applying cart.0001_initial... OK
      Applying cart.0002_cartitem_is_held_cartitem_unique_held_slot... OK
      Applying cart.0003_cart_refund_id... OK
      ```
      Si ces lignes n'apparaissent pas : `python manage.py migrate cart`
- [ ] `GET /api/cart/current/` sans token → `401` (le module répond et est protégé)

> Les migrations sont obligatoires même pour le flow simple : `core.views`
> importe `cart.availability`.

## 4. Cron `expire_carts`

- [ ] Créer un **nouveau service** dans le projet Railway, à partir du même
      dépôt, avec le dossier racine `backend/`
- [ ] Lui donner les mêmes variables que le backend (au minimum `DATABASE_URL`,
      `STRIPE_SECRET_KEY`, `SECRET_KEY`, `SENDGRID_API_KEY`,
      `SENDGRID_FROM_EMAIL`, `ADMIN_EMAIL`, `APP_URL`), idéalement par
      références de variables vers le service backend
- [ ] Commande de démarrage : `python manage.py expire_carts`
- [ ] Planification (Settings → Cron Schedule) : `*/5 * * * *` (toutes les 5 min)
- [ ] ⚠️ **Le service cron ne doit pas appliquer `backend/railway.toml`.** Ce
      fichier impose `migrate && collectstatic && … && gunicorn`, qui ne se
      termine jamais, et il prime sur la commande saisie dans le dashboard.
      Dans les réglages du service cron, pointer le fichier config-as-code
      vers un autre chemin (ou aucun) pour que `expire_carts` soit bien la
      commande lancée. *À vérifier dans l'interface Railway lors de la mise en place.*
- [ ] Après 5 min, logs du service cron :
      `expire_carts : open_expired=… · checkout_expired=… · confirmed=… · skipped=… · errors=0`
- [ ] Vérifier que chaque exécution **se termine** (statut Completed), sinon
      Railway saute les exécutions suivantes

## 5. Build mobile

- [ ] `EXPO_PUBLIC_API_URL` : pour un build de prod, ne **pas** la définir (l'app
      vise alors la prod par défaut) ou la définir à
      `https://willobarber-production-6951.up.railway.app/api`
- [ ] Vérifier qu'aucun `mobile/.env` local (`http://localhost:8000/api`) n'est
      présent lors du build ou de l'export web : la valeur est inscrite dans
      le bundle au build
- [ ] `STRIPE_PUBLISHABLE_KEY` (`mobile/constants/index.ts`) du même mode que
      `STRIPE_SECRET_KEY` (aujourd'hui `pk_test_…`)

## 6. Smoke test après déploiement

Avec un compte client de test, en mode Stripe test :

- [ ] Ajouter **2 prestations** au panier (dont une avec un bénéficiaire, ex. « Lucas »)
- [ ] Avec un autre compte, vérifier que ces créneaux n'apparaissent plus comme disponibles
- [ ] Checkout avec la carte `4242 4242 4242 4242`, une date d'expiration future
      (ex. `12/34`) et n'importe quel CVC
- [ ] Écran de succès affiché, et 2 RDV visibles dans « Mes rendez-vous »
- [ ] Stripe → Webhooks → endpoint panier : événement `payment_intent.succeeded`
      reçu avec une réponse **200**
- [ ] Email de confirmation reçu (un seul pour tout le panier)
- [ ] Refus : carte `4000 0000 0000 0002` → message d'erreur, panier toujours
      présent avec ses créneaux
- [ ] Flow simple (1 réservation sans panier) toujours fonctionnel
- [ ] Nettoyer : annuler les RDV de test

## Retour arrière

- Le flow simple ne dépend pas du panier côté mobile : désactiver l'entrée
  « Ajouter au panier » suffit côté app.
- Côté backend, **ne pas revenir en arrière sur les migrations `cart`** tant
  que du code qui importe `cart.availability` est déployé.
- Désactiver l'endpoint webhook dans Stripe plutôt que de le supprimer, pour
  garder l'historique des événements.
