// Config partagée du site vitrine. Chargé en premier par chaque page.
// Permet de pointer vers un autre backend (staging, local) sans toucher aux
// autres fichiers.
window.WILLO_CONFIG = {
  API_BASE_URL: 'https://willobarber-production.up.railway.app/api',
  SALON_PHONE_DISPLAY: '0465 78 29 70',
};
