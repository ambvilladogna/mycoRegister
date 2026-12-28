// autocomplete.js - suggestion list under a text input
// getMatches(text) returns (or resolves to) the values to suggest for the trimmed input text.
// Picking a value fires 'input' and 'change' on the field, so callers need no extra hook.

export function attachAutocomplete(input, getMatches) {
  const list = document.createElement('div');
  list.className = 'autocomplete-container hidden';
  input.setAttribute('autocomplete', 'off');
  input.parentNode.classList.add('position-relative');
  input.after(list);

  let request = 0;    // newer input, blur or pick make a pending answer stale
  let picking = false;

  const close = () => {
    request++;
    list.classList.add('hidden');
  };
  const activate = item => {
    list.querySelector('.active')?.classList.remove('active');
    item.classList.add('active');
    item.scrollIntoView({ block: 'nearest' });
  };
  const pick = value => {
    close();
    input.value = value;
    picking = true;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    picking = false;
  };

  input.addEventListener('input', async () => {
    if (picking) return;
    const text = input.value.trim();
    close();
    if (!text) return;
    const current = request;
    const matches = await getMatches(text);
    if (current !== request || !matches.length) return;
    list.replaceChildren(...matches.map(value => {
      const item = document.createElement('div');
      item.className = 'autocomplete-item';
      item.textContent = value;
      item.addEventListener('click', () => pick(value));
      item.addEventListener('mouseover', () => activate(item));
      return item;
    }));
    list.classList.remove('hidden');
  });

  // pressing on the list must not take the focus away, so blur means "left the field"
  list.addEventListener('mousedown', e => e.preventDefault());
  input.addEventListener('blur', close);

  input.addEventListener('keydown', e => {
    if (list.classList.contains('hidden')) return;
    const active = list.querySelector('.active');
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const next = e.key === 'ArrowDown'
        ? (active ? active.nextElementSibling : list.firstElementChild)
        : active?.previousElementSibling;
      if (next) activate(next);
    } else if (e.key === 'Enter' && active) {
      e.preventDefault();
      pick(active.textContent);
    } else if (e.key === 'Escape') {
      e.preventDefault(); // close the suggestions, not the modal
      close();
    }
  });
}
