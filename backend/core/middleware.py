"""Middlewares transversaux (monitoring, contexte utilisateur)."""
from __future__ import annotations

try:
    import sentry_sdk
except ImportError:  # pragma: no cover
    sentry_sdk = None  # type: ignore[assignment]


class SentryUserContextMiddleware:
    """Attache `user.id` au scope Sentry pour chaque requête authentifiée JWT.

    Pas d'email, pas d'username : on veut pouvoir corréler « quel user a eu
    quelle erreur » sans envoyer de PII (RGPD, `send_default_pii=False`).

    Doit être placé APRÈS `AuthenticationMiddleware`. DRF JWT ne peuple
    `request.user` qu'au moment où la vue résout `initial()` — donc APRÈS
    `get_response`. Le `finally` garantit qu'on remonte l'ID dans le scope
    même si la vue a levé une exception : Sentry Django wrappe notre
    middleware, donc le `set_user` atterrit avant la capture Sentry.
    """

    def __init__(self, get_response):
        self.get_response = get_response

    def __call__(self, request):
        try:
            return self.get_response(request)
        finally:
            self._set_user(request)

    @staticmethod
    def _set_user(request):
        if sentry_sdk is None:
            return
        user = getattr(request, 'user', None)
        if user is not None and getattr(user, 'is_authenticated', False):
            sentry_sdk.set_user({'id': user.id})
        else:
            sentry_sdk.set_user(None)
