"""Envoi du journal des ventes à Accountable, à lancer par cron (cf. core/README_accounting.md).

Le suivi s'écrit sur stdout, pas via logger.info : le niveau de log du projet
est WARNING. Tout échec lève CommandError, donc un code de sortie non nul.
"""
import os
import re
from argparse import ArgumentTypeError
from datetime import date, timedelta
from html import escape
from pathlib import Path
from tempfile import TemporaryDirectory

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError

from core.accounting import aggregate_reservations_for_period
from core.accounting_export import generate_period_report, period_label
from core.emails import send_html_email
from core.recommendations import salon_now
from core.views import fmt_eur

DRY_RUN_DIR = Path('/tmp')


def _month_arg(value):
    match = re.fullmatch(r'(\d{4})-(0[1-9]|1[0-2])', value)
    if not match:
        raise ArgumentTypeError(f"'{value}' invalide, format attendu : YYYY-MM")
    return date(int(match[1]), int(match[2]), 1)


def _quarter_arg(value):
    match = re.fullmatch(r'(\d{4})-Q([1-4])', value)
    if not match:
        raise ArgumentTypeError(f"'{value}' invalide, format attendu : YYYY-Q1 à YYYY-Q4")
    return date(int(match[1]), int(match[2]) * 3 - 2, 1)


def _add_months(first_day, months):
    index = first_day.year * 12 + first_day.month - 1 + months
    return date(index // 12, index % 12 + 1, 1)


def resolve_period(period, month, quarter, today):
    """(début, fin, identifiant de fichier) ; par défaut, la dernière période échue."""
    if month and quarter:
        raise CommandError("[ACCOUNTING] --month et --quarter sont incompatibles.")
    if (month and period == 'quarterly') or (quarter and period == 'monthly'):
        raise CommandError("[ACCOUNTING] --month va avec --period=monthly, --quarter avec --period=quarterly.")

    if quarter or period == 'quarterly':
        current = date(today.year, (today.month - 1) // 3 * 3 + 1, 1)
        start = quarter or _add_months(current, -3)
        return start, _add_months(start, 3) - timedelta(days=1), f"{start.year}-Q{start.month // 3 + 1}"
    start = month or _add_months(today.replace(day=1), -1)
    return start, _add_months(start, 1) - timedelta(days=1), f"{start:%Y-%m}"


def render_email(data, label):
    return (
        "<p>Bonjour,</p>"
        f"<p>Voici le journal des ventes WilloBarber, {escape(label)} "
        f"(du {data['period']['start']:%d/%m/%Y} au {data['period']['end']:%d/%m/%Y}).</p>"
        f"<ul><li>{data['count']} rendez-vous</li>"
        f"<li>Total TTC : {fmt_eur(data['total_ttc'])}</li>"
        f"<li>Total HTVA : {fmt_eur(data['total_htva'])}</li>"
        f"<li>TVA 21% : {fmt_eur(data['tva_collected'])}</li></ul>"
        "<p>Le détail est en pièces jointes (PDF et CSV).</p>"
    )


class Command(BaseCommand):
    help = "Envoie le journal des ventes (PDF + CSV) à Accountable. Par défaut : le mois précédent."

    def add_arguments(self, parser):
        parser.add_argument('--period', choices=['monthly', 'quarterly'], help="Période échue à exporter.")
        parser.add_argument('--month', type=_month_arg, metavar='YYYY-MM', help="Mois précis.")
        parser.add_argument('--quarter', type=_quarter_arg, metavar='YYYY-Q[1-4]', help="Trimestre précis.")
        parser.add_argument('--dry-run', action='store_true', help="Génère les fichiers dans /tmp, sans email.")

    def log(self, message):
        self.stdout.write(f"[ACCOUNTING] {message}")

    def handle(self, *args, period=None, month=None, quarter=None, dry_run=False, **options):
        today = salon_now().date()
        start, end, period_id = resolve_period(period, month, quarter, today)
        label = period_label(start, end)
        email_to = os.environ.get('ACCOUNTING_EMAIL_TO', '').strip()
        if not dry_run and not email_to:
            raise CommandError(
                "[ACCOUNTING] ACCOUNTING_EMAIL_TO absent : envoi refusé. "
                "Définir la variable, ou utiliser --dry-run."
            )

        self.log(f"Export {label} ({start} au {end}){' [dry-run]' if dry_run else ''}")
        if end >= today:
            self.log("ATTENTION : la période n'est pas terminée, le journal sera incomplet.")

        data = aggregate_reservations_for_period(start, end)
        summary = f"{label} : {data['count']} RDV, {fmt_eur(data['total_ttc'])} TTC"
        if dry_run:
            for path in self.write_report(data, DRY_RUN_DIR, period_id):
                self.log(f"Fichier généré : {path}")
            self.log(f"OK dry-run, aucun email envoyé. {summary}")
            return

        with TemporaryDirectory() as directory:
            pdf, csv_file = self.write_report(data, Path(directory), period_id)
            attachments = [
                (pdf.name, 'application/pdf', pdf.read_bytes()),
                (csv_file.name, 'text/csv', csv_file.read_bytes()),
            ]
        email_cc = os.environ.get('ACCOUNTING_EMAIL_CC', '').strip() or settings.ADMIN_EMAIL
        if email_cc.lower() == email_to.lower():
            email_cc = None  # SendGrid refuse une adresse en double.
        try:
            response = send_html_email(
                email_to, f"WilloBarber - Journal des ventes {label}", render_email(data, label),
                cc=email_cc, attachments=attachments,
            )
        except Exception as e:
            raise CommandError(f"[ACCOUNTING] ÉCHEC de l'envoi, {summary} : {e}") from e
        self.log(f"OK envoyé à {email_to} (SendGrid {response.status_code}). {summary}")

    @staticmethod
    def write_report(data, directory, period_id):
        pdf, csv_file = (directory / f"journal-ventes-{period_id}.{ext}" for ext in ('pdf', 'csv'))
        generate_period_report(data, pdf, csv_file)
        return pdf, csv_file
