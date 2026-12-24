// Footer component
// uses /js/services/connection.js';
// uses /js/services/auth/auth.events.js';
// uses /js/services/auth/auth.service.js';


// The following line is modified by the build process.
const version = __APP_VERSION__;

async function showUserProfile(authService, connectionService, dbService, fungiService) {
  const { userProfileModal } = await import('./userProfileModal.js');
  userProfileModal.show(authService, connectionService, dbService, fungiService);
}

const Footer = {
  // Initialize footer
  init: function (config) {
    const connectionService = config.connectionService;
    const authEvents = config.authEvents;
    const authService = config.authService;
    const dbService = config.dbService;
    const fungiService = config.fungiService;
    const footerContainer = document.getElementById('footer-container');
    if (!footerContainer) return;

    // Create footer content
    const footer = document.createElement('footer');
    footer.className = 'app-footer';
    footer.innerHTML = `
        <div class="footer-content">
          <div class="copyright">
            <p class="full-copyright-text">
              mycoRegister ${version} - Made by <a href="https://github.com/ambvilladogna/mycoRegister">A.M.B. Villa d'Ogna</a> with <a href="https://claude.ai">claude.ai</a>
            </p>
            <div class="copyright-mobile">
              i
              <div class="tooltip">
                <p>mycoRegister ${version}</p>
                <p>Made by <a href="https://github.com/ambvilladogna/mycoRegister">A.M.B. Villa d'Ogna</a> with <a href="https://claude.ai">claude.ai</a></p>
              </div>
            </div>
          </div>

          <div class="connection-status">
            <span id="sync-indicator" class="sync-indicator"></span>
            <span id="connection-indicator" class="online">Online</span>
            <button id="user-profile-btn" class="btn secondary">User Profile</button>
          </div>
        </div>
      `;

    // Insert footer into container
    footerContainer.appendChild(footer);

    // Initialize
    this.initConnectionStatus(connectionService);
    this.initSyncIndicator(authService, authEvents, dbService);
    this.initUserProfileBtn(authService, authEvents, connectionService, dbService, fungiService);
  },

  initConnectionStatus: function (connectionService) {
    const connectionIndicator = document.getElementById('connection-indicator');
    if (!connectionIndicator) return;

    // checkout connection status at startup in case events were missed
    if (connectionService.online()) {
      connectionIndicator.textContent = 'Online';
      connectionIndicator.className = 'online';
    }
    else {
      connectionIndicator.textContent = 'Offline';
      connectionIndicator.className = 'offline';
    }

    connectionService.on('online', () => {
      connectionIndicator.textContent = 'Online';
      connectionIndicator.className = 'online';
    });

    connectionService.on('offline', () => {
      connectionIndicator.textContent = 'Offline';
      connectionIndicator.className = 'offline';
    });
  },

  // One indicator for synchronisation, always drawn from the current state
  initSyncIndicator: function (authService, authEvents, dbService) {
    const indicator = document.getElementById('sync-indicator');
    let progress = null; // percentage of the running download, when known

    const render = () => {
      let text = '';
      const offline = authService.isAuthenticated() && !authService.isSyncOnline();
      if (authService.isAuthenticated()) {
        if (offline) text = 'Sinc.'; // struck through
        else if (dbService.syncState === 'error') text = 'Err. sinc.';
        else if (dbService.syncState === 'change') text = progress === null ? 'Sinc.' : `Sinc. ${progress}%`;
      }
      indicator.textContent = text;
      indicator.classList.toggle('active', text !== '');
      indicator.classList.toggle('struck', offline);
    };

    const { AUTHENTICATED, UNAUTHENTICATED, SYNC_ONLINE, SYNC_OFFLINE } = authEvents.eventTypes;
    for (const type of [AUTHENTICATED, UNAUTHENTICATED, SYNC_ONLINE, SYNC_OFFLINE]) {
      authEvents.on(type, render);
    }
    dbService.addEventListener('sync:state-changed', () => {
      if (dbService.syncState !== 'change') progress = null;
      render();
    });
    dbService.addEventListener('sync:change', event => {
      const { direction, change } = event.detail.info || {};
      if (direction !== 'pull' || !change) return;
      const total = change.docs_written + change.pending;
      progress = total > 0 ? Math.floor(change.docs_written / total * 100) : null;
      render();
    });
    render();
  },

  initUserProfileBtn: function (authService, authEvents, connectionService, dbService, fungiService) {
    const button = document.getElementById('user-profile-btn');
    button.addEventListener('click', () => showUserProfile(authService, connectionService, dbService, fungiService));

    const showUser = async () => {
      const session = await authService.getSessionInfo();
      // a logout may have happened while reading
      if (!session || !authService.isAuthenticated()) return;
      button.textContent = session.username;
      button.classList.toggle('hidden', false);
    };
    const hideUser = () => button.classList.toggle('hidden', true);

    hideUser();
    authEvents.on(authEvents.eventTypes.AUTHENTICATED, showUser);
    authEvents.on(authEvents.eventTypes.UNAUTHENTICATED, hideUser);
    if (authService.isAuthenticated()) showUser();
  }
};

export { Footer };