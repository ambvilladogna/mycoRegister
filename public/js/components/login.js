// login.js - Component for handling login UI visibility

import { showView, currentView } from '../utils/views.js';
import ModalUtils from '../utils/modal.js';
import { bindPasswordToggles } from '../utils/passwordToggle.js';

// Why a new login is needed (detail.reason of auth:needs-login)
const LOGIN_REQUIRED_MESSAGES = {
  'session-expired': 'La sessione è scaduta. Effettua di nuovo il login.',
  'refresh-rejected': 'La sessione non è più valida sul server. Effettua di nuovo il login.'
};

// Formats checked before asking the server to create an account
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
// 3-20 letters, digits, . _ - ; the last three neither first, last nor doubled
const USERNAME_PATTERN = /^(?!.*[._-]{2})[a-zA-Z0-9][a-zA-Z0-9._-]{1,18}[a-zA-Z0-9]$/;

const byId = id => document.getElementById(id);

class LoginComponent {
  constructor(config) {
    this.authService = config.authService;
    this.authEvents = config.authEvents;
    this.connectionService = config.connectionService;
    this.resetPending = false;
  }

  init() {
    this.setupDOMListeners();
    // Initial UI state based on current auth status
    this.updateLoginVisibility();
    // A login may already have been requested while the app was starting up
    if (!this.authService.isAuthenticated()) {
      this.showLoginRequired(this.authService.getLoginRequiredReason());
    }
    this.setupAuthListeners();
  }

  setupDOMListeners() {
    byId('auth-toggle-login').addEventListener('click', () => this.showForm('login'));
    byId('auth-toggle-register').addEventListener('click', () => this.showForm('register'));
    byId('auth-login-form').addEventListener('submit', e => this.handleLogin(e));
    byId('auth-register-form').addEventListener('submit', e => this.handleRegister(e));
    byId('auth-forgot-password').addEventListener('click', e => this.forgotPassword(e));
    bindPasswordToggles(byId('auth-container'));
  }

  setupAuthListeners() {
    const types = this.authEvents.eventTypes;
    const on = (type, handler) => this.authEvents.on(type, event => handler(event.detail));

    on(types.AUTHENTICATED, () => this.hideAuthContainer());
    on(types.UNAUTHENTICATED, () => this.showAuthContainer());
    on(types.NEEDS_LOGIN, detail => this.showLoginRequired(detail.reason));
    on(types.LOGIN_SUCCESS, () => this.loginSuccess());
    on(types.LOGIN_FAILED, detail => this.showMessage(detail.error, 'error'));
    on(types.PASSWORD_RESET_SUCCESS, detail => this.showMessage(detail.message, 'success'));
    on(types.PASSWORD_RESET_FAILED, detail => this.showMessage(detail.error, 'error'));
    on(types.REGISTRATION_SUCCESS, detail => this.registrationSuccess(detail.message));
    on(types.REGISTRATION_FAILED, detail => this.showMessage(detail.error, 'error'));
  }

  updateLoginVisibility() {
    if (this.authService.isAuthenticated()) this.hideAuthContainer();
    else this.showAuthContainer();
  }

  showAuthContainer() {
    ModalUtils.closeAll(); // they would stay on top of the login screen
    showView('auth');
    byId('auth-login-username')?.focus();
  }

  hideAuthContainer() {
    // AUTHENTICATED is emitted on every token refresh too: do not leave the admin view
    if (currentView() !== 'admin') showView('app');
  }

  loginSuccess() {
    byId('auth-login-password').value = '';
    this.hideMessages();
  }

  // the account exists now: leave no passwords behind and go to the login tab
  registrationSuccess(message) {
    byId('auth-register-form').reset();
    this.showForm('login');
    this.showMessage(message, 'success');
  }

  showLoginRequired(reason) {
    const message = LOGIN_REQUIRED_MESSAGES[reason];
    if (message) this.showMessage(message, 'error');
  }

  showForm(formType) {
    for (const button of document.querySelectorAll('.auth-toggle-btn')) {
      button.classList.toggle('active', button.id === `auth-toggle-${formType}`);
    }
    for (const form of document.querySelectorAll('.auth-form')) {
      form.classList.toggle('active', form.id === `auth-${formType}-form`);
    }
    this.hideMessages();
  }

  showMessage(message, type) {
    this.hideMessages();
    const element = byId(`auth-${type}-message`);
    element.textContent = message;
    element.classList.toggle('hidden', false);
  }

  hideMessages() {
    byId('auth-success-message').classList.toggle('hidden', true);
    byId('auth-error-message').classList.toggle('hidden', true);
  }

  // Keeps the submit button disabled while the request runs (no double submits).
  // Outcomes are reported through this.authEvents
  async whileSubmitting(form, request) {
    const button = form.querySelector('button[type="submit"]');
    if (button.disabled) return;
    button.disabled = true;
    try {
      await request();
    } finally {
      button.disabled = false;
    }
  }

  async handleLogin(event) {
    event.preventDefault();
    const username = byId('auth-login-username').value.trim();
    const password = byId('auth-login-password').value;
    // no format rules here: whether the account exists is for the server to say
    if (!username || !password) {
      this.showMessage('Inserisci nome utente (o email) e password.', 'error');
      return;
    }
    await this.whileSubmitting(event.currentTarget,
      () => this.authService.handleLogin(username, password));
  }

  async forgotPassword(event) {
    event.preventDefault();
    if (this.resetPending) return;
    const username = byId('auth-login-username').value.trim();
    if (!username) {
      this.showMessage('Inserisci nome utente o email, poi richiedi il reset.', 'error');
      return;
    }
    this.resetPending = true;
    this.showMessage('Invio della richiesta in corso…', 'success');
    try {
      await this.authService.passwordReset(username);
    } finally {
      this.resetPending = false;
    }
  }

  async handleRegister(event) {
    event.preventDefault();
    const name = byId('auth-register-name').value.trim();
    const email = byId('auth-register-email').value.trim();
    const password = byId('auth-register-password').value;

    let problem = null;
    if (!USERNAME_PATTERN.test(name)) {
      problem = 'Nome utente non valido: da 3 a 20 lettere, numeri o . _ - (non all’inizio, alla fine o consecutivi).';
    } else if (!EMAIL_PATTERN.test(email)) {
      problem = 'Indirizzo email non valido.';
    } else if (password !== byId('auth-confirm-password').value) {
      problem = 'Le password non corrispondono.';
    }
    if (problem) {
      this.showMessage(problem, 'error');
      return;
    }

    await this.whileSubmitting(event.currentTarget,
      () => this.authService.handleRegistration(name, email, password));
  }
}

export { LoginComponent };
