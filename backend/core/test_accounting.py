import base64
import csv
from datetime import date, datetime, time
from decimal import Decimal
from itertools import count
from types import SimpleNamespace

import pytest
from django.core.management import CommandError, call_command

from core.accounting import aggregate_orders_for_period, aggregate_reservations_for_period
from core.accounting_export import CSV_COLUMNS, generate_period_report, period_label
from core.management.commands import export_accounting_summary as command
from core.models import CANCELLED_STATUSES, Barbershop, Reservation, Service, User

pytestmark = pytest.mark.django_db

START, END = date(2026, 11, 1), date(2026, 11, 30)


@pytest.fixture
def client_user():
    return User.objects.create_user('lucas', first_name='Lucas')


@pytest.fixture
def make_service(client_user):
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=client_user)

    def make(category='coupe_homme', price='25.00'):
        return Service.objects.create(
            name=category, category=category, price=Decimal(price), duration=30, barbershop=shop,
        )
    return make


@pytest.fixture
def book(client_user, make_service):
    """RDV payé en espèces par défaut, chacun sur son propre créneau."""
    default_service = make_service()
    slots = count()

    def make(**fields):
        slot = next(slots)
        return Reservation.objects.create(**{
            'user': client_user, 'service': default_service, 'date': date(2026, 11, 12),
            'time': time(8 + slot // 2, 30 * (slot % 2)), 'status': 'confirmed',
            'payment_status': 'paid_onsite', 'payment_method': 'cash', **fields,
        })
    return make


def aggregate():
    return aggregate_reservations_for_period(START, END)


def test_aggregate_empty_period_returns_zeros():
    result = aggregate()
    assert result['period'] == {'start': START, 'end': END}
    assert (result['total_ttc'], result['total_htva'], result['tva_collected'], result['count']) == (0, 0, 0, 0)
    buckets = [*result['by_payment_method'].values(), *result['by_service_category'].values()]
    assert all(bucket == {'count': 0, 'total_ttc': 0} for bucket in buckets)


def test_aggregate_single_cash_reservation(book):
    book()
    result = aggregate()
    assert (result['count'], result['total_ttc']) == (1, Decimal('25.00'))
    assert result['by_payment_method']['cash'] == {'count': 1, 'total_ttc': Decimal('25.00')}


def test_aggregate_includes_period_bounds_only(book):
    for day in (date(2026, 10, 31), START, END, date(2026, 12, 1)):
        book(date=day)
    assert aggregate()['count'] == 2


def test_aggregate_excludes_cancelled(book):
    for status in CANCELLED_STATUSES:
        book(status=status)
    assert aggregate()['count'] == 0


def test_aggregate_excludes_unpaid_past(book):
    book(payment_status='unpaid', payment_method='')
    assert aggregate()['count'] == 0


def test_aggregate_splits_by_payment_method(book):
    book()
    book(payment_method='card')
    # Le panier enregistre payment_method='card' sur un paiement Stripe.
    book(payment_status='paid_online', payment_method='card')
    book(payment_method='')
    result = aggregate()
    one = {'count': 1, 'total_ttc': Decimal('25.00')}
    assert result['by_payment_method'] == {'cash': one, 'card': one, 'online': one, 'unspecified': one}
    assert result['total_ttc'] == Decimal('100.00')


def test_aggregate_splits_by_service_category(book, make_service):
    book()
    book(service=make_service('barbe', '15.00'))
    by_category = aggregate()['by_service_category']
    assert by_category['coupe_homme'] == {'count': 1, 'total_ttc': Decimal('25.00')}
    assert by_category['barbe'] == {'count': 1, 'total_ttc': Decimal('15.00')}
    assert by_category['soin']['count'] == 0


def test_aggregate_with_child_count_multiplies_price(book, make_service):
    book(service=make_service('enfant', '20.00'), child_count=3)
    result = aggregate()
    assert (result['count'], result['total_ttc']) == (1, Decimal('60.00'))


def test_aggregate_counts_family_group_once(book, make_service):
    kids = make_service('enfant', '20.00')
    parent = book(service=kids, child_count=3)
    book(service=kids, parent_reservation=parent)
    book(service=kids, parent_reservation=parent)
    assert aggregate()['total_ttc'] == Decimal('60.00')


def test_aggregate_keeps_child_paid_alone(book, make_service):
    kids = make_service('enfant', '20.00')
    parent = book(service=kids, child_count=2, payment_status='unpaid', payment_method='')
    book(service=kids, parent_reservation=parent)
    assert aggregate()['total_ttc'] == Decimal('20.00')


def test_aggregate_counts_every_cart_reservation(book, make_service):
    parent = book(payment_status='paid_online')
    book(service=make_service('barbe', '15.00'), payment_status='paid_online', parent_reservation=parent)
    result = aggregate()
    assert (result['count'], result['total_ttc']) == (2, Decimal('40.00'))


def test_htva_calculation_21_percent(book, make_service):
    book(service=make_service(price='121.00'))
    result = aggregate()
    assert (result['total_htva'], result['tva_collected']) == (Decimal('100.00'), Decimal('21.00'))

    book()  # 146 / 1.21 = 120.661… : arrondi au centime
    result = aggregate()
    assert (result['total_htva'], result['tva_collected']) == (Decimal('120.66'), Decimal('25.34'))


# Règle « encaissé réel » : un test par cas (cf. README_accounting.md).

def collected():
    """{moyen: (count, total)} des seuls moyens de paiement utilisés."""
    return {
        method: (bucket['count'], bucket['total_ttc'])
        for method, bucket in aggregate()['by_payment_method'].items() if bucket['count']
    }


def test_online_only_payment_counted_as_online(book):
    # Anciens RDV : acompte puis totalité, tous deux laissés 'unpaid' en base.
    book(payment_status='unpaid', payment_method='', payment_intent_id='pi_1', amount_paid=5)
    book(payment_status='unpaid', payment_method='', payment_intent_id='pi_2', amount_paid=25)
    book(payment_status='paid_online', payment_method='card', payment_intent_id='pi_3', amount_paid=25)
    assert collected() == {'online': (3, Decimal('55.00'))}
    assert aggregate()['total_ttc'] == Decimal('55.00')


def test_paid_online_deposit_counts_only_the_deposit(book):
    book(payment_status='paid_online', payment_intent_id='pi_1', amount_paid=5)
    assert collected() == {'online': (1, Decimal('5.00'))}


def test_cart_payment_is_not_counted_twice(book, make_service):
    # Le 1er RDV porte le paiement de tout le panier (40 €).
    parent = book(payment_status='paid_online', payment_intent_id='pi_1', amount_paid=40)
    book(service=make_service('barbe', '15.00'), payment_status='paid_online', amount_paid=0, parent_reservation=parent)
    assert collected() == {'online': (2, Decimal('40.00'))}


def test_acompte_stripe_plus_cash_onsite_splits_correctly(book):
    book(payment_intent_id='pi_1', amount_paid=25, child_count=2)
    assert collected() == {'online': (1, Decimal('5.00')), 'cash': (1, Decimal('45.00'))}
    result = aggregate()
    assert (result['count'], result['total_ttc']) == (1, Decimal('50.00'))


def test_acompte_stripe_plus_card_onsite_splits_correctly(book):
    book(payment_method='card', payment_intent_id='pi_1', amount_paid=25)
    assert collected() == {'online': (1, Decimal('5.00')), 'card': (1, Decimal('20.00'))}


def test_full_cash_onsite_counted_as_cash(book):
    book(amount_paid=25)
    assert collected() == {'cash': (1, Decimal('25.00'))}


def test_unpaid_without_stripe_intent_excluded(book):
    # Enfant d'un groupe, puis walk-in : rien n'a été encaissé.
    book(payment_status='unpaid', payment_method='', amount_paid=0)
    book(payment_status='unpaid', payment_method='', amount_paid=25)
    assert (collected(), aggregate()['count']) == ({}, 0)


def test_orders_stub_returns_zeros():
    assert aggregate_orders_for_period(START, END) == {'total_ttc': 0, 'count': 0}


@pytest.mark.parametrize('start, end, label', [
    (START, END, 'novembre 2026'),
    (date(2028, 2, 1), date(2028, 2, 29), 'février 2028'),
    (date(2026, 1, 1), date(2026, 3, 31), '1er trimestre 2026'),
    (date(2026, 10, 1), date(2026, 12, 31), '4e trimestre 2026'),
    (date(2026, 2, 1), date(2026, 4, 30), 'du 01/02/2026 au 30/04/2026'),
])
def test_period_label(start, end, label):
    assert period_label(start, end) == label


@pytest.fixture
def report(tmp_path):
    def generate():
        pdf, csv_file = tmp_path / 'journal.pdf', tmp_path / 'journal.csv'
        generate_period_report(aggregate(), pdf, csv_file)
        return pdf, csv_file
    return generate


def test_generate_pdf_creates_valid_file(book, report):
    book()
    content = report()[0].read_bytes()
    assert content.startswith(b'%PDF-') and content.rstrip().endswith(b'%%EOF')


def test_generate_report_for_empty_period(report):
    pdf, csv_file = report()
    assert pdf.stat().st_size > 0
    assert csv_file.read_text(encoding='utf-8').splitlines() == [','.join(CSV_COLUMNS)]


def test_generate_csv_has_expected_columns(book, report):
    book(payment_intent_id='pi_1', amount_paid=25)
    book(date=date(2026, 11, 20))
    with open(report()[1], encoding='utf-8', newline='') as f:
        rows = list(csv.DictReader(f))
    assert list(rows[0]) == [
        'date', 'service', 'category', 'price_ttc', 'price_htva', 'tva', 'payment_method', 'payment_status',
    ]
    assert len(rows) == 2
    assert rows[0] == {
        'date': '2026-11-12', 'service': 'coupe_homme', 'category': 'coupe_homme',
        'price_ttc': '25.00', 'price_htva': '20.66', 'tva': '4.34',
        'payment_method': 'online+cash', 'payment_status': 'paid_onsite',
    }


# Commande export_accounting_summary

@pytest.fixture
def mails(monkeypatch, settings):
    """Emails remis à SendGrid (payload JSON), avec un envoi entièrement configuré."""
    sent = []

    def send(self, message):
        sent.append(message.get())
        return SimpleNamespace(status_code=202)

    monkeypatch.setattr('core.emails.sendgrid.SendGridAPIClient.send', send)
    settings.SENDGRID_API_KEY = 'SG.test'
    settings.ADMIN_EMAIL = 'admin@example.com'
    monkeypatch.setenv('ACCOUNTING_EMAIL_TO', 'compta@example.com')
    monkeypatch.delenv('ACCOUNTING_EMAIL_CC', raising=False)
    return sent


@pytest.fixture
def run(monkeypatch, tmp_path, mails, capsys):
    """Lance la commande comme le 3 décembre 2026 et retourne sa sortie."""
    def launch(*args, today=date(2026, 12, 3)):
        monkeypatch.setattr(command, 'salon_now', lambda: datetime.combine(today, time(7)))
        call_command('export_accounting_summary', *args)
        return capsys.readouterr().out

    monkeypatch.setattr(command, 'DRY_RUN_DIR', tmp_path)
    return launch


def recipients(mail, kind):
    return [r['email'] for r in mail['personalizations'][0].get(kind, [])]


def test_command_dry_run_generates_files_but_no_email(run, mails, tmp_path, monkeypatch, settings):
    monkeypatch.delenv('ACCOUNTING_EMAIL_TO')
    settings.SENDGRID_API_KEY = None
    out = run('--dry-run')
    assert sorted(f.name for f in tmp_path.iterdir()) == ['journal-ventes-2026-11.csv', 'journal-ventes-2026-11.pdf']
    assert mails == []
    assert str(tmp_path / 'journal-ventes-2026-11.pdf') in out


@pytest.mark.parametrize('today, label', [
    (date(2026, 12, 3), 'novembre 2026'),
    (date(2027, 1, 1), 'décembre 2026'),
])
def test_command_defaults_to_previous_month(run, mails, today, label):
    run(today=today)
    run('--period=monthly', today=today)
    assert [m['subject'] for m in mails] == [f'WilloBarber - Journal des ventes {label}'] * 2


@pytest.mark.parametrize('today, label', [
    (date(2026, 12, 31), '3e trimestre 2026'),
    (date(2027, 2, 1), '4e trimestre 2026'),
])
def test_command_defaults_to_previous_quarter(run, mails, today, label):
    run('--period=quarterly', today=today)
    assert mails[0]['subject'] == f'WilloBarber - Journal des ventes {label}'


@pytest.mark.parametrize('args', [('--month=2026-02',), ('--period=monthly', '--month=2026-02')])
def test_command_with_explicit_month(run, mails, book, args):
    book(date=date(2026, 2, 28))
    book(date=date(2026, 3, 1))
    run(*args)
    assert mails[0]['subject'].endswith('février 2026')
    assert '1 rendez-vous' in mails[0]['content'][0]['value']


@pytest.mark.parametrize('args', [('--quarter=2025-Q4',), ('--period=quarterly', '--quarter=2025-Q4')])
def test_command_with_explicit_quarter(run, mails, book, args):
    for day in (date(2025, 9, 30), date(2025, 10, 1), date(2025, 12, 31), date(2026, 1, 1)):
        book(date=day)
    run(*args)
    assert mails[0]['subject'].endswith('4e trimestre 2025')
    assert '2 rendez-vous' in mails[0]['content'][0]['value']


@pytest.mark.parametrize('args', [
    ('--month=2026-13',), ('--month=novembre',), ('--quarter=2026-Q5',), ('--period=weekly',),
    ('--month=2026-11', '--quarter=2026-Q3'),
    ('--period=quarterly', '--month=2026-11'),
    ('--period=monthly', '--quarter=2026-Q3'),
])
def test_command_rejects_invalid_period(run, mails, args):
    with pytest.raises(CommandError):
        run(*args)
    assert mails == []


@pytest.mark.parametrize('value', [None, '', '  '])
def test_command_refuses_when_accounting_email_to_missing(run, mails, monkeypatch, value):
    if value is None:
        monkeypatch.delenv('ACCOUNTING_EMAIL_TO')
    else:
        monkeypatch.setenv('ACCOUNTING_EMAIL_TO', value)
    with pytest.raises(CommandError, match=r'\[ACCOUNTING\].*ACCOUNTING_EMAIL_TO'):
        run()
    assert mails == []


def test_command_sends_to_configured_address_with_cc(run, mails, monkeypatch):
    run()
    monkeypatch.setenv('ACCOUNTING_EMAIL_CC', 'gerant@example.com')
    run()
    assert [recipients(m, 'to') for m in mails] == [['compta@example.com']] * 2
    assert [recipients(m, 'cc') for m in mails] == [['admin@example.com'], ['gerant@example.com']]


def test_command_skips_cc_identical_to_recipient(run, mails, monkeypatch):
    # SendGrid refuse une adresse présente à la fois en destinataire et en copie.
    monkeypatch.setenv('ACCOUNTING_EMAIL_CC', 'Compta@example.com')
    run()
    assert recipients(mails[0], 'cc') == []


def test_command_attaches_both_pdf_and_csv(run, mails, book):
    book()
    run()
    csv_file, pdf = sorted(mails[0]['attachments'], key=lambda a: a['filename'])
    assert (pdf['filename'], pdf['type']) == ('journal-ventes-2026-11.pdf', 'application/pdf')
    assert (csv_file['filename'], csv_file['type']) == ('journal-ventes-2026-11.csv', 'text/csv')
    assert base64.b64decode(pdf['content']).startswith(b'%PDF-')
    assert len(base64.b64decode(csv_file['content']).decode().splitlines()) == 2


def test_command_empty_period_still_sends_report(run, mails):
    run()
    body = mails[0]['content'][0]['value']
    assert '0 rendez-vous' in body and '0,00 €' in body
    assert len(mails[0]['attachments']) == 2


def test_command_logs_success_for_cron_tracking(run, book):
    book()
    out = run()
    assert all(line.startswith('[ACCOUNTING] ') for line in out.splitlines())
    last = out.splitlines()[-1]
    for expected in ('OK', 'novembre 2026', '1 RDV', '25,00 €', '202'):
        assert expected in last


def test_command_fails_when_sendgrid_refuses(run, monkeypatch):
    def refuse(self, message):
        raise RuntimeError('HTTP Error 403: Forbidden')

    monkeypatch.setattr('core.emails.sendgrid.SendGridAPIClient.send', refuse)
    with pytest.raises(CommandError, match=r'\[ACCOUNTING\].*403'):
        run()


def test_command_warns_when_period_is_not_over(run):
    assert 'pas terminée' in run('--month=2026-12')
    assert 'pas terminée' not in run('--month=2026-11')
