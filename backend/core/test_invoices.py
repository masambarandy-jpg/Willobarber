"""download_final_invoice : l'endpoint admin de téléchargement de facture
doit router le PDF selon payment_status — paid_onsite → facture finale
"solde salon", paid_online → facture "payé en ligne", unpaid → 400."""
from datetime import date, time
from decimal import Decimal

import pytest
from rest_framework.test import APIClient

from core.models import Barbershop, Reservation, Service, User

pytestmark = pytest.mark.django_db

INVOICE_URL = '/api/reservations/{pk}/invoice/'


@pytest.fixture
def salon():
    owner = User.objects.create_user('willo-admin', role='admin')
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=owner)
    service = Service.objects.create(
        name='Signature WilloBarber', price=35, duration=45, barbershop=shop,
    )
    client = User.objects.create_user('client-randy', first_name='Randy', role='client')
    return owner, service, client


@pytest.fixture
def admin_api(salon):
    owner, _, _ = salon
    api = APIClient()
    api.force_authenticate(owner)
    return api


def _reservation(salon, payment_status, amount_paid=None, payment_method='card'):
    _, service, client = salon
    return Reservation.objects.create(
        user=client, service=service, barber='Willo',
        date=date(2027, 3, 10), time=time(14, 30),
        status='confirmed',
        payment_status=payment_status,
        payment_method=payment_method if payment_status != 'unpaid' else '',
        amount_paid=amount_paid,
    )


def test_download_invoice_for_paid_online_reservation(admin_api, salon):
    # Un RDV payé via Stripe (acompte ou totalité) doit pouvoir être facturé
    # depuis le dashboard admin via build_online_invoice_pdf.
    resa = _reservation(salon, payment_status='paid_online', amount_paid=Decimal('35.00'))

    response = admin_api.get(INVOICE_URL.format(pk=resa.id))

    assert response.status_code == 200
    assert response['Content-Type'] == 'application/pdf'
    assert response.content[:4] == b'%PDF'
    assert 'attachment' in response['Content-Disposition']


def test_download_invoice_for_paid_onsite_reservation_still_works(admin_api, salon):
    # Régression : le cas historique (payé au salon) continue de passer par
    # build_final_invoice_pdf et renvoie un PDF.
    resa = _reservation(salon, payment_status='paid_onsite', amount_paid=Decimal('35.00'), payment_method='cash')

    response = admin_api.get(INVOICE_URL.format(pk=resa.id))

    assert response.status_code == 200
    assert response['Content-Type'] == 'application/pdf'
    assert response.content[:4] == b'%PDF'


def test_download_invoice_rejected_for_unpaid_reservation(admin_api, salon):
    resa = _reservation(salon, payment_status='unpaid')

    response = admin_api.get(INVOICE_URL.format(pk=resa.id))

    assert response.status_code == 400
    assert response.json() == {'error': "La réservation n'est pas marquée comme payée."}
