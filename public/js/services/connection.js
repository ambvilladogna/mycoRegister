/**
 * OnlineService - tells whether the application server is reachable.
 *
 * navigator.onLine is trusted only when it says "no": otherwise a HEAD on the health
 * endpoint decides. "online" therefore means that the Node server answers; it says
 * nothing about CouchDB.
 *
 * Until the first probe is answered the state is optimistic (navigator.onLine), and
 * a successful first probe emits no event: read online() for the current state.
 * 'online' and 'offline' are emitted on transitions only.
 *
 * Once the server has answered, a single failed probe is not enough to go offline: it is
 * confirmed by a second one (weak mobile coverage).
 */
class OnlineService {
  constructor(options = {}) {
    this.healthEndpoint = options.healthEndpoint || '/api/health';
    this.checkTimeout = options.checkTimeout || 8000;
    this.confirmDelay = options.confirmDelay || 5000; // before confirming a first failure
    this.pollingInterval = options.pollingInterval || 60000; // next probe after a success
    this.initialRetryInterval = options.initialRetryInterval || 30000; // after a failure, doubling...
    this.maxRetryInterval = options.maxRetryInterval || 300000; // ...up to this

    this.status = navigator.onLine ? 'online' : 'offline';
    this.eventHandlers = { online: [], offline: [] };
    this._probeId = 0; // only the answer to the latest probe counts
    this._failures = 0;
    this._timer = null;
    this._answered = false; // the latest probe succeeded

    window.addEventListener('online', () => this.checkConnection());
    window.addEventListener('offline', () => {
      this._probeId++; // a probe still in flight is stale
      this._answered = false;
      this._failed();
    });
    // back in the foreground: do not sit out a long backoff
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') this.checkConnection();
    });

    this.checkConnection();
  }

  online() {
    return navigator.onLine !== false && this.status === 'online';
  }

  on(event, callback) {
    this.eventHandlers[event]?.push(callback);
    return this;
  }

  async checkConnection() {
    clearTimeout(this._timer);
    const probeId = ++this._probeId;
    const reachable = await this._probe();
    if (probeId !== this._probeId) return;
    const firstFailure = !reachable && this._answered && navigator.onLine !== false;
    this._answered = reachable;
    if (reachable) this._succeeded();
    else if (firstFailure) this._schedule(this.confirmDelay);
    else this._failed();
  }

  async _probe() {
    if (navigator.onLine === false) return false;
    try {
      const response = await fetch(this.healthEndpoint, {
        method: 'HEAD',
        cache: 'no-store',
        signal: AbortSignal.timeout(this.checkTimeout)
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  _succeeded() {
    this._failures = 0;
    this._setStatus('online');
    this._schedule(this.pollingInterval);
  }

  _failed() {
    this._setStatus('offline');
    this._schedule(Math.min(this.initialRetryInterval * 2 ** this._failures++, this.maxRetryInterval));
  }

  // one timer for both polling and retries
  _schedule(delay) {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.checkConnection(), delay);
  }

  _setStatus(status) {
    if (this.status === status) return;
    this.status = status;
    for (const handler of this.eventHandlers[status]) {
      try {
        handler();
      } catch (error) {
        console.error(`Error in ${status} event handler:`, error);
      }
    }
  }
}

export { OnlineService };
