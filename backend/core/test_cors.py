"""CORS : les origines localhost doivent être autorisées même en prod
(DEBUG=False). Régression du 2026-12-23 : passage DEBUG=False avait rendu le
backend prod inaccessible depuis Expo Web 8081 en dev.
"""
from django.test import Client, override_settings


@override_settings(DEBUG=False)
def test_cors_allows_localhost_8081_even_with_debug_false():
    """Preflight OPTIONS depuis Expo Web (localhost:8081) doit renvoyer
    Access-Control-Allow-Origin avec l'origine demandée."""
    client = Client()
    response = client.options(
        '/api/services/',
        HTTP_ORIGIN='http://localhost:8081',
        HTTP_ACCESS_CONTROL_REQUEST_METHOD='GET',
        HTTP_ACCESS_CONTROL_REQUEST_HEADERS='authorization,content-type',
    )
    assert response.status_code == 200
    assert response.get('Access-Control-Allow-Origin') == 'http://localhost:8081'


@override_settings(DEBUG=False)
def test_cors_allows_127_0_0_1_with_arbitrary_port_in_production():
    client = Client()
    response = client.options(
        '/api/services/',
        HTTP_ORIGIN='http://127.0.0.1:19006',
        HTTP_ACCESS_CONTROL_REQUEST_METHOD='GET',
    )
    assert response.status_code == 200
    assert response.get('Access-Control-Allow-Origin') == 'http://127.0.0.1:19006'


@override_settings(DEBUG=False)
def test_cors_rejects_unknown_origin_in_production():
    """Une origine aléatoire reste refusée : pas de header CORS renvoyé."""
    client = Client()
    response = client.options(
        '/api/services/',
        HTTP_ORIGIN='https://evil.example.com',
        HTTP_ACCESS_CONTROL_REQUEST_METHOD='GET',
    )
    assert response.get('Access-Control-Allow-Origin') is None
