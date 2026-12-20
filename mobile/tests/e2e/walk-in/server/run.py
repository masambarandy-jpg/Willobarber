"""Backend Django local des tests E2E walk-in : python run.py [port]"""
import os
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parents[4] / 'backend')]
os.environ['DJANGO_SETTINGS_MODULE'] = 'e2e_settings'

import django  # noqa: E402

django.setup()

from django.conf import settings  # noqa: E402
from django.core.management import call_command  # noqa: E402

# Garde-fou : /__e2e__/reset/ efface tout.
assert 'willobarber-e2e-walk-in' in str(settings.DATABASES['default']['NAME'])
call_command('migrate', verbosity=0)
# --noreload : un seul processus, la boîte d'envoi et le SSE sont en mémoire.
call_command('runserver', f'127.0.0.1:{sys.argv[1] if len(sys.argv) > 1 else 8000}', use_reloader=False)
