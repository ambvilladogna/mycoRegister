// List Species Modal component
import { attachAutocomplete } from './autocomplete.js';
import L from 'leaflet';
import ModalUtils from '../utils/modal.js';
import { buildSelector, withinRadius, uniqueSpecies, withCensusDetails, renderReport } from '../utils/speciesReport.js';

const cssUrl = new URL('/css/species-report.css', window.location.origin).href;

const THUNDERFOREST_API_KEY = __THUNDERFOREST_API_KEY__;

const listSpeciesModal = {
  addLocalityField: function (container, index) {
    const fieldGroup = document.createElement('div');
    fieldGroup.className = 'form-group';
    fieldGroup.dataset.fieldIndex = index;
    fieldGroup.classList.toggle('position-relative', true);
    fieldGroup.innerHTML = `
      <label for="locality-${index}">Località ${index > 1 ? index : ''}:</label>
      <input type="text" id="locality-${index}" name="locality" class="locality-field" autocomplete="off">
    `;
    container.appendChild(fieldGroup);

    const input = fieldGroup.querySelector(`#locality-${index}`);
    attachAutocomplete(input, text => this.fungiService.findValues('locality', text));
    this.setupFieldWatcher(input, container, 'locality');
  },

  addCollectorField: function (container, index) {
    const fieldGroup = document.createElement('div');
    fieldGroup.className = 'form-group';
    fieldGroup.dataset.fieldIndex = index;
    fieldGroup.classList.toggle('position-relative', true);
    fieldGroup.innerHTML = `
      <label for="collector-${index}">Raccoglitore ${index > 1 ? index : ''}:</label>
      <input type="text" id="collector-${index}" name="collector" class="collector-field" autocomplete="off">
    `;
    container.appendChild(fieldGroup);

    const input = fieldGroup.querySelector(`#collector-${index}`);
    attachAutocomplete(input, text => this.fungiService.findValues('collector', text));
    this.setupFieldWatcher(input, container, 'collector');
  },

  setupFieldWatcher: function (input, container, fieldType) {
    const self = this;
    input.addEventListener('input', () => {
      if (input.value.trim()) {
        const allFields = container.querySelectorAll(`input[name="${fieldType}"]`);
        const lastField = allFields[allFields.length - 1];

        if (lastField === input) {
          if (fieldType === 'locality') {
            self.localityCount++;
            self.addLocalityField(container, self.localityCount);
          } else if (fieldType === 'collector') {
            self.collectorCount++;
            self.addCollectorField(container, self.collectorCount);
          }
        }
      }
    });
  },

  // Function to toggle between locality fields and map search
  setupCoordinatesToggle: function (modalBody, self) {
    const checkbox = modalBody.querySelector('#use-coordinates');
    const localityContainer = modalBody.querySelector('#locality-fields-container');
    const mapContainer = modalBody.querySelector('#map-search-container');
    const radiusInput = modalBody.querySelector('#search-radius');
    const decrementButton = modalBody.querySelector('#decrement-radius');
    const incrementButton = modalBody.querySelector('#increment-radius');

    let map = null;
    let marker = null;
    let circle = null;
    let selectedCoords = null;

    function updateRadiusAndCircle(newRadius) {
      // Make sure radius is a number and respects the minimum (0.1)
      let radiusKm = Math.max(0.1, parseFloat(newRadius));

      // Round to one decimal place to avoid floating point issues
      radiusKm = Math.round(radiusKm * 10) / 10;

      // Update the input value
      radiusInput.value = radiusKm;

      // Update the circle on the map if a center has been selected
      if (circle && selectedCoords) {
        map.removeLayer(circle);
        circle = L.circle(selectedCoords, {
          radius: radiusKm * 1000, // Convert km to meters
          color: '#2c5530',
          fillColor: '#2c5530',
          fillOpacity: 0.2
        }).addTo(map);
      }
    }

    // Handlers for increment/decrement buttons
    decrementButton.addEventListener('click', function () {
      const currentRadius = parseFloat(radiusInput.value) || 0.5;
      updateRadiusAndCircle(currentRadius - 0.1);
    });

    incrementButton.addEventListener('click', function () {
      const currentRadius = parseFloat(radiusInput.value) || 0.5;
      updateRadiusAndCircle(currentRadius + 0.1);
    });

    // Update the circle radius when the input is changed manually
    radiusInput.addEventListener('input', function () {
      updateRadiusAndCircle(this.value);
    });

    function initializeMap() {
      if (map) return; // Already initialized

      map = L.map(modalBody.querySelector('#map'), {
        center: [45.896178, 9.982462],
        zoom: 12.50,
        zoomControl: false
      });

      L.control.zoom({
        position: 'bottomright'
      }).addTo(map);

      L.tileLayer('https://tile.thunderforest.com/landscape/{z}/{x}/{y}.png?apikey=' + THUNDERFOREST_API_KEY, {
        attribution: 'Maps &copy; <a href="https://www.thunderforest.com">Thunderforest</a>, Data &copy; <a href="http://osm.org/copyright">OpenStreetMap</a> contributors'
      }).addTo(map);

      // Add click handler to select center point
      map.on('click', function (e) {
        selectedCoords = e.latlng;

        // Remove existing marker and circle
        if (marker) map.removeLayer(marker);
        if (circle) map.removeLayer(circle);

        // Add new marker
        marker = L.marker(e.latlng).addTo(map);

        // Add circle based on radius
        const radiusInput = modalBody.querySelector('#search-radius');
        const radiusKm = parseFloat(radiusInput.value) || 0.5;
        circle = L.circle(e.latlng, {
          radius: radiusKm * 1000, // Convert km to meters
          color: '#2c5530',
          fillColor: '#2c5530',
          fillOpacity: 0.2
        }).addTo(map);

        // Update coordinates display
        const coordsInput = modalBody.querySelector('#center-coords');
        coordsInput.value = `${e.latlng.lat.toFixed(6)}, ${e.latlng.lng.toFixed(6)}`;
      });
    }

    checkbox.addEventListener('change', function () {
      if (this.checked) {
        // Switch to map mode
        localityContainer.classList.toggle('hidden', true);
        mapContainer.classList.toggle('hidden', false);

        // Initialize map after container is visible
        setTimeout(() => {
          if (!modalBody.isConnected) return; // closed in the meantime
          initializeMap();
          map.invalidateSize(); // Refresh map size
        }, 100);
      } else {
        // Switch to locality fields mode
        localityContainer.classList.toggle('hidden', false);
        mapContainer.classList.toggle('hidden', true);
      }
    });

    return { destroy: () => map?.remove() };
  },

  show: async function (fungiService) {
    this.fungiService = fungiService;
    const self = this;
    ModalUtils.create('Estrai elenco specie', function (modalBody, close) {
      modalBody.innerHTML = `
      <div>
      <form autocomplete="off">
          <div class="form-group">
              <label for="date-from">Raccolto da:</label>
              <input type="date" id="date-from" name="date-from">
          </div>
          <div class="form-group">
              <label for="date-to">Raccolto fino a:</label>
              <input type="date" id="date-to" name="date-to">
          </div>      
          <div class="form-group">
              <label>
                  <input type="checkbox" id="use-coordinates" name="use-coordinates">
                  Usa coordinate geografiche
              </label>
          </div>
          
          <div id="locality-fields-container">
              <div id="locality-container"></div>
          </div>
          
          <div id="map-search-container" class="hidden">
              <div class="form-group">
                  <label for="area-desc">Descrizione:</label>
                  <input type="text" id="area-desc" name="area-desc" placeholder="Dai un nome all'area di ricerca">
              </div>
              <div class="form-group">
                  <label for="center-coords">Coordinate centro:</label>
                  <input type="text" id="center-coords" name="center-coords" readonly placeholder="Clicca sulla mappa">
              </div>
              <div class="form-group">
                  <label for="search-radius">Raggio di ricerca (km):</label>
                  
                  <div class="search-radius-container">
                      <button type="button" id="decrement-radius" class="search-radius-button-right">-</button>
                      <input type="number" id="search-radius" name="search-radius" min="0.1" step="0.1" value="0.5" class="search-radius-input">
                      <button type="button" id="increment-radius" class="search-radius-button-left">+</button>
                  </div>
              </div>
              <div class="form-group">
                  <label>Clicca sulla mappa per selezionare il centro della ricerca</label>
                  <div id="map" class="search-radius-map"></div>
              </div>
          </div>
          
          <div id="collector-container"></div>
          
          <div class="btnColumn">
              <button type="submit" class="btn primary maxWidth">Estrai</button>
              <button type="button" id="cancel-btn" class="btn primary maxWidth">Annulla</button>
          </div>    
      </form>
      <div id="modal-message"></div>
      </div>
      `;

      let coordinates = null;
      // Initialize first locality and collector fields
      const localityContainer = modalBody.querySelector('#locality-container');
      const collectorContainer = modalBody.querySelector('#collector-container');

      self.localityCount = 1;
      self.collectorCount = 1;

      self.addLocalityField(localityContainer, self.localityCount);
      self.addCollectorField(collectorContainer, self.collectorCount);

      const submitBtn = modalBody.querySelector('button[type="submit"]');
      if (submitBtn) {
        submitBtn.addEventListener('click', async (event) => {
          event.preventDefault();

          const dateFrom = modalBody.querySelector('#date-from').value;
          const dateTo = modalBody.querySelector('#date-to').value;

          const useCoordinates = modalBody.querySelector('#use-coordinates').checked;

          const areaDesc = modalBody.querySelector('#area-desc').value.trim();

          const centerCoords = modalBody.querySelector('#center-coords').value;
          if (useCoordinates && !centerCoords) {
            const messageDiv = modalBody.querySelector('#modal-message');
            messageDiv.className = 'modal-error';
            messageDiv.textContent = 'Seleziona il centro delle coordinate sulla mappa.';
            return;
          }
          const [centerLat, centerLng] = centerCoords.split(',').map(parseFloat);

          const searchRadius = parseFloat(modalBody.querySelector('#search-radius').value) || 0.5;

          const localityFields = modalBody.querySelectorAll('input[name="locality"]');
          const localityValues = Array.from(localityFields)
            .map(field => field.value.trim())
            .filter(value => value !== '');

          const collectorFields = modalBody.querySelectorAll('input[name="collector"]');
          const collectorValues = Array.from(collectorFields)
            .map(field => field.value.trim())
            .filter(value => value !== '');

          const filters = { dateFrom, dateTo, useCoordinates, localities: localityValues, collectors: collectorValues };
          const messageDiv = modalBody.querySelector('#modal-message');

          try {
            let samples = await self.fungiService.findSamples(buildSelector(filters),
              ['taxonGenus', 'taxonSpecies', 'authority', 'localityCoordinates']);
            if (useCoordinates) {
              samples = withinRadius(samples, { lat: centerLat, lng: centerLng }, searchRadius);
            }
            const species = await withCensusDetails(uniqueSpecies(samples),
              (genus, name) => self.fungiService.getCensusTaxon(genus, name));
            // with a map search the area description stands for the localities
            const area = areaDesc ? [`${areaDesc} (entro ${searchRadius} km)`] : [];

            const htmlContent = renderReport({
              ...filters,
              localities: useCoordinates ? area : filters.localities,
              species,
              totalSamples: samples.length,
              cssUrl
            });

            // Create a Blob from the HTML content
            const blob = new Blob([htmlContent], { type: 'text/html' });
            const url = URL.createObjectURL(blob);

            // Some browsers block a window opened after an await: offer a link instead
            messageDiv.textContent = '';
            if (!window.open(url, '_blank')) {
              const link = Object.assign(document.createElement('a'), { href: url, target: '_blank', textContent: 'Apri il report' });
              messageDiv.className = '';
              messageDiv.append(link);
            }
          } catch (error) {
            messageDiv.className = 'modal-error';
            messageDiv.textContent = error.message || 'Errore durante l\'esecuzione della query.';
          }
        });
      }

      const cancelBtn = modalBody.querySelector('#cancel-btn');
      if (cancelBtn) {
        cancelBtn.addEventListener('click', async () => {
          close();
        });
      }

      coordinates = self.setupCoordinatesToggle(modalBody, self);
      return () => coordinates?.destroy();
    }).show();
  }
};

export { listSpeciesModal };