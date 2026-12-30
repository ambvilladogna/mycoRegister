// Fungi Sample Form Component
// uses /js/models/fungiSample.js';
// uses /js/services/FungiService.js';

import { attachAutocomplete } from './autocomplete.js';
import DOMPurify from 'dompurify';
import { pickCoordinates } from './coordinatesPicker.js';

const GPS_MAX_ACCURACY_M = 100;
const GPS_OPTIONS = { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 };

// Fields shared by the samples of a raccolta: they survive "save and add another"
const RACCOLTA_FIELDS = ['collectionDate', 'collector', 'locality', 'localityElevation',
  'localityCoordinates', 'determiner'];

// The single name field: first word the genus, the rest the species
function splitName(value) {
  const [genus = '', ...species] = value.trim().split(/\s+/);
  return { taxonGenus: genus, taxonSpecies: species.join(' ') };
}

// Applied while typing, so a trailing space must survive
function formatName(value) {
  const clean = value.replace(/[^a-zA-Z\s.-]/g, '').replace(/\s+/g, ' ').trimStart().toLowerCase();
  return clean.charAt(0).toUpperCase() + clean.slice(1);
}

const MAX_RACCOLTE = 20; // cards shown, the filter reaches the older ones

class FungiSampleForm {
  constructor(config) {
    this.fungiSampleModel = config.fungiSampleModel;
    this.fungiService = config.fungiService;
    this.currentId = null;
    this.isEditing = false;
    this.isFormDirty = false;
    this.authorityKey = ''; // taxon the authority field belongs to
    this.isCapturingGPS = false;
    this.gpsRequest = 0;
    this.isSaving = false;
    this.raccolte = [];
  }

  // Initialize form
  async init() {
    // Get modal elements
    this.modal = document.getElementById('fungi-sample-modal');
    if (!this.modal) return;

    this.closeModalBtn = document.querySelector('.close-modal');

    // Get form elements
    this.form = document.getElementById('fungi-sample-form');
    this.formTitle = document.getElementById('form-title');
    this.fungiIdInput = document.getElementById('fungi-id');
    this.cancelBtn = document.getElementById('cancel-edit');
    this.sampleInfo = document.getElementById('sampleInfo');

    this.nameInput = document.getElementById('taxonName');
    this.raccoltaPicker = document.getElementById('raccoltaPicker');
    this.raccoltaFilter = document.getElementById('raccoltaFilter');
    this.raccoltaList = document.getElementById('raccoltaList');
    this.saveAndAddBtn = document.getElementById('save-and-add');
    this.pickOnMapBtn = document.getElementById('pickOnMap');
    this.captureGPSBtn = document.getElementById('captureGPS');

    // Get all form input fields
    this.formFields = {};
    this.fungiSampleModel.allFields.forEach(field => {
      // Skip type and fields starting with _
      if (field === 'type' || field === 'sampleType' || field.startsWith('_')) return;
      const element = document.getElementById(field);
      if (element) {
        this.formFields[field] = element;
      }
    });

    // Fetch and set up autocomplete data
    this.setupAutocomplete();

    // Set up event listeners
    this.setupEventListeners();
  }

  setupAutocomplete() {
    const none = ['collectionDate', 'localityCoordinates', 'notes', 'authority'];
    for (const [field, input] of Object.entries(this.formFields)) {
      if (input.tagName === 'SELECT' || none.includes(field)) continue;
      attachAutocomplete(input, text => this.fungiService.findValues(field, text));
    }
    attachAutocomplete(this.nameInput, text => this.fungiService.getNames(text));
  }

  // Authority and current name are not typed: they follow genus and species
  async updateTaxonInfo() {
    const { authority } = this.formFields;
    const taxon = () => Object.values(splitName(this.nameInput.value)).join('|');
    const key = taxon();
    const [genus, species] = key.split('|');
    const found = genus && species ? await this.fungiService.getAuthority(genus, species) : {};
    if (taxon() !== key) return; // the taxon changed while searching

    // a stored authority unknown to the census is kept as long as the taxon is the same
    if (key !== this.authorityKey) authority.value = found.authority || '';
    else if (!authority.value) authority.value = found.authority || '';
    this.authorityKey = key;
    this.showCurrentName(found.currentName);
  }

  showCurrentName(html = '') {
    document.getElementById('currentName').innerHTML = DOMPurify.sanitize(html);
  }

  // Function to show clear button when field has content
  showClearButtonIfNeeded(fieldName) {
    const field = document.getElementById(fieldName);
    const clearButton = document.getElementById('clear-' + fieldName);

    if (field && clearButton) {
      const hasContent = field.value && field.value.trim() !== '';
      if (hasContent)
        clearButton.classList.remove('hidden');
      else
        clearButton.classList.add('hidden');
    }
  }

  getCurrentPosition() {
    return new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, GPS_OPTIONS);
    });
  }

  setCoordinates(latitude, longitude) {
    this.formFields.localityCoordinates.value = `${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
    this.showClearButtonIfNeeded('localityCoordinates');
    this.isFormDirty = true;
  }

  // The map starts from the coordinates already in the field, if they can be read
  async chooseOnMap() {
    if (!navigator.onLine) {
      this.showMessage('error', 'La mappa richiede una connessione');
      return;
    }
    const match = this.formFields.localityCoordinates.value
      .match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
    const point = await pickCoordinates(match && [Number(match[1]), Number(match[2])]);
    if (!point) return;
    this.gpsRequest++; // a position still being acquired must not overwrite the choice
    this.setCoordinates(point.lat, point.lng);
  }

  // Fill the coordinates field; on failure its content is left as it is
  async captureGPSCoordinates() {
    if (this.isCapturingGPS) return;

    if (!navigator.geolocation) {
      this.showMessage('error', 'GPS non disponibile');
      return;
    }

    const request = ++this.gpsRequest;
    this.isCapturingGPS = true;
    this.captureGPSBtn.classList.add('acquiring');

    try {
      const { coords } = await this.getCurrentPosition();
      if (request !== this.gpsRequest) return; // the form was closed meanwhile
      const accuracy = Math.round(coords.accuracy);

      // GPS is typically < 50 m; IP-based fixes are often > 1000 m
      if (coords.accuracy > GPS_MAX_ACCURACY_M) {
        throw new Error(`Precisione GPS insufficiente (${accuracy}m)`);
      }

      this.setCoordinates(coords.latitude, coords.longitude);
      this.showMessage('success', `Posizione acquisita (±${accuracy}m)`);

    } catch (error) {
      if (request !== this.gpsRequest) return;
      console.error('Error capturing GPS coordinates:', error);
      this.showMessage('error', error.message || 'GPS non disponibile');
    } finally {
      this.isCapturingGPS = false;
      this.captureGPSBtn.classList.remove('acquiring');
    }
  }

  // Set up event listeners
  setupEventListeners() {
    this.captureGPSBtn.addEventListener('click', () => this.captureGPSCoordinates());
    this.pickOnMapBtn.addEventListener('click', () => this.chooseOnMap());

    // Form submission
    this.form.addEventListener('submit', (e) => {
      e.preventDefault();
      this.handleSubmit();
    });

    // Use event delegation to handle all clear buttons with a single listener
    this.form.addEventListener('click', (event) => {
      // Check if the clicked element is a clear button
      if (event.target.classList.contains('clear-form-input-btn') || event.target.classList.contains('clear-form-text-btn')) {
        const buttonId = event.target.id;

        // Extract field name from button ID (remove 'clear-' prefix)
        const fieldName = buttonId.replace('clear-', '');

        // Find the corresponding form element
        const formElement = document.getElementById(fieldName);

        if (formElement) {
          // Clear the field based on its type
          // works only with input text and textarea elements
          if (formElement.value !== undefined) {
            formElement.value = '';
          }
          this.isFormDirty = true;
          // Hide the clear button after clearing
          event.target.classList.add('hidden');

          // Trigger change event to notify other scripts
          formElement.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
    });

    this.saveAndAddBtn.addEventListener('click', () => this.handleSubmit(true));

    // Enter (the confirm key of phone keyboards) moves to the next field, never saves
    this.form.addEventListener('keydown', e => {
      if (e.key !== 'Enter' || e.defaultPrevented || e.target.tagName !== 'INPUT') return;
      e.preventDefault();
      this.focusNextField(e.target);
    });

    // a field that gets a value loses its error
    for (const type of ['input', 'change']) {
      this.form.addEventListener(type, ({ target }) => {
        if (target.value.trim()) this.clearErrors(target.closest('.form-group'));
      });
    }

    this.raccoltaFilter.addEventListener('input', () => this.showRaccolte());
    // the highlighted card follows what is in the fields
    this.form.addEventListener('input', () => this.markRaccolta());

    // Cancel button
    this.cancelBtn.addEventListener('click', (e) => {
      e.preventDefault();
      this.attemptToCloseForm();
    });

    // Close modal button
    if (this.closeModalBtn) {
      this.closeModalBtn.addEventListener('click', () => {
        this.attemptToCloseForm();
      });
    }

    // Close modal when clicking outside
    window.addEventListener('click', (e) => {
      if (e.target === this.modal) {
        this.attemptToCloseForm();
      }
    });

    // The name is formatted while typing; authority and current name follow it
    this.nameInput.addEventListener('input', () => {
      this.isFormDirty = true;
      const { value, selectionStart } = this.nameInput;
      const formatted = formatName(value);
      // Only update if the value actually changed (prevents cursor jumping)
      if (formatted !== value) {
        this.nameInput.value = formatted;
        this.nameInput.setSelectionRange(selectionStart, selectionStart);
      }
      this.showClearButtonIfNeeded('taxonName');
    });
    // a picked suggestion does not leave the field, so both events are needed
    for (const type of ['blur', 'change']) {
      this.nameInput.addEventListener(type, () => this.updateTaxonInfo());
    }

    // Track form changes
    for (const field in this.formFields) {
      this.formFields[field].addEventListener('input', () => {
        this.isFormDirty = true;
        this.showClearButtonIfNeeded(field);
      });
    }

    // Prevent accidental navigation away from dirty form
    window.addEventListener('beforeunload', (e) => {
      if (this.isFormDirty && !this.modal.classList.contains('hidden')) {
        e.preventDefault();
        return '';
      }
    });
  }

  focusNextField(current) {
    const fields = [...this.form.querySelectorAll('input:not([type="hidden"]), textarea')]
      .filter(field => !this.form.contains(field.closest('.hidden'))); // skip hidden rows
    const next = fields[fields.indexOf(current) + 1];
    if (next) next.focus();
    else current.blur();
  }

  async loadRaccolte() {
    try {
      this.raccolte = this.isEditing ? [] : await this.fungiService.getRaccolte();
    } catch (err) {
      console.error('Error loading raccolte', err);
      this.raccolte = []; // the form works without them
    }
    this.raccoltaPicker.classList.toggle('hidden', !this.raccolte.length);
    this.showRaccolte();
  }

  showRaccolte() {
    const wanted = this.raccoltaFilter.value.trim().toLowerCase();
    const found = this.raccolte
      .filter(r => `${r.locality} ${r.collector}`.toLowerCase().includes(wanted))
      .slice(0, MAX_RACCOLTE);
    this.raccoltaList.replaceChildren(...found.map(raccolta => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'raccolta-card';
      const place = document.createElement('strong');
      const [year, month, day] = String(raccolta.collectionDate).split('-');
      place.textContent = `${day}/${month}/${year?.slice(2)} · ${raccolta.locality}`;
      const who = document.createElement('span');
      who.textContent = raccolta.collector;
      const count = document.createElement('small');
      count.textContent = raccolta.count === 1 ? '1 campione' : `${raccolta.count} campioni`;
      card.append(place, who, count);
      card.raccolta = raccolta;
      card.addEventListener('click', () => this.pickRaccolta(raccolta));
      return card;
    }));
    this.markRaccolta();
  }

  markRaccolta() {
    const same = (r, field) => String(r[field] ?? '').trim().toLowerCase()
      === this.formFields[field].value.trim().toLowerCase();
    for (const card of this.raccoltaList.children) {
      const picked = ['collectionDate', 'collector', 'locality'].every(field => same(card.raccolta, field));
      card.setAttribute('aria-pressed', String(picked));
    }
  }

  pickRaccolta(raccolta) {
    for (const field of RACCOLTA_FIELDS) {
      this.formFields[field].value = raccolta[field] || '';
      this.showClearButtonIfNeeded(field);
      if (raccolta[field]) this.clearErrors(this.formFields[field].closest('.form-group'));
    }
    this.isFormDirty = true;
    this.markRaccolta();
  }

  // Toggle exsiccata code field visibility
  toggleExsiccataCodeField() {
    const selectedType = document.getElementById('data-type').value;
    if (selectedType === 'exsiccata') {
      this.sampleInfo.classList.remove('hidden');
    } else {
      this.sampleInfo.classList.add('hidden');
    }
  }

  // Attempt to close form, checking for unsaved changes
  attemptToCloseForm() {
    if (this.isFormDirty) {
      const confirmClose = confirm('Ci sono modifiche non salvate. Sei sicuro di voler chiudere questa scheda?');
      if (!confirmClose) {
        return;
      }
    }

    this.closeModal();
    this.resetForm();
  }

  // Open modal
  openModal() {
    this.modal.classList.toggle('hidden', false);

    // Reset scroll position to top
    const modalContent = this.modal.querySelector('.large-form-modal-content');
    if (modalContent) {
      modalContent.scrollTop = 0;
    }
    // Pre-set form fields values
    this.toggleExsiccataCodeField();
    this.saveAndAddBtn.classList.toggle('hidden', this.isEditing);
    this.raccoltaFilter.value = '';
    this.loadRaccolte();
    // set collection date to today if empty
    if (document.getElementById('collectionDate').value === '') {
      const today = new Date().toISOString().split('T')[0];
      document.getElementById('collectionDate').value = today;
    }
    // Add animation class if it exists
    setTimeout(() => {
      this.modal.classList.add('modal-open');
      // Double-check scroll reset after animation
      if (modalContent) {
        modalContent.scrollTop = 0;
      }
    }, 10);
    document.body.classList.toggle('overflow-hidden', true);
  }

  // Close modal
  closeModal() {
    this.modal.classList.remove('modal-open');

    // Allow time for animation to complete
    setTimeout(() => {
      this.modal.classList.toggle('hidden', true);
    }, 300);
    document.body.classList.toggle('overflow-hidden', false);
  }

  // Handle form submission
  async handleSubmit(addAnother = false) {
    if (this.isSaving) return; // a double tap must not save twice
    this.isSaving = true;
    try {
      // Validate form data
      if (!this.validateForm()) {
        return;
      }

      // Get form data
      const fungiSampleData = this.getFormData();

      // Determine if creating or updating
      let result;
      if (this.isEditing) {
        result = await this.fungiService.update(fungiSampleData);
      } else {
        result = await this.fungiService.create(fungiSampleData);
      }

      // Show success message
      this.showMessage('success', `Campione ${this.isEditing ? 'aggiornato' : 'creato'}.`);

      if (addAnother) {
        this.resetForm(RACCOLTA_FIELDS);
        this.toggleExsiccataCodeField();
        this.modal.querySelector('.large-form-modal-content')?.scrollTo?.(0, 0);
        this.nameInput.focus();
        await this.loadRaccolte(); // the counts have changed
      } else {
        this.resetForm();
        this.closeModal();
      }

      // Trigger event to refresh fungi sample list
      window.dispatchEvent(new CustomEvent('fungi-sample-saved'));

    } catch (err) {
      console.error('Error saving fungi sample', err);
      this.showMessage('error', `Errore ${this.isEditing ? 'aggiornando' : 'creando'} il campione`);
    } finally {
      this.isSaving = false;
    }
  }

  // Get form data
  getFormData() {
    const fungiSample = {};

    // Get values from all form fields
    for (const field in this.formFields) {
      if (this.formFields[field]) {
        fungiSample[field] = this.formFields[field].value.trim();
      }
    }

    Object.assign(fungiSample, splitName(this.nameInput.value));

    // Add sampleType
    const sampleType = document.getElementById('data-type') ? document.getElementById('data-type').value : '';
    fungiSample.sampleType = sampleType;

    // Add ID if editing
    if (this.isEditing && this.currentId) {
      fungiSample._id = this.currentId;
    }

    return fungiSample;
  }

  // Validate form data
  validateForm() {
    this.clearErrors();

    let isValid = true;

    // Validate required fields
    this.fungiSampleModel.requiredFields.forEach(field => {
      const inputElement = this.formFields[field];
      if (inputElement && !inputElement.value.trim()) {
        this.showInputError(inputElement, 'Campo obbligatorio');
        isValid = false;
      }
    });

    const { taxonGenus, taxonSpecies } = splitName(this.nameInput.value);
    if (!taxonGenus || !taxonSpecies) {
      this.showInputError(this.nameInput, 'Indica genere e specie');
      isValid = false;
    }

    if (!isValid) {
      // the Salva buttons are at the bottom: bring the first problem into view
      const first = this.form.querySelector('.highlight-input');
      first?.focus({ preventScroll: true });
      first?.scrollIntoView?.({ block: 'center' });
    }

    return isValid;
  }

  // Show input error
  showInputError(inputElement, message) {
    const errorElement = document.createElement('div');
    errorElement.className = 'error-message';
    errorElement.textContent = message;

    // below the field, outside the border that holds its buttons
    (inputElement.closest('.input-with-actions') || inputElement).after(errorElement);
    inputElement.classList.add('highlight-input');
  }

  // Remove the errors of one form group, or of the whole form
  clearErrors(container = this.form) {
    container.querySelectorAll('.error-message').forEach(el => el.remove());
    container.querySelectorAll('.highlight-input').forEach(el => el.classList.remove('highlight-input'));
  }

  showMessage(type, message) {
    // Check if message container exists
    let messageContainer = document.getElementById('form-message');

    // Set message
    messageContainer.textContent = message;
    messageContainer.className = `message ${type}`;

    // Style message
    if (type === 'success') {
      messageContainer.dataset.state = 'success';
      messageContainer.classList.add('message-type');
    } else {
      messageContainer.dataset.state = 'error';
      messageContainer.classList.add('message-type');
    }

    messageContainer.classList.add('sample-form-msg-container');

    // Clear message after delay
    clearTimeout(this.messageTimer); // an earlier message must not cut this one short
    this.messageTimer = setTimeout(() => {
      messageContainer.textContent = '';
      messageContainer.className = '';
    }, 3000);
  }

  // Load fungi sample data into form for editing
  async loadFungiSampleForEdit(fungiSampleId) {
    try {
      // Get fungi sample data
      const fungiSample = await this.fungiService.getById(fungiSampleId);

      // Set form to edit mode
      this.isEditing = true;
      this.currentId = fungiSampleId;
      this.formTitle.textContent = 'Modifica campione';

      // Set form values for all fields
      for (const field in this.formFields) {
        if (this.formFields[field] && fungiSample[field] !== undefined) {
          this.formFields[field].value = fungiSample[field] || '';
          this.showClearButtonIfNeeded(field);
        }
      }

      this.nameInput.value = `${fungiSample.taxonGenus || ''} ${fungiSample.taxonSpecies || ''}`.trim();
      this.showClearButtonIfNeeded('taxonName');
      this.fungiIdInput.value = fungiSampleId;

      // Open modal
      this.openModal();

      this.authorityKey = `${fungiSample.taxonGenus}|${fungiSample.taxonSpecies}`;
      await this.updateTaxonInfo();
      this.isFormDirty = false;

    } catch (err) {
      console.error('Error loading fungi sample for edit', err);
      this.showMessage('error', 'Errore durante il caricamento dei dati.');
    }
  }

  // Reset form
  resetForm(keep = []) {
    // Clear form, except for the fields to keep
    const kept = keep.map(field => [this.formFields[field], this.formFields[field].value]);
    this.form.reset();
    for (const [input, value] of kept) input.value = value;

    this.gpsRequest++; // drop a position still being acquired
    this.authorityKey = '';
    this.showCurrentName();

    // Reset edit mode
    this.isEditing = false;
    this.currentId = null;
    this.formTitle.textContent = 'Aggiungi un nuovo campione';
    this.fungiIdInput.value = '';

    // Reset exsiccata code visibility
    this.sampleInfo.classList.add('hidden');

    this.showClearButtonIfNeeded('taxonName');

    this.clearErrors();
    for (const field in this.formFields) {
      if (this.formFields[field]) {
        this.showClearButtonIfNeeded(field);
      }
    }

    // Reset form dirty state
    this.isFormDirty = false;

    if (this.modal) {
      const modalContent = this.modal.querySelector('.large-form-modal-content');
      if (modalContent) {
        modalContent.scrollTop = 0;
      }
    }
  }
};

export { FungiSampleForm };