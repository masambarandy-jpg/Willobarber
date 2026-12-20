import pytest
from rest_framework.test import APIClient

from core.models import User

pytestmark = pytest.mark.django_db


def assert_patch_me_ignores(field, value):
    user = User.objects.create_user('client', email='client@example.com', first_name='Avant')
    initial = getattr(user, field)
    api = APIClient()
    api.force_authenticate(user)

    response = api.patch('/api/auth/me/', {field: value, 'first_name': 'Après'}, format='json')

    # Le champ protégé est ignoré, le reste du profil est bien enregistré.
    assert response.status_code == 200
    user.refresh_from_db()
    assert getattr(user, field) == initial
    assert user.first_name == 'Après'


def test_patch_me_cannot_change_role():
    assert_patch_me_ignores('role', 'admin')


def test_patch_me_cannot_change_email():
    assert_patch_me_ignores('email', 'victime@example.com')


def test_patch_me_cannot_change_username():
    assert_patch_me_ignores('username', 'victime')
