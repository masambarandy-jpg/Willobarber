import os

# settings.py exige SECRET_KEY (pas de valeur par défaut versionnée) :
# valeur factice pour les tests, uniquement si l'environnement n'en fournit pas.
os.environ.setdefault('SECRET_KEY', 'test-only-insecure-secret-key')
# Défini ici plutôt que dans pytest.ini, sinon pytest-django chargerait les
# settings avant que la SECRET_KEY de test ci-dessus ne soit en place.
os.environ.setdefault('DJANGO_SETTINGS_MODULE', 'config.settings')


def pytest_configure(config):
    # Sans DJANGO_SETTINGS_MODULE dans pytest.ini, Django s'initialise ici
    # (cas prévu par pytest-django, qui reprend la main juste après).
    import django
    django.setup()
