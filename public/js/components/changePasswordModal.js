// Change Password Modal component
import ModalUtils from '../utils/modal.js';
import { bindPasswordToggles } from '../utils/passwordToggle.js';

const changePasswordModal = {
  show: async function (session, authService) {
    ModalUtils.create('Modifica Password', function (modalBody, close) {
      modalBody.innerHTML = `
          <div>    
              <form autocomplete="off">
                  <div class="form-group">
                    <label for="current-password">Password attuale:</label>
                    <div class="auth-password-field">
                      <input type="password" id="current-password" name="current-password" required autocomplete="off">
                      <button type="button" class="auth-password-toggle">Mostra</button>
                    </div>
                  </div>
                  <div></div>
                  <div class="form-group">
                    <label for="new-password">Nuova password:</label>
                    <div class="auth-password-field">
                      <input type="password" id="new-password" name="new-password" required minlength="8" autocomplete="new-password">
                      <button type="button" class="auth-password-toggle">Mostra</button>
                    </div>
                  </div>
                  <div class="form-group">
                    <label for="confirm-password">Conferma nuova password:</label>
                    <div class="auth-password-field">
                      <input type="password" id="confirm-password" name="confirm-password" required minlength="8" autocomplete="new-password">
                      <button type="button" class="auth-password-toggle">Mostra</button>
                    </div>
                  </div>
                  <div class="btnColumn">
                      <button type="submit" class="btn primary maxWidth">Conferma</button>
                      <button type="button" id="cancel-btn" class="btn primary maxWidth">Annulla</button>
                  </div>    
              </form>
              <div id="modal-message"></div>
          </div>
          `;
      const submitBtn = modalBody.querySelector('button[type="submit"]');
      if (submitBtn) {
        submitBtn.addEventListener('click', async (event) => {
          event.preventDefault();
          const currentPassword = modalBody.querySelector('#current-password').value.trim();
          const newPassword = modalBody.querySelector('#new-password').value.trim();
          const confirmPassword = modalBody.querySelector('#confirm-password').value.trim();
          const messageDiv = modalBody.querySelector('#modal-message');
          messageDiv.textContent = '';
          messageDiv.className = 'modal-error';

          if (!currentPassword || !newPassword || !confirmPassword) {
            messageDiv.className = 'modal-error';
            messageDiv.textContent = 'Compila tutti i campi necessari.';
            return;
          }

          if (newPassword !== confirmPassword) {
            messageDiv.className = 'modal-error';
            messageDiv.textContent = 'Le password non corrispondono.';
            return;
          }

          try {
            await authService.changePassword(session.username, currentPassword, newPassword);
            messageDiv.className = 'modal-success';
            messageDiv.textContent = 'Password modificata';
            await new Promise(resolve => setTimeout(resolve, 2000));
            close();
          } catch (error) {
            messageDiv.className = 'modal-error';
            messageDiv.textContent = error.message || 'Errore durante la modifica della password.';
          }
        });
      }
      const cancelBtn = modalBody.querySelector('#cancel-btn');
      if (cancelBtn) {
        cancelBtn.addEventListener('click', async () => {
          close();
        });
      }
      bindPasswordToggles(modalBody);
    }).show();
  }
};

export { changePasswordModal };