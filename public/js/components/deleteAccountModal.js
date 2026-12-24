// Delete Account Modal component
import ModalUtils from '../utils/modal.js';
import { bindPasswordToggles } from '../utils/passwordToggle.js';

const deleteAccountModal = {
  show: async function (session, authService, connectionService) {
    ModalUtils.create('Rimuovi Account', function (modalBody, close) {
      modalBody.innerHTML = `
          <div>    
              <div>
                  <p>Eseguendo questa azione</p>
                  <p>sarai scollegato e il tuo account</p>
                  <p>sarà rimosso permanentemente.</p>
                  <p>Dovrai registrarti di nuovo per poter accedere.</p>
                  <p>Conferma inserendo la password.</p>
              </div>    
              <br>
              <form autocomplete="off">
                  <div class="form-group">
                    <label for="password">Password:</label>
                    <div class="auth-password-field">
                      <input type="password" id="password" name="password" required autocomplete="off">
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
          const password = modalBody.querySelector('#password').value.trim();
          const messageDiv = modalBody.querySelector('#modal-message');
          messageDiv.textContent = '';
          messageDiv.className = 'modal-error';

          if (!password) {
            messageDiv.className = 'modal-error';
            messageDiv.textContent = 'Inserisci la password';
            return;
          }

          try {
            await authService.deleteAccount(session.username, password);
            messageDiv.className = 'modal-success';
            messageDiv.textContent = 'Account rimosso.';
            await new Promise(resolve => setTimeout(resolve, 2000));
            close();
            await authService.handleLogout();
          } catch (error) {
            messageDiv.className = 'modal-error';
            messageDiv.textContent = error.message || "Errore durante la rimozione dell'account.";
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

export { deleteAccountModal };