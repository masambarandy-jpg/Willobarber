"""Club WilloBarber : endpoints /api/fidelity, apply-referral, signal parrainage."""
from datetime import date, time
from types import SimpleNamespace

import pytest
from rest_framework.test import APIClient

from core import fidelity
from core.models import Barber, Barbershop, Reservation, RewardRedemption, Service, User

pytestmark = pytest.mark.django_db


@pytest.fixture
def salon():
    owner = User.objects.create_user('owner', role='admin')
    shop = Barbershop.objects.create(name='WB', address='x', phone='x', owner=owner)
    service = Service.objects.create(name='Coupe', price=25, duration=30, barbershop=shop)
    barber = User.objects.create_user('willo', role='barber', first_name='Willo')
    barber_fk, _ = Barber.objects.get_or_create(
        name='Willo Diallo',
        defaults={'role': 'Fondateur', 'status': 'Actif', 'is_active': True},
    )
    randy = User.objects.create_user('randy', role='client', first_name='Randy')
    anna = User.objects.create_user('anna', role='client', first_name='Anna')
    return SimpleNamespace(service=service, barber=barber, barber_fk=barber_fk, randy=randy, anna=anna)


def _auth(user):
    c = APIClient()
    c.force_authenticate(user=user)
    return c


def _book(salon, user, hhmm='15:00', status='pending'):
    return Reservation.objects.create(
        user=user, service=salon.service, barber_fk=salon.barber_fk,
        date=date(2027, 1, 15), time=time.fromisoformat(hhmm), status=status,
    )


# ----- Tier + referral code generation --------------------------------------

@pytest.mark.parametrize('pts,tier', [
    (0, 'bronze'), (249, 'bronze'), (250, 'argent'),
    (499, 'argent'), (500, 'or'), (999, 'or'), (1000, 'platine'), (5000, 'platine'),
])
def test_tier_for(pts, tier):
    assert fidelity.tier_for(pts) == tier


def test_referral_code_format_strips_accents(salon):
    zoe = User.objects.create_user('zoe', role='client', first_name='Zoé')
    assert zoe.referral_code.startswith('ZOE-')
    assert len(zoe.referral_code.split('-')[1]) == 4


def test_referral_code_fallback_prefix_when_no_first_name():
    user = User.objects.create_user('ghost', role='client')
    assert user.referral_code.startswith('USER-')


def test_referral_codes_are_unique_under_collision(monkeypatch):
    """Patche get_random_string pour forcer une collision, puis vérifie la retry."""
    seq = iter(['AAAA', 'AAAA', 'BBBB'])  # 2e appel entre en collision, 3e passe
    monkeypatch.setattr('core.fidelity.get_random_string', lambda *a, **kw: next(seq))
    a = User.objects.create_user('a', first_name='Randy')
    b = User.objects.create_user('b', first_name='Randy')
    assert a.referral_code != b.referral_code


# ----- GET /api/fidelity/me -------------------------------------------------

def test_fidelity_me_shows_tier_and_available_rewards(salon):
    salon.randy.lifetime_points = 1200
    salon.randy.loyalty_points = 400
    salon.randy.save()
    r = _auth(salon.randy).get('/api/fidelity/me/')
    assert r.status_code == 200
    assert r.data['tier'] == 'platine'
    assert r.data['available_rewards'] == 1  # floor(1200/1000) - 0


def test_fidelity_me_pts_to_next_tier(salon):
    salon.randy.lifetime_points = 180
    salon.randy.save()
    r = _auth(salon.randy).get('/api/fidelity/me/')
    assert r.data['tier'] == 'bronze'
    assert r.data['pts_to_next_tier'] == 70
    assert r.data['next_tier'] == 'argent'


# ----- POST /api/fidelity/redeem --------------------------------------------

def test_redeem_requires_available_reward(salon):
    r = _auth(salon.randy).post('/api/fidelity/redeem/')
    assert r.status_code == 400


def test_redeem_creates_pending_redemption(salon):
    salon.randy.lifetime_points = 1000
    salon.randy.save()
    r = _auth(salon.randy).post('/api/fidelity/redeem/')
    assert r.status_code == 201
    assert r.data['status'] == 'pending'
    assert RewardRedemption.objects.filter(user=salon.randy, status='pending').count() == 1


def test_redeem_rejects_second_pending(salon):
    salon.randy.lifetime_points = 2000  # 2 rewards unlocked
    salon.randy.save()
    _auth(salon.randy).post('/api/fidelity/redeem/')
    r = _auth(salon.randy).post('/api/fidelity/redeem/')
    assert r.status_code == 400


# ----- POST /api/fidelity/redemption/<id>/confirm ---------------------------

def test_barber_confirms_redemption_posts_discount(salon):
    salon.randy.lifetime_points = 1000
    salon.randy.save()
    rsp = _auth(salon.randy).post('/api/fidelity/redeem/')
    redemption_id = rsp.data['id']
    reservation = _book(salon, salon.randy)
    r = _auth(salon.barber).post(
        f'/api/fidelity/redemption/{redemption_id}/confirm/',
        {'reservation_id': reservation.id}, format='json',
    )
    assert r.status_code == 200, r.data
    reservation.refresh_from_db()
    assert float(reservation.discount_eur) == 5.0
    salon.randy.refresh_from_db()
    assert salon.randy.redemptions_claimed == 1


def test_client_cannot_confirm_redemption(salon):
    salon.randy.lifetime_points = 1000
    salon.randy.save()
    rsp = _auth(salon.randy).post('/api/fidelity/redeem/')
    reservation = _book(salon, salon.randy)
    r = _auth(salon.randy).post(
        f'/api/fidelity/redemption/{rsp.data["id"]}/confirm/',
        {'reservation_id': reservation.id}, format='json',
    )
    assert r.status_code == 403


def test_confirm_rejects_reservation_of_other_client(salon):
    salon.randy.lifetime_points = 1000
    salon.randy.save()
    rsp = _auth(salon.randy).post('/api/fidelity/redeem/')
    other_resa = _book(salon, salon.anna)
    r = _auth(salon.barber).post(
        f'/api/fidelity/redemption/{rsp.data["id"]}/confirm/',
        {'reservation_id': other_resa.id}, format='json',
    )
    assert r.status_code == 400


# ----- POST /api/auth/apply-referral ----------------------------------------

def test_apply_referral_links_users(salon):
    r = _auth(salon.anna).post(
        '/api/auth/apply-referral/', {'code': salon.randy.referral_code}, format='json',
    )
    assert r.status_code == 200
    salon.anna.refresh_from_db()
    assert salon.anna.referred_by_id == salon.randy.id


def test_apply_referral_rejects_own_code(salon):
    r = _auth(salon.randy).post(
        '/api/auth/apply-referral/', {'code': salon.randy.referral_code}, format='json',
    )
    assert r.status_code == 400


def test_apply_referral_rejects_second_application(salon):
    salon.anna.referred_by = salon.randy
    salon.anna.save()
    r = _auth(salon.anna).post(
        '/api/auth/apply-referral/', {'code': salon.randy.referral_code}, format='json',
    )
    assert r.status_code == 400


def test_apply_referral_unknown_code(salon):
    r = _auth(salon.anna).post(
        '/api/auth/apply-referral/', {'code': 'NOPE-9999'}, format='json',
    )
    assert r.status_code == 404


# ----- Signal : bonus parrainage à la 1ère coupe honorée --------------------
# `transaction=True` : nécessaire pour que `transaction.on_commit` du signal
# s'exécute (par défaut pytest-django wrappe chaque test dans un atomic qui ne
# commit jamais).

@pytest.mark.django_db(transaction=True)
def test_referral_bonus_credited_on_first_checkin(salon):
    salon.anna.referred_by = salon.randy
    salon.anna.save()
    resa = _book(salon, salon.anna)
    resa.checked_in = True
    resa.save()
    salon.randy.refresh_from_db()
    salon.anna.refresh_from_db()
    assert salon.randy.loyalty_points == 100
    assert salon.anna.loyalty_points == 100
    assert salon.anna.lifetime_points == 100
    assert salon.anna.referral_bonus_credited_at is not None


@pytest.mark.django_db(transaction=True)
def test_referral_bonus_credited_only_once(salon):
    salon.anna.referred_by = salon.randy
    salon.anna.save()
    resa = _book(salon, salon.anna)
    resa.checked_in = True
    resa.save()
    resa.checked_in = False
    resa.save()
    resa.checked_in = True
    resa.save()
    salon.randy.refresh_from_db()
    assert salon.randy.loyalty_points == 100  # pas 200


@pytest.mark.django_db(transaction=True)
def test_no_referral_bonus_when_no_referrer(salon):
    resa = _book(salon, salon.anna)
    resa.checked_in = True
    resa.save()
    salon.randy.refresh_from_db()
    assert salon.randy.loyalty_points == 0


# ----- award_points keeps tier monotone -------------------------------------

def test_award_points_increments_both_counters(salon):
    fidelity.award_points(salon.randy, 40)
    salon.randy.refresh_from_db()
    assert (salon.randy.loyalty_points, salon.randy.lifetime_points) == (40, 40)


def test_available_rewards_only_lifetime_not_spendable(salon):
    salon.randy.lifetime_points = 1000
    salon.randy.loyalty_points = 0  # all spent/cancelled
    salon.randy.save()
    assert fidelity.available_rewards(salon.randy) == 1
