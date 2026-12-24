// User Profile Modal component
import ModalUtils from '../utils/modal.js';
import { listSpeciesModal } from './listSpeciesModal.js';
import { changePasswordModal } from './changePasswordModal.js';
import { deleteAccountModal } from './deleteAccountModal.js';
import { showView } from '../utils/views.js';
import { getStorageEstimate } from '../services/dbMaintenance.js';

const userProfileModal = {
  show: async function (authService, connectionService, dbService, fungiService) {
    const session = await authService.getSessionInfo();
    ModalUtils.create('Profilo utente', function (modalBody, close) {
      modalBody.innerHTML = `
          <div>    
              <p>Nome utente: <span id="profile-username"></span></p>
              <p>Email: <span id="profile-email"></span></p>
              <div id="admin-keys" class="hidden">
                  <p>Ruolo: <span id="profile-role"></span></p>
              </div>
              <br>
              <hr>
              <br>
              <div class="btnColumn">
                  <div id="admin-actions" class="btnColumn maxWidth hidden">
                      <button id="manage-allowed-btn" class="btn primary maxWidth">Gestisci le autorizzazioni</button>
                      <button id="storage-info-btn" class="btn primary maxWidth">Storage info</button>
                      <button id="db-compact-btn" class="btn primary maxWidth">DB compact</button>
                  </div>
                  <button id="list-species-btn" class="btn primary maxWidth">Estrai elenco specie</button>
                  <button id="change-password-btn" class="btn primary maxWidth">Modifica Password</button>
                  <button id="logout-btn" class="btn primary maxWidth">Esci</button>
                  <br>
                  <a href="#" id="delete-account">Rimuovi account</a>
              </div>    
          </div>    
          `;
      for (const key of ['username', 'email', 'role']) {
        modalBody.querySelector(`#profile-${key}`).textContent = session[key] ?? '';
      }
      const onClick = (id, handler) => modalBody.querySelector(id).addEventListener('click', handler);

      onClick('#list-species-btn', () => listSpeciesModal.show(fungiService));
      onClick('#change-password-btn', () => changePasswordModal.show(session, authService));
      onClick('#logout-btn', () => {
        close();
        authService.handleLogout();
      });
      onClick('#delete-account', () => {
        close();
        deleteAccountModal.show(session, authService);
      });

      if (session.role !== 'admin') return;
      modalBody.querySelector('#admin-keys').classList.remove('hidden');
      modalBody.querySelector('#admin-actions').classList.remove('hidden');

      onClick('#manage-allowed-btn', async () => {
        close();
        showView('admin');
        try {
          const { allowedEmailTableComponent } = await import('./allowedEmailTable.js');
          await allowedEmailTableComponent.init(authService, connectionService);
        } catch (error) {
          console.error('Error loading allowedEmailTable module:', error);
        }
      });
      onClick('#storage-info-btn', async () => {
        const storageEstimates = await getStorageEstimate();
        alert(`DB Storage Estimates:\n${JSON.stringify(storageEstimates)}`);
        console.log('DB Storage Estimates:', storageEstimates);
      });
      onClick('#db-compact-btn', async () => {
        try {
          await dbService.getLocalDatabase().compact();
          alert('Database compattato con successo.');
        } catch (error) {
          alert(`Errore durante la compattazione del database: ${error.message}`);
        }
      });
    }).show();
  }
};

export { userProfileModal };