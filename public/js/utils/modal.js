// Modal dialogs. A modal lives from create() to close(): closing it (×, Esc, a click on the
// backdrop or from code) removes it, so every opening starts from a clean state.

const FADE_MS = 300; // matches the CSS transition of .modal
const open = [];     // close functions, topmost last
let counter = 0;

/**
 * @param {string} title - static text for the header
 * @param {(body: HTMLElement, close: Function) => (Function|void)} populate - fills the body;
 *        may return a cleanup function, run when the modal closes
 * @returns {{ show: Function, close: Function }}
 */
function create(title, populate) {
    const id = `dynamic-modal-${counter++}`;
    const element = document.createElement('div');
    element.id = id;
    element.className = 'modal hidden';
    element.innerHTML = `
        <div class="modal-content">
          <div class="modal-header">
            <h2>${title}</h2>
            <span class="close-modal">&times;</span>
          </div>
          <div class="modal-body" id="${id}-body"></div>
        </div>`;
    document.body.appendChild(element);

    let cleanup = null;
    let closed = false;

    function close() {
        if (closed) return;
        closed = true;
        open.splice(open.indexOf(close), 1);
        document.removeEventListener('keydown', onKey);
        cleanup?.();
        element.classList.remove('modal-open');
        setTimeout(() => element.remove(), FADE_MS);
    }

    function onKey(event) {
        // one Esc closes one modal
        if (event.key === 'Escape' && !event.defaultPrevented && open.at(-1) === close) {
            event.preventDefault();
            close();
        }
    }

    element.querySelector('.close-modal').addEventListener('click', close);
    element.addEventListener('click', event => {
        if (event.target === element) close();
    });
    document.addEventListener('keydown', onKey);
    open.push(close);

    cleanup = populate(element.querySelector('.modal-body'), close) || null;

    return {
        show() {
            element.classList.remove('hidden');
            setTimeout(() => { if (!closed) element.classList.add('modal-open'); }, 10);
        },
        close
    };
}

// Closes every open modal (e.g. when the session ends)
function closeAll() {
    [...open].reverse().forEach(close => close());
}

const ModalUtils = { create, closeAll };

export default ModalUtils;
