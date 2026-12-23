// The top-level views: exactly one is visible, and only showView() changes which

const VIEWS = { auth: 'auth-container', app: 'app-container', admin: 'admin-container' };
let current = null;

export function currentView() {
  return current;
}

export function showView(name) {
  if (!(name in VIEWS)) throw new Error(`Unknown view: ${name}`);
  current = name;
  for (const [view, id] of Object.entries(VIEWS)) {
    document.getElementById(id)?.classList.toggle('hidden', view !== name);
  }
}
