"""Journal des ventes en PDF et CSV, à partir de accounting.aggregate_reservations_for_period."""
import csv
import os
from calendar import monthrange
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from .emails import MOIS_FR
from .models import Service
from .views import fmt_eur

CSV_COLUMNS = (
    'date', 'service', 'category', 'price_ttc', 'price_htva', 'tva', 'payment_method', 'payment_status',
)
PAYMENT_METHOD_LABELS = {
    'cash': 'Espèces',
    'card': 'Carte au salon',
    'online': 'En ligne (Stripe)',
    'unspecified': 'Non précisé',
}
NOT_CONFIGURED = 'À configurer'

TITLE = ParagraphStyle('title', fontName='Helvetica-Bold', fontSize=20, leading=26)
HEADING = ParagraphStyle('heading', fontName='Helvetica-Bold', fontSize=14, leading=20, spaceBefore=16, spaceAfter=6)
BODY = ParagraphStyle('body', fontName='Helvetica', fontSize=12, leading=17)


def period_label(start, end):
    """'novembre 2026', '4e trimestre 2026', ou les dates si la période est libre."""
    ends_month = end.day == monthrange(end.year, end.month)[1]
    if start.day == 1 and ends_month and start.year == end.year:
        if start.month == end.month:
            return f"{MOIS_FR[start.month - 1]} {start.year}"
        if start.month % 3 == 1 and end.month == start.month + 2:
            quarter = end.month // 3
            return f"{quarter}{'er' if quarter == 1 else 'e'} trimestre {start.year}"
    return f"du {start:%d/%m/%Y} au {end:%d/%m/%Y}"


def _table(rows, col_widths):
    """Première ligne = en-têtes. Noir sur blanc et quadrillé, pour l'OCR."""
    table = Table(rows, colWidths=col_widths, hAlign='LEFT')
    table.setStyle(TableStyle([
        ('FONTNAME', (0, 0), (-1, 0), 'Helvetica-Bold'),
        ('FONTSIZE', (0, 0), (-1, -1), 12),
        ('BACKGROUND', (0, 0), (-1, 0), colors.HexColor('#EEEEEE')),
        ('GRID', (0, 0), (-1, -1), 0.75, colors.black),
        ('ALIGN', (1, 0), (-1, -1), 'RIGHT'),
        ('VALIGN', (0, 0), (-1, -1), 'MIDDLE'),
        ('PADDING', (0, 0), (-1, -1), 7),
    ]))
    return table


def _breakdown_table(header, labels, buckets):
    rows = [[header, 'Nombre', 'Total TTC']]
    rows += [[labels[key], bucket['count'], fmt_eur(bucket['total_ttc'])] for key, bucket in buckets.items()]
    return _table(rows, [90 * mm, 35 * mm, 45 * mm])


def _write_pdf(data, path):
    period = data['period']
    title = f"Journal des ventes - {period_label(period['start'], period['end'])}"

    def salon(variable):
        return escape(os.environ.get(variable) or NOT_CONFIGURED)

    doc = SimpleDocTemplate(
        str(path), pagesize=A4, title=title, author='WilloBarber',
        leftMargin=20 * mm, rightMargin=20 * mm, topMargin=18 * mm, bottomMargin=18 * mm,
    )
    doc.build([
        Paragraph('WilloBarber', TITLE),
        Paragraph(f"Adresse : {salon('SALON_ADDRESS')}", BODY),
        Paragraph(f"Numéro BCE : {salon('SALON_BCE')}", BODY),
        Paragraph(f"Numéro de TVA : {salon('SALON_VAT_NUMBER')}", BODY),
        Spacer(1, 8 * mm),
        Paragraph(title, TITLE),
        Paragraph(f"Période du {period['start']:%d/%m/%Y} au {period['end']:%d/%m/%Y}", BODY),
        Paragraph(f"Nombre de rendez-vous encaissés : {data['count']}", BODY),
        Paragraph('Récapitulatif', HEADING),
        _table([
            ['Libellé', 'Montant'],
            ['Total HTVA', fmt_eur(data['total_htva'])],
            ['TVA 21%', fmt_eur(data['tva_collected'])],
            ['Total TTC', fmt_eur(data['total_ttc'])],
        ], [125 * mm, 45 * mm]),
        Paragraph('Ventes par moyen de paiement', HEADING),
        _breakdown_table('Moyen de paiement', PAYMENT_METHOD_LABELS, data['by_payment_method']),
        Paragraph('Ventes par catégorie de service', HEADING),
        _breakdown_table('Catégorie', dict(Service.CATEGORY_CHOICES), data['by_service_category']),
    ])


def _write_csv(data, path):
    with open(path, 'w', encoding='utf-8', newline='') as f:
        writer = csv.DictWriter(f, fieldnames=CSV_COLUMNS)
        writer.writeheader()
        writer.writerows(data['lines'])


def generate_period_report(aggregation_data, output_pdf_path, output_csv_path):
    """Génère les 2 fichiers prêts pour Accountable OCR."""
    _write_pdf(aggregation_data, output_pdf_path)
    _write_csv(aggregation_data, output_csv_path)
