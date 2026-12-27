"""Chantier #16 Phase 3 Commit 3 — compteurs de triage V1/V2 pour les inputs barbier.

Objectif : savoir combien de requêtes passent encore par le canal V1 (barber en
string) vs V2 (barber_id en entier) sur les writes et les reads. Randy scanne
les logs pendant ~7 jours puis décide quand pusher Commit 4 (drop du
CharField `Reservation.barber`).

Implémentation volontairement minimaliste : compteurs in-memory par worker
(dict thread-safe via Lock), log INFO périodique tous les `LOG_EVERY` events,
plus un `snapshot()` lisible depuis les tests. Pas de dépendance externe,
pas de Prometheus — V1 Railway tourne sur 1 worker gunicorn, ça suffit.
Scale-out multi-worker : à remplacer par Redis/statsd (cf. dette tech #7).
"""
from __future__ import annotations

import logging
import threading
from typing import Dict

logger = logging.getLogger(__name__)

# Clés : "<op>.<input_type>" — op ∈ {write, read}, input_type ∈ {id, string}.
# Exposé en lecture via `snapshot()`; les helpers ne devraient pas y toucher
# directement.
_counters: Dict[str, int] = {}
_lock = threading.Lock()

# Flush un log INFO tous les N events. Assez bas pour avoir du signal rapide
# sur un trafic faible V1 (démo salon unique), assez haut pour ne pas spammer
# Railway si on retombe sur un pic d'activité.
LOG_EVERY = 50

# Valeurs connues pour les deux dimensions.
_VALID_OPS = ('write', 'read')
_VALID_INPUT_TYPES = ('id', 'string')


def record_barber_input(op: str, input_type: str) -> None:
    """Incrémente le compteur `barber.<op>.input_type.<input_type>`.

    - `op` : `'write'` (serializer) ou `'read'` (filtre d'endpoint).
    - `input_type` : `'id'` quand le client envoie `barber_id` (int),
      `'string'` quand il envoie l'ancien champ `barber` (prénom).

    No-op silencieux sur valeurs inconnues : le traçage ne doit jamais
    casser un flow métier. Flush un log INFO toutes les `LOG_EVERY`
    incrémentations (toutes clés confondues).
    """
    if op not in _VALID_OPS or input_type not in _VALID_INPUT_TYPES:
        return
    key = f"{op}.{input_type}"
    with _lock:
        _counters[key] = _counters.get(key, 0) + 1
        total = sum(_counters.values())
        if total and total % LOG_EVERY == 0:
            logger.info('barber-input-triage %s', dict(_counters))


def snapshot() -> Dict[str, int]:
    """Copie courante des compteurs — utilisée par les tests et un éventuel
    endpoint d'exposition (hors scope V1)."""
    with _lock:
        return dict(_counters)


def reset_for_tests() -> None:
    """Remet à zéro — réservé aux tests."""
    with _lock:
        _counters.clear()
