// Helpers UI auth. Branche les modales existantes (index.html) et le garde
// (mon-espace.html) sur `WilloAPI`.
(function () {
  'use strict';

  function $(id) {
    return document.getElementById(id);
  }

  function setError(nodeId, message) {
    var node = $(nodeId);
    if (!node) return;
    node.textContent = message || '';
    node.style.display = message ? 'block' : 'none';
  }

  function openLoginModal() {
    var modal = $('loginModal');
    if (!modal) return;
    modal.classList.add('open');
    document.body.style.overflow = 'hidden';
    showLoginTab();
    setTimeout(function () {
      var el = $('loginEmail');
      if (el) el.focus();
    }, 150);
  }

  function closeLoginModal() {
    var modal = $('loginModal');
    if (!modal) return;
    modal.classList.remove('open');
    document.body.style.overflow = '';
    setTimeout(function () {
      var form = $('modalForm');
      var success = $('modalSuccess');
      if (form) form.classList.remove('hide');
      if (success) success.classList.remove('show');
      resetFormFields();
      setError('loginError', '');
      setError('registerError', '');
      setError('registerInfo', '');
    }, 300);
  }

  function resetFormFields() {
    ['loginEmail', 'loginPassword', 'regFirstName', 'regLastName', 'regEmail', 'regPhone', 'regPassword', 'regPassword2'].forEach(function (id) {
      var el = $(id);
      if (el) el.value = '';
    });
    var cgu = $('regCgu');
    if (cgu) cgu.checked = false;
  }

  function showLoginTab() {
    var login = $('authTabLogin');
    var register = $('authTabRegister');
    var loginPane = $('authPaneLogin');
    var registerPane = $('authPaneRegister');
    if (login) login.classList.add('active');
    if (register) register.classList.remove('active');
    if (loginPane) loginPane.style.display = '';
    if (registerPane) registerPane.style.display = 'none';
    setError('loginError', '');
    setError('registerError', '');
    setError('registerInfo', '');
  }

  function showRegisterTab() {
    var login = $('authTabLogin');
    var register = $('authTabRegister');
    var loginPane = $('authPaneLogin');
    var registerPane = $('authPaneRegister');
    if (login) login.classList.remove('active');
    if (register) register.classList.add('active');
    if (loginPane) loginPane.style.display = 'none';
    if (registerPane) registerPane.style.display = '';
    setError('loginError', '');
    setError('registerError', '');
    setError('registerInfo', '');
  }

  async function handleLogin() {
    setError('loginError', '');
    var email = ($('loginEmail') && $('loginEmail').value.trim()) || '';
    var password = ($('loginPassword') && $('loginPassword').value) || '';
    if (!email || email.indexOf('@') === -1) {
      setError('loginError', 'Veuillez saisir une adresse email valide.');
      return;
    }
    if (!password) {
      setError('loginError', 'Veuillez saisir votre mot de passe.');
      return;
    }
    var btn = $('loginBtn');
    if (btn) {
      btn.disabled = true;
      btn.dataset.initialText = btn.dataset.initialText || btn.textContent;
      btn.textContent = 'Connexion…';
    }
    var result = await window.WilloAPI.login(email, password);
    if (btn) {
      btn.disabled = false;
      btn.textContent = btn.dataset.initialText || 'Accéder à mon espace →';
    }
    if (!result.ok) {
      setError('loginError', result.error);
      return;
    }
    var user = result.data || (await window.WilloAPI.me());
    var displayName = (user && (user.first_name || (user.email && user.email.split('@')[0]))) || 'vous';
    var form = $('modalForm');
    var success = $('modalSuccess');
    var successName = $('successName');
    if (successName) successName.textContent = displayName;
    if (form) form.classList.add('hide');
    if (success) success.classList.add('show');
    setTimeout(function () {
      // Reload pour que renderAuthState pose le chip et que les pages
      // protégées trouvent le token au mount (plus simple qu'un state partagé).
      window.location.reload();
    }, 900);
  }

  async function handleRegister() {
    setError('registerError', '');
    setError('registerInfo', '');
    var firstName = ($('regFirstName') && $('regFirstName').value.trim()) || '';
    var lastName = ($('regLastName') && $('regLastName').value.trim()) || '';
    var email = ($('regEmail') && $('regEmail').value.trim()) || '';
    var phone = ($('regPhone') && $('regPhone').value.trim()) || '';
    var password = ($('regPassword') && $('regPassword').value) || '';
    var password2 = ($('regPassword2') && $('regPassword2').value) || '';
    var cgu = $('regCgu');
    var cguChecked = !!(cgu && cgu.checked);

    if (!firstName || !lastName) {
      setError('registerError', 'Prénom et nom sont obligatoires.');
      return;
    }
    if (!email || email.indexOf('@') === -1) {
      setError('registerError', 'Veuillez saisir une adresse email valide.');
      return;
    }
    if (!phone) {
      setError('registerError', 'Un numéro de téléphone est nécessaire pour vous joindre.');
      return;
    }
    if (!password || password.length < 8) {
      setError('registerError', 'Le mot de passe doit faire au moins 8 caractères.');
      return;
    }
    if (password !== password2) {
      setError('registerError', 'Les mots de passe ne correspondent pas.');
      return;
    }
    if (!cguChecked) {
      setError('registerError', 'Vous devez accepter les CGU et la politique de confidentialité.');
      return;
    }

    var btn = $('registerBtn');
    if (btn) {
      btn.disabled = true;
      btn.dataset.initialText = btn.dataset.initialText || btn.textContent;
      btn.textContent = 'Création du compte…';
    }
    var result = await window.WilloAPI.register({
      first_name: firstName,
      last_name: lastName,
      email: email,
      phone: phone,
      password: password,
      password2: password2,
    });
    if (btn) {
      btn.disabled = false;
      btn.textContent = btn.dataset.initialText || "Créer mon compte →";
    }
    if (!result.ok) {
      setError('registerError', result.error);
      return;
    }
    setError(
      'registerInfo',
      "Compte créé ! L'activation par email arrive dans quelques minutes. En attendant, contactez-nous si besoin."
    );
    resetFormFields();
  }

  function handleLogout() {
    window.WilloAPI.logout();
    window.location.href = 'index.html';
  }

  // Appelé au chargement de chaque page : pose le chip user ou le bouton
  // de connexion selon la présence d'un JWT. N'ouvre jamais la modale.
  async function renderAuthState() {
    var signinBtn = $('signinBtn');
    var chip = $('navUserChip');
    if (!window.WilloAPI.isAuthenticated()) {
      if (signinBtn) signinBtn.style.display = '';
      if (chip) chip.classList.remove('visible');
      return null;
    }
    var user = await window.WilloAPI.me();
    if (!user) {
      // Token devenu invalide : on nettoie pour revenir à l'état déconnecté
      // sans rediriger (la page peut être publique).
      window.WilloAPI.logout();
      if (signinBtn) signinBtn.style.display = '';
      if (chip) chip.classList.remove('visible');
      return null;
    }
    var displayName = user.first_name || (user.email && user.email.split('@')[0]) || 'Vous';
    var initial = (user.first_name || user.email || 'U')[0].toUpperCase();
    if (signinBtn) signinBtn.style.display = 'none';
    if (chip) {
      chip.classList.add('visible');
      var av = $('navAv');
      var uname = $('navUname');
      if (av) av.textContent = initial;
      if (uname) uname.textContent = displayName;
    }
    return user;
  }

  window.WilloAuth = {
    openLoginModal: openLoginModal,
    closeLoginModal: closeLoginModal,
    showLoginTab: showLoginTab,
    showRegisterTab: showRegisterTab,
    handleLogin: handleLogin,
    handleRegister: handleRegister,
    handleLogout: handleLogout,
    renderAuthState: renderAuthState,
  };
})();
