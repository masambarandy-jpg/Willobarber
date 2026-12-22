# Boutique — prototype UI (parked)

Prototype HTML standalone pour la future boutique textile WilloBarber
(hoodies, merch, etc.). Fichier autonome livré par Randy comme référence
visuelle.

**Pas lié au code applicatif actuel** : aucun import depuis `backend/` ni
`mobile/`, aucune route Django ou écran Expo ne le charge. Il dort ici
uniquement comme référence design.

Servira de base quand on développera la vraie boutique :

- Backend : activer le modèle `boutique.Order` déjà en place, webhook
  Stripe pour décrémentation stock, intégration à l'export compta.
- Mobile : écrans React Native inspirés de ce prototype.
- Admin : copilote IA (stocks, notifications push coiffeur).

Ne rien merger dans `main` tant que le chantier boutique n'est pas ouvert.
