// Fungi Sample Form Component
// uses /js/models/fungiSample.js';
// uses /js/services/FungiService.js';

import { attachAutocomplete } from './autocomplete.js';
import DOMPurify from 'dompurify';
const GPS_MAX_ACCURACY_M = 100;
const GPS_OPTIONS = { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 };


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

    this.captureGPSBtn = document.getElementById('captureGPS');
    this.gpsStatusSpan = document.getElementById('gpsStatus');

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
      attachAutocomplete(input, text => {
        if (field === 'taxonGenus') return this.fungiService.getGenus(text);
        if (field === 'taxonSpecies') {
          const genus = this.formFields.taxonGenus.value.trim();
          return genus ? this.fungiService.getSpecies(genus, text.toLowerCase()) : [];
        }
        return this.fungiService.findValues(field, text);
      });
    }
  }

  validateBinomialNomenclature(value, type) {
    if (!value || !value.trim()) return value;

    let formatted;

    if (type === 'genus') {
      formatted = value.trim();
      // Genus should be capitalized and contain only letters
      formatted = formatted.charAt(0).toUpperCase() + formatted.slice(1).toLowerCase();
      // Remove any non-letter characters except spaces/hyphens for compound names
      formatted = formatted.replace(/[^a-zA-Z\s-]/g, '');
    } else if (type === 'species') {
      formatted = value;
      // Species should be lowercase and contain only letters
      formatted = formatted.toLowerCase();
      // Remove any non-letter characters except spaces, hyphens and periods
      formatted = formatted.replace(/[^a-zA-Z\s.-]/g, '');
      // Replace multiple consecutive spaces with a single space
      formatted = formatted.replace(/\s+/g, ' ');
    }

    return formatted;
  }

  // Authority and current name are not typed: they follow genus and species
  async updateTaxonInfo() {
    const { taxonGenus, taxonSpecies, authority } = this.formFields;
    const taxon = () => `${taxonGenus.value.trim()}|${taxonSpecies.value.trim()}`;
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
    document.getElementById('currentNameRow').classList.toggle('hidden', !html);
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

  setGPSStatus(state, text) {
    this.gpsStatusSpan.dataset.state = state;
    this.gpsStatusSpan.textContent = text;
  }

  getCurrentPosition() {
    return new Promise((resolve, reject) => {
      navigator.geolocation.getCurrentPosition(resolve, reject, GPS_OPTIONS);
    });
  }

  // Fill the coordinates field; on failure its content is left as it is
  async captureGPSCoordinates() {
    if (this.isCapturingGPS) return;

    if (!navigator.geolocation) {
      this.setGPSStatus('error', 'GPS non disponibile');
      return;
    }

    const request = ++this.gpsRequest;
    this.isCapturingGPS = true;
    this.setGPSStatus('acquiring', 'Acquisizione...');

    try {
      const { coords } = await this.getCurrentPosition();
      if (request !== this.gpsRequest) return; // the form was closed meanwhile
      const accuracy = Math.round(coords.accuracy);

      // GPS is typically < 50 m; IP-based fixes are often > 1000 m
      if (coords.accuracy > GPS_MAX_ACCURACY_M) {
        throw new Error(`Precisione GPS insufficiente (${accuracy}m)`);
      }

      this.formFields.localityCoordinates.value =
        `${coords.latitude.toFixed(6)}, ${coords.longitude.toFixed(6)}`;
      this.showClearButtonIfNeeded('localityCoordinates');
      this.setGPSStatus('success', `✓ (±${accuracy}m)`);
      this.isFormDirty = true;

    } catch (error) {
      if (request !== this.gpsRequest) return;
      console.error('Error capturing GPS coordinates:', error);
      this.setGPSStatus('error', error.message || 'GPS non disponibile');
    } finally {
      this.isCapturingGPS = false;
    }
  }

  // Set up event listeners
  setupEventListeners() {
    this.captureGPSBtn.addEventListener('click', () => this.captureGPSCoordinates());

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

    // Track form changes with binomial nomenclature validation and authority auto-completion
    for (const field in this.formFields) {
      if (this.formFields[field]) {
        // Special handling for taxonomic fields
        if (field === 'taxonGenus' || field === 'taxonSpecies') {
          this.formFields[field].addEventListener('input', (e) => {
            this.isFormDirty = true;
            this.showClearButtonIfNeeded(field);

            // Real-time validation and formatting
            const type = field === 'taxonGenus' ? 'genus' : 'species';
            const currentValue = e.target.value;
            const formattedValue = this.validateBinomialNomenclature(currentValue, type);

            // Only update if the value actually changed (prevents cursor jumping)
            if (currentValue !== formattedValue) {
              const cursorPosition = e.target.selectionStart;
              e.target.value = formattedValue;
              // Restore cursor position
              e.target.setSelectionRange(cursorPosition, cursorPosition);
            }
          });

          // Check for authority auto-completion on blur
          this.formFields[field].addEventListener('blur', (e) => {
            const type = field === 'taxonGenus' ? 'genus' : 'species';
            const formattedValue = this.validateBinomialNomenclature(e.target.value, type);
            e.target.value = formattedValue;

            this.updateTaxonInfo();
          });
          // a picked suggestion does not leave the field
          this.formFields[field].addEventListener('change', () => this.updateTaxonInfo());
        }
        else {
          // Standard input handling for other fields
          this.formFields[field].addEventListener('input', () => {
            this.isFormDirty = true;
            this.showClearButtonIfNeeded(field);
          });
        }
      }
    }

    // Prevent accidental navigation away from dirty form
    window.addEventListener('beforeunload', (e) => {
      if (this.isFormDirty && !this.modal.classList.contains('hidden')) {
        e.preventDefault();
        return '';
      }
    });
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
      const confirmClose = confirm('Ci sono modifiche non salvate. Sei sicuro di voler chiuder questa scheda?');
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
  async handleSubmit() {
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

      // Reset form and close modal
      this.resetForm();
      this.closeModal();

      // Trigger event to refresh fungi sample list
      window.dispatchEvent(new CustomEvent('fungi-sample-saved'));

    } catch (err) {
      console.error('Error saving fungi sample', err);
      this.showMessage('error', `Errore ${this.isEditing ? 'aggiornando' : 'creando'} il campione`);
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
    // Clear previous error messages
    const errorElements = this.form.querySelectorAll('.error-message');
    errorElements.forEach(el => el.remove());

    let isValid = true;

    // Validate required fields
    this.fungiSampleModel.requiredFields.forEach(field => {
      const inputElement = this.formFields[field];
      if (inputElement && !inputElement.value.trim()) {
        this.showInputError(inputElement, `${this.formatFieldName(field)} è obbligatorio`);
        isValid = false;
      }
    });

    return isValid;
  }

  // Format field name for display
  formatFieldName(field) {
    // Convert camelCase to Title Case
    return field
      .replace(/([A-Z])/g, ' $1')
      .replace(/^./, str => str.toUpperCase());
  }

  // Show input error
  showInputError(inputElement, message) {
    const errorElement = document.createElement('div');
    errorElement.className = 'error-message';
    errorElement.textContent = message;

    // Insert error message after input
    inputElement.parentNode.insertBefore(errorElement, inputElement.nextSibling);

    // Highlight input
    inputElement.classList.toggle('highlight-input', true);

    // Add event listener to clear error when input changes
    const clearError = () => {
      if (errorElement.parentNode) {
        errorElement.remove();
        inputElement.classList.toggle('highlight-input', false);
        inputElement.removeEventListener('input', clearError);
      }
    };

    inputElement.addEventListener('input', clearError);
  }

  // Show message
  showMessage(type, message) {
    // Check if message container exists
    let messageContainer = document.getElementById('form-message');

    // Create if not exists
    if (!messageContainer) {
      messageContainer = document.createElement('div');
      messageContainer.id = 'form-message';
      document.body.appendChild(messageContainer);
    }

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
    setTimeout(() => {
      messageContainer.remove();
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
  resetForm() {
    // Clear form
    this.form.reset();

    this.gpsRequest++; // drop a position still being acquired
    this.gpsStatusSpan.textContent = '';
    this.authorityKey = '';
    this.showCurrentName();

    // Reset edit mode
    this.isEditing = false;
    this.currentId = null;
    this.formTitle.textContent = 'Aggiungi un nuovo campione';
    this.fungiIdInput.value = '';

    // Reset exsiccata code visibility
    this.sampleInfo.classList.add('hidden');

    // Clear any error styling
    for (const field in this.formFields) {
      if (this.formFields[field]) {
        this.formFields[field].classList.toggle('highlight-input', false);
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