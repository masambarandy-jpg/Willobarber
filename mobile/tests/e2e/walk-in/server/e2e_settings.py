"""Settings des tests E2E walk-in : ceux du projet, une base jetable et des
fournisseurs (SendGrid, Twilio) remplacés dans e2e_urls.py."""
import os
import tempfile
from pathlib import Path

E2E_DIR = Path(tempfile.gettempdir()) / 'willobarber-e2e-walk-in'
E2E_DIR.mkdir(exist_ok=True)

# Fixé avant l'import : jamais la base ni les clés de l'environnement du développeur.
os.environ.update({
    'SECRET_KEY': 'e2e-only-insecure-secret-key-0123456789',
    'DEBUG': 'True',
    'DATABASE_URL': f"sqlite:///{E2E_DIR / 'db.sqlite3'}",
    'SENDGRID_API_KEY': 'e2e-fake',
    'TWILIO_ACCOUNT_SID': 'e2e-fake',
    'TWILIO_AUTH_TOKEN': 'e2e-fake',
    'TWILIO_PHONE_NUMBER': '+3200000000',
})
for name in ('STRIPE_SECRET_KEY', 'CLOUDINARY_API_SECRET', 'APP_URL', 'CRON_TOKEN'):
    os.environ.pop(name, None)

from config.settings import *  # noqa: E402,F401,F403

ROOT_URLCONF = 'e2e_urls'
# Sans une ligne par requête : la sortie de Playwright reste lisible.
LOGGING['loggers']['django.server'] = {'handlers': ['console'], 'level': 'ERROR', 'propagate': False}  # noqa: F405
