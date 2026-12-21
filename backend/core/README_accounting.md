# Pré-comptabilité (Accountable)

Journal des ventes du salon par période, en PDF et CSV, envoyé par email à
l'adresse d'import Accountable.

**V1 : rendez-vous coiffure uniquement. Les ventes de la boutique n'y sont pas
et doivent être déclarées à part.**

## Lancer manuellement

Depuis `backend/` :

```bash
python manage.py export_accounting_summary                       # mois précédent
python manage.py export_accounting_summary --period=quarterly    # trimestre précédent
python manage.py export_accounting_summary --month=2026-11
python manage.py export_accounting_summary --quarter=2026-Q4
python manage.py export_accounting_summary --month=2026-11 --dry-run
```

`--dry-run` écrit les fichiers dans `/tmp` sans envoyer d'email. Il fonctionne
sans SendGrid ni `ACCOUNTING_EMAIL_TO`.

⚠️ Chaque lancement sans `--dry-run` envoie un nouvel email : relancer une
période déjà envoyée crée un doublon dans Accountable.

## Règle d'encaissement

On compte ce qui a été réellement encaissé, à la date du rendez-vous (pas à la
date du paiement). `total` = prix du service × `child_count`.

| `payment_status` | Paiement Stripe (`payment_intent_id`) | Compté |
|---|---|---|
| `unpaid` | oui | `amount_paid` en ligne |
| `paid_onsite` | oui | 5 € (`ACOMPTE_FIXE`) en ligne, `total` − 5 € en espèces ou carte |
| `paid_online` | oui | `amount_paid` en ligne (acompte ou totalité), plafonné à `total` |
| `paid_online` | non | `total` en ligne (RDV rattaché à un panier) |
| `paid_onsite` | non | `total` en espèces ou carte |
| `unpaid` | non | rien |

- Un rendez-vous annulé n'est jamais compté.
- Groupe d'enfants : si le rendez-vous principal est payé, il couvre tout le
  groupe et les autres ne sont pas recomptés.
- Payé au salon sans moyen renseigné : classé dans « Non précisé ».
- `unpaid` avec un paiement Stripe mais sans `amount_paid` : non compté.
- TVA de 21 %, calculée sur le total TTC de la période.

## Format des fichiers

**PDF** : coordonnées du salon, total HTVA / TVA / TTC, ventes par moyen de
paiement et par catégorie. Un acompte en ligne soldé au salon compte dans deux
moyens de paiement : la somme des nombres peut dépasser le nombre de rendez-vous.

**CSV** : UTF-8, séparateur virgule, point décimal, une ligne par rendez-vous.
Colonnes : `date`, `service`, `category`, `price_ttc`, `price_htva`, `tva`,
`payment_method`, `payment_status`.

- `price_ttc` est le montant encaissé, pas le prix affiché du service.
- `payment_method` vaut `online+cash` ou `online+card` pour un acompte soldé au salon.
- La TVA est arrondie par ligne : la somme des lignes peut différer de quelques
  centimes du PDF, qui fait foi.

## Variables d'environnement

| Variable | Rôle |
|---|---|
| `ACCOUNTING_EMAIL_TO` | Adresse d'import Accountable. **Obligatoire** : sans elle, l'envoi est refusé |
| `ACCOUNTING_EMAIL_CC` | Copie. À défaut : `ADMIN_EMAIL` |
| `SALON_ADDRESS` | Adresse du salon |
| `SALON_BCE` | Numéro BCE |
| `SALON_VAT_NUMBER` | Numéro de TVA |
| `SENDGRID_API_KEY`, `SENDGRID_FROM_EMAIL` | Envoi. L'expéditeur doit être vérifié dans SendGrid |

Une variable `SALON_*` absente apparaît « À configurer » dans le PDF.

## Cron Railway

À configurer à la main dans Railway, rien n'est automatisé dans le dépôt.

1. Créer un **nouveau service** à partir du même dépôt, dossier racine `backend/`.
2. Lui donner les variables ci-dessus, plus `SECRET_KEY`, `DATABASE_URL` et
   `ADMIN_EMAIL`, idéalement par référence au service backend.
3. Commande de démarrage et planification (heure UTC), **une seule des deux** :

   | Rythme | Commande | Cron Schedule |
   |---|---|---|
   | Mensuel | `python manage.py export_accounting_summary --period=monthly` | `0 6 3 * *` |
   | Trimestriel | `python manage.py export_accounting_summary --period=quarterly` | `0 6 3 1,4,7,10 *` |

   Activer les deux enverrait les mêmes ventes deux fois. Le 3 du mois laisse
   deux jours pour marquer les derniers rendez-vous comme payés.
4. ⚠️ **Le service cron ne doit pas appliquer `backend/railway.toml`** : son
   `startCommand` lance gunicorn et prime sur le dashboard. Même réglage que
   pour `expire_carts`, voir `DEPLOYMENT_CART.md`, section 4.
5. Avant d'activer le cron, vérifier un mois avec `--dry-run`, puis faire un
   premier envoi avec `ACCOUNTING_EMAIL_TO` réglé sur sa propre adresse.

### Suivre les exécutions

Chaque ligne de log commence par `[ACCOUNTING]`. Un envoi réussi se termine par :

```
[ACCOUNTING] OK envoyé à … (SendGrid 202). novembre 2026 : 42 RDV, 1050,00 € TTC
```

`202` signifie que SendGrid a accepté l'email, pas qu'Accountable l'a importé.
En cas d'échec, la commande sort en erreur avec un message `[ACCOUNTING]` ; il
n'y a pas de nouvel essai automatique. Corriger la cause, puis relancer avec
`--month` ou `--quarter`.

## À valider avec le comptable

- Les sommes conservées sur un rendez-vous annulé sont exclues du journal :
  jusqu'à 5 € de frais sur une annulation tardive, et tout le paiement en ligne
  sur un no-show (acompte de 5 € ou prix complet). Faut-il les déclarer, et avec
  quelle TVA ?
- Un remboursement fait depuis le dashboard Stripe sans annuler le rendez-vous
  n'est pas déduit.

## TODO

- [x] Un rendez-vous payé en ligne passe `paid_online`, d'après Stripe. Les
  anciens restent `unpaid` : la règle ci-dessus les couvre toujours.
- [ ] V2 : agréger les commandes boutique (`boutique.Order`) dans
  `aggregate_orders_for_period`, qui renvoie zéro pour l'instant.

## Tests

Depuis `backend/` : `pytest core/test_accounting.py`
