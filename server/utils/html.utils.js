require('dotenv').config();

// Pages are styled by /css/auth-pages.css and scripted by /js/reset-form.js
// (static files built from public/), so no inline <style> or <script> is needed.
const AUTH_CSS = '/css/auth-pages.css';
const RESET_FORM_JS = '/js/reset-form.js';

/**
 * Escape a value for safe use in HTML text and attribute values
 * @param {*} value
 * @returns {string}
 */
const escapeHtml = (value) =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Common page shell
 * @param {Object} opts
 * @param {string} opts.title
 * @param {string} opts.bodyClass - page variant: auth-page--message | auth-page--form
 * @param {string} opts.body - trusted, already-escaped HTML
 * @param {string} [opts.script] - src of an external script
 * @returns {string}
 */
const renderPage = ({ title, bodyClass, body, script }) => `<!DOCTYPE html>
<html lang="it">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="${AUTH_CSS}">
</head>
<body class="auth-page ${bodyClass}">
${body}${script ? `\n  <script src="${script}"></script>` : ''}
</body>
</html>
`;

/**
 * Generate success message for verification email
 * @returns {string} - HTML content
 */
const generateEmalVerificationSuccessHTML = () =>
  renderPage({
    title: 'Email verificata',
    bodyClass: 'auth-page--message',
    body: `  <div class="container">
    <h2>Verifica il tuo indirizzo email</h2>
    <p>La tua email è stata verificata. Puoi accedere al 'Registro micologico di AMB Villa D'ogna' utilizzando il link qui sotto.</p>
    <p><a href="${escapeHtml(process.env.BASE_URL)}">Accedi a 'Registro micologico di AMB Villa D'ogna'</a></p>
  </div>`,
  });

/**
 * Generate error message for verification email
 * @returns {string} - HTML content
 */
const generateEmalVerificationErrorHTML = () =>
  renderPage({
    title: 'Verifica email non riuscita',
    bodyClass: 'auth-page--message',
    body: `  <div class="container">
    <h2>Verifica il tuo indirizzo email</h2>
    <p>La tua email NON è stata verificata. Probabilmente il messaggio di verifica è scaduto.</p>
    <p>Puoi provare a registrarti di nuovo utilizzando il link qui sotto.</p>
    <p><a href="${escapeHtml(process.env.BASE_URL)}">Registrati al Registro micologico di AMB Villa D'ogna</a></p>
  </div>`,
  });

/**
 * Generate the password reset form
 * @param {string} token - reset token (passed to the script via data-token)
 * @returns {string} - HTML content
 */
const generateResetPasswordFormHTML = (token) =>
  renderPage({
    title: 'Reset Password',
    bodyClass: 'auth-page--form',
    script: RESET_FORM_JS,
    body: `  <h2>Registro micologico di AMB Villa D'ogna</h2>
  <form id="resetForm" data-token="${escapeHtml(token)}">
    <div class="form-group">
      <label for="password">Nuova Password:</label>
      <input type="password" id="password" name="password" required minlength="8">
      <button type="button" id="toggle-password" class="auth-password-toggle">Mostra</button>
    </div>
    <div class="form-group">
      <label for="confirmPassword">Conferma Password:</label>
      <input type="password" id="confirmPassword" name="confirmPassword" required>
      <button type="button" id="toggle-confirmPassword" class="auth-password-toggle">Mostra</button>
    </div>
    <button type="submit">Reset Password</button>
  </form>
  <div id="message" class="error"></div>`,
  });

/**
 * Generate error page for an invalid, expired or missing password reset token
 * @returns {string} - HTML content
 */
const generateResetPasswordErrorHTML = () =>
  renderPage({
    title: 'Reset password non riuscito',
    bodyClass: 'auth-page--message',
    body: `  <div class="container">
    <h2>Reset Password</h2>
    <p>Il link per il reset della password non è valido o è scaduto.</p>
    <p>Puoi richiedere un nuovo link dalla pagina di accesso.</p>
    <p><a href="${escapeHtml(process.env.BASE_URL)}">Vai a 'Registro micologico di AMB Villa D'ogna'</a></p>
  </div>`,
  });

module.exports = {
  generateEmalVerificationSuccessHTML,
  generateEmalVerificationErrorHTML,
  generateResetPasswordFormHTML,
  generateResetPasswordErrorHTML,
};