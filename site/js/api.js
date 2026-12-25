// Wrapper fetch autour du backend Django WilloBarber.
// Expose `window.WilloAPI` consommé par `auth.js` et par le script inline
// des pages. Zéro dépendance, vanilla JS.
(function () {
  'use strict';

  var API_BASE_URL =
    (window.WILLO_CONFIG && window.WILLO_CONFIG.API_BASE_URL) ||
    'https://willobarber-production.up.railway.app/api';

  var ACCESS_KEY = 'willo_access';
  var REFRESH_KEY = 'willo_refresh';

  function getAccess() {
    return localStorage.getItem(ACCESS_KEY);
  }
  function getRefresh() {
    return localStorage.getItem(REFRESH_KEY);
  }
  function setTokens(access, refresh) {
    if (access) localStorage.setItem(ACCESS_KEY, access);
    if (refresh) localStorage.setItem(REFRESH_KEY, refresh);
  }
  function clearTokens() {
    localStorage.removeItem(ACCESS_KEY);
    localStorage.removeItem(REFRESH_KEY);
  }

  // Les erreurs DRF arrivent sous forme :
  //   { field: ["message"], ... }        (serializer)
  //   { detail: "message" }              (permissions, auth)
  //   { error: "message", code: "..." }  (vues custom WilloBarber)
  // On remonte le premier message user-friendly dispo.
  function extractErrorMessage(data, fallback) {
    if (!data || typeof data !== 'object') return fallback;
    if (typeof data.detail === 'string') return data.detail;
    if (typeof data.error === 'string') return data.error;
    var keys = Object.keys(data);
    for (var i = 0; i < keys.length; i++) {
      var val = data[keys[i]];
      if (Array.isArray(val) && val.length && typeof val[0] === 'string') return val[0];
      if (typeof val === 'string') return val;
    }
    return fallback;
  }

  async function parseResponse(res) {
    var ct = res.headers.get('content-type') || '';
    if (ct.indexOf('application/json') !== -1) {
      try {
        return await res.json();
      } catch (_) {
        return null;
      }
    }
    return null;
  }

  async function login(email, password) {
    try {
      var res = await fetch(API_BASE_URL + '/auth/login/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: email, password: password }),
      });
      var data = await parseResponse(res);
      if (res.ok && data && data.access) {
        setTokens(data.access, data.refresh);
        return { ok: true, data: data.user || null };
      }
      // Compte créé mais pas encore vérifié par email (SendGrid pas branché en
      // prod — Willo doit activer manuellement). On remonte un message guidé.
      if (res.status === 403 && data && data.code === 'email_not_verified') {
        return {
          ok: false,
          code: 'email_not_verified',
          error:
            "Votre compte n'est pas encore activé. Contactez le salon au " +
            ((window.WILLO_CONFIG && window.WILLO_CONFIG.SALON_PHONE_DISPLAY) || '0465 78 29 70') +
            ' pour activation manuelle.',
        };
      }
      if (res.status === 401) {
        return { ok: false, error: 'Email ou mot de passe incorrect.' };
      }
      return { ok: false, error: extractErrorMessage(data, 'Connexion impossible pour le moment.') };
    } catch (e) {
      return { ok: false, error: 'Impossible de contacter le serveur. Vérifiez votre connexion.' };
    }
  }

  async function register(payload) {
    try {
      var body = {
        email: payload.email,
        username: payload.email,
        first_name: payload.first_name || '',
        last_name: payload.last_name || '',
        phone: payload.phone || '',
        password: payload.password,
        password2: payload.password2 != null ? payload.password2 : payload.password,
        consent_accepted: true,
      };
      var res = await fetch(API_BASE_URL + '/auth/register/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      var data = await parseResponse(res);
      if (res.status === 201) {
        return { ok: true, data: data };
      }
      // Le backend renvoie { email: ["Cet email est déjà utilisé..."] } : le
      // helper extractErrorMessage sort le premier message, déjà traduit FR.
      return { ok: false, error: extractErrorMessage(data, 'Inscription impossible pour le moment.') };
    } catch (e) {
      return { ok: false, error: 'Impossible de contacter le serveur. Vérifiez votre connexion.' };
    }
  }

  async function refreshAccess() {
    var refresh = getRefresh();
    if (!refresh) return false;
    try {
      var res = await fetch(API_BASE_URL + '/auth/token/refresh/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh: refresh }),
      });
      if (!res.ok) return false;
      var data = await parseResponse(res);
      if (data && data.access) {
        setTokens(data.access, null);
        return true;
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  // Wrapper fetch qui ajoute Authorization et tente un refresh + retry unique
  // sur 401. Attention : le refresh JWT est tenté une seule fois, sinon on
  // boucle à l'infini sur un refresh révoqué.
  async function authFetch(url, options) {
    options = options || {};
    var headers = Object.assign({}, options.headers || {});
    var access = getAccess();
    if (access) headers.Authorization = 'Bearer ' + access;
    var res = await fetch(url, Object.assign({}, options, { headers: headers }));
    if (res.status !== 401) return res;
    var refreshed = await refreshAccess();
    if (!refreshed) {
      clearTokens();
      return res;
    }
    headers.Authorization = 'Bearer ' + getAccess();
    return fetch(url, Object.assign({}, options, { headers: headers }));
  }

  async function me() {
    if (!getAccess()) return null;
    try {
      var res = await authFetch(API_BASE_URL + '/auth/me/', { method: 'GET' });
      if (!res.ok) return null;
      return await parseResponse(res);
    } catch (_) {
      return null;
    }
  }

  // Fire-and-forget : on blacklist le refresh côté backend sans bloquer l'UX.
  // Le localStorage est toujours vidé immédiatement.
  function logout() {
    var refresh = getRefresh();
    var access = getAccess();
    if (refresh && access) {
      fetch(API_BASE_URL + '/auth/logout/', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + access,
        },
        body: JSON.stringify({ refresh: refresh }),
      }).catch(function () {});
    }
    clearTokens();
  }

  function isAuthenticated() {
    return !!getAccess();
  }

  window.WilloAPI = {
    API_BASE_URL: API_BASE_URL,
    login: login,
    register: register,
    me: me,
    logout: logout,
    authFetch: authFetch,
    isAuthenticated: isAuthenticated,
  };
})();
