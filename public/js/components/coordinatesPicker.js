// A dialog with a map: resolves with the point chosen, or null if given up
import L from 'leaflet';
import { addTiles, MAP_CENTER } from '../utils/mapTiles.js';

function pickCoordinates(initial) {
  const dialog = document.createElement('dialog');
  dialog.className = 'map-dialog';
  dialog.setAttribute('aria-label', 'Scegli le coordinate sulla mappa');
  dialog.innerHTML = `
    <p>Tocca la mappa nel punto di raccolta</p>
    <div class="map-dialog-map"></div>
    <div class="button-group">
      <button type="button" class="btn secondary" value="">Annulla</button>
      <button type="button" class="btn primary" value="ok" disabled>Usa questo punto</button>
    </div>`;
  document.body.append(dialog);
  dialog.showModal(); // the map needs a visible container to take its size

  const map = L.map(dialog.querySelector('.map-dialog-map'), {
    center: initial || MAP_CENTER,
    zoom: initial ? 15 : 12
  });
  addTiles(map);

  const confirm = dialog.querySelector('[value="ok"]');
  let point = null;
  let marker = null;
  const select = latlng => {
    point = latlng;
    if (marker) marker.setLatLng(latlng);
    else marker = L.circleMarker(latlng, { radius: 9 }).addTo(map);
    confirm.disabled = false;
  };
  if (initial) select(L.latLng(initial));
  map.on('click', e => select(e.latlng.wrap()));

  return new Promise(resolve => {
    dialog.querySelectorAll('.button-group button').forEach(button => {
      button.addEventListener('click', () => dialog.close(button.value));
    });
    // Escape closes this dialog only, not the form underneath
    dialog.addEventListener('keydown', e => e.stopPropagation());
    dialog.addEventListener('close', () => {
      map.remove();
      dialog.remove();
      resolve(dialog.returnValue === 'ok' ? point : null);
    });
  });
}

export { pickCoordinates };
