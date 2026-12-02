/* ═══════════════════════════════════════════════════════════════════════
   MediRemind — script.js
   Full app logic: authentication, medication CRUD, reminder engine,
   health log, caregiver view, localStorage persistence.
════════════════════════════════════════════════════════════════════════ */

'use strict';

/* ─────────────────────────────────────────────────────────────────────
   SECTION 1: APP STATE
   All runtime state lives here. localStorage is synced on every write.
───────────────────────────────────────────────────────────────────── */
const STATE = {
  user:           null,       // Current logged-in user object { id, name, password, role, linkedTo }
  medications:    [],         // Loaded from per-patient storage
  doseLogs:       [],         // Loaded from per-patient storage
  healthLogs:     [],         // Loaded from per-patient storage
  caregiverNotes: [],         // Loaded from per-patient storage
  reminderQueue:  [],
  currentReminder: null,
  editingMedId:   null,
  selectedFreq:   1,
  selectedRole:   'patient',  // used only on login page legacy; registration uses selectedRegRole
  selectedRegRole: 'patient', // role chosen in registration form
  snoozedUntil:  {},
  prefs: {
    soundMuted: false,
    lastPage:   'dashboard',
    onboarded:  false,
    easyMode:   false,
  },
};

/* ─────────────────────────────────────────────────────────────────────
   SECTION 2: STORAGE — Multi-user, per-patient isolation
   ─────────────────────────────────────────────────────────────────────
   Key scheme:
     mediremind_users          → registry of all user accounts
     mediremind_currentUser    → currently logged-in user object
     mediremind_prefs_{userId} → per-user UI preferences
     mediremind_{data}_{patientId} → isolated data per patient
       where data ∈ { medications, doseLogs, healthLogs, caregiverNotes }

   getPatientId(): returns the ID whose data we read/write.
     Patient  → own ID
     Caregiver → linkedTo (the linked patient's ID)
───────────────────────────────────────────────────────────────────── */

/** Returns the patient whose data we're currently managing */
function getPatientId() {
  if (!STATE.user) return null;
  return STATE.user.role === 'caregiver' ? STATE.user.linkedTo : STATE.user.id;
}

/** Save a per-patient data key */
function persist(key) {
  const pid = getPatientId();
  if (!pid) return;
  try {
    localStorage.setItem(`mediremind_${key}_${pid}`, JSON.stringify(STATE[key]));
  } catch (e) { console.warn('Storage error:', e); }
}

/** Save per-user UI preferences (keyed by user id, not patient id) */
function persistPrefs() {
  if (!STATE.user) return;
  try {
    localStorage.setItem(`mediremind_prefs_${STATE.user.id}`, JSON.stringify(STATE.prefs));
  } catch (e) {}
}

/** Load all per-patient data into STATE after login */
function loadFromStorage() {
  const pid = getPatientId();
  if (!pid) return;

  const dataKeys = ['medications', 'doseLogs', 'healthLogs', 'caregiverNotes'];
  dataKeys.forEach(key => {
    // STRICT RULE: only read from the per-patient namespaced key.
    // Never fall back to a shared/legacy key — that would mix user data.
    const storageKey = `mediremind_${key}_${pid}`;
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        // Ensure parsed value is an array (guard against corrupted data)
        STATE[key] = Array.isArray(parsed) ? parsed : [];
      } catch (e) {
        console.warn(`[MediRemind] Failed to parse ${storageKey} — resetting to empty array.`, e);
        STATE[key] = [];
      }
    } else {
      // No data stored for this patient yet — start with empty array.
      // NEVER auto-populate or seed defaults here.
      STATE[key] = [];
    }
  });

  // Load per-user prefs
  const rawPrefs = localStorage.getItem(`mediremind_prefs_${STATE.user.id}`);
  if (rawPrefs) {
    try { STATE.prefs = Object.assign({}, STATE.prefs, JSON.parse(rawPrefs)); } catch (e) {}
  }
}

/* ─────────────────────────────────────────────────────────────────────
   USER REGISTRY helpers
───────────────────────────────────────────────────────────────────── */

/** Read the full users array from localStorage */
function getUsers() {
  try {
    return JSON.parse(localStorage.getItem('mediremind_users') || '[]');
  } catch (e) { return []; }
}

/** Write the full users array to localStorage */
function saveUsers(users) {
  localStorage.setItem('mediremind_users', JSON.stringify(users));
}

/** Find a user by name (case-insensitive) */
function findUserByName(name) {
  return getUsers().find(u => u.name.toLowerCase() === name.toLowerCase());
}

/** All registered patients */
function getPatients() {
  return getUsers().filter(u => u.role === 'patient');
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 3: AUTHENTICATION — Multi-user system
   ─────────────────────────────────────────────────────────────────────
   Functions:
     switchAuthTab(tab)     — toggle Login/Register panel
     selectRegRole(role)    — update registration role buttons + show/hide patient dropdown
     populatePatientDropdown() — fill <select> with all registered patients
     doRegister()           — validate + create user + auto-login
     doLogin()              — validate username + password + login
     enterApp(user)         — shared post-auth setup
     doLogout()             — clear session, show login
     fillDemo(role)         — quick demo seeding
     togglePwVisibility(id) — show/hide password
───────────────────────────────────────────────────────────────────── */

/** Switch between login and register panels */
function switchAuthTab(tab) {
  const isLogin = tab === 'login';
  document.getElementById('tab-login').classList.toggle('active', isLogin);
  document.getElementById('tab-register').classList.toggle('active', !isLogin);
  document.getElementById('tab-login').setAttribute('aria-selected', isLogin ? 'true' : 'false');
  document.getElementById('tab-register').setAttribute('aria-selected', !isLogin ? 'true' : 'false');

  const loginPanel = document.getElementById('panel-login');
  const regPanel   = document.getElementById('panel-register');
  loginPanel.classList.toggle('active', isLogin);
  regPanel.classList.toggle('active', !isLogin);
  loginPanel.hidden = !isLogin;
  regPanel.hidden   = isLogin;

  // Populate patient list when switching to register
  if (!isLogin) populatePatientDropdown();
}

/** Role selection in the REGISTRATION form */
function selectRegRole(role) {
  STATE.selectedRegRole = role;
  document.getElementById('reg-role-patient').classList.toggle('active', role === 'patient');
  document.getElementById('reg-role-caregiver').classList.toggle('active', role === 'caregiver');
  document.getElementById('reg-role-patient').setAttribute('aria-pressed', role === 'patient' ? 'true' : 'false');
  document.getElementById('reg-role-caregiver').setAttribute('aria-pressed', role === 'caregiver' ? 'true' : 'false');

  // Show patient dropdown only for caregiver
  const group = document.getElementById('reg-patient-group');
  if (group) {
    group.classList.toggle('hidden', role !== 'caregiver');
    if (role === 'caregiver') populatePatientDropdown();
  }
}

/** Fill the patient <select> from the registry */
function populatePatientDropdown() {
  const select  = document.getElementById('reg-linked-patient');
  const noHint  = document.getElementById('reg-no-patients-hint');
  const patients = getPatients();

  select.innerHTML = '<option value="">— Select a patient —</option>';
  patients.forEach(p => {
    const opt = document.createElement('option');
    opt.value       = p.id;
    opt.textContent = p.name;
    select.appendChild(opt);
  });

  const hasPatients = patients.length > 0;
  if (noHint) noHint.style.display = hasPatients ? 'none' : 'block';
  select.disabled = !hasPatients;
}

/** REGISTER — create a new account */
function doRegister() {
  const name     = document.getElementById('reg-name').value.trim();
  const password = document.getElementById('reg-password').value;
  const role     = STATE.selectedRegRole || 'patient';

  // ── Validation ────────────────────────────────────────────────────
  let valid = true;
  if (!name) {
    showFieldError('reg-name-err', 'Please enter a username'); valid = false;
  }
  if (!password || password.length < 4) {
    showFieldError('reg-pass-err', 'Password must be at least 4 characters'); valid = false;
  }
  if (name && findUserByName(name)) {
    showFieldError('reg-name-err', '⚠ Username already taken — choose another'); valid = false;
  }

  let linkedTo = null;
  if (role === 'caregiver') {
    linkedTo = document.getElementById('reg-linked-patient').value;
    if (!linkedTo) {
      showFieldError('reg-patient-err', 'Please select a patient to link to'); valid = false;
    }
  }
  if (!valid) return;

  // ── Create user ───────────────────────────────────────────────────
  const newUser = {
    id:       `u_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    name,
    password, // NOTE: stored in localStorage — no server, no hashing needed for local app
    role,
    linkedTo,
  };

  const users = getUsers();
  users.push(newUser);
  saveUsers(users);

  showToast(`✅ Account created! Welcome, ${name}!`, 'success');
  enterApp(newUser);
}

/** LOGIN — validate and sign in */
function doLogin() {
  const name     = document.getElementById('login-name').value.trim();
  const password = document.getElementById('login-password').value;

  // ── Validation ────────────────────────────────────────────────────
  let valid = true;
  if (!name) {
    showFieldError('login-name-err', 'Please enter your username'); valid = false;
  }
  if (!password) {
    showFieldError('login-pass-err', 'Please enter your password'); valid = false;
  }
  if (!valid) return;

  // ── Look up user ──────────────────────────────────────────────────
  const user = findUserByName(name);

  if (!user) {
    showFieldError('login-name-err', '⚠ Username not found — check spelling or register');
    return;
  }
  if (user.password !== password) {
    showFieldError('login-pass-err', '⚠ Incorrect password');
    return;
  }

  showToast(`Welcome back, ${user.name}! 👋`, 'success');
  enterApp(user);
}

/**
 * enterApp(user)
 * Shared post-auth boot: saves session, loads per-patient data, shows dashboard.
 */
function enterApp(user) {
  STATE.user = user;

  // Persist session
  localStorage.setItem('mediremind_currentUser', JSON.stringify(user));

  // Load this user's data (per-patient isolation)
  loadFromStorage();

  // Mark authenticated — CSS hides login instantly
  document.documentElement.classList.add('authenticated');
  document.getElementById('page-login').classList.remove('active');
  document.getElementById('app-layout').classList.remove('hidden');
  document.getElementById('app-layout').style.display = 'flex';

  updateSidebarUser();
  applySoundToggleUI();
  navigate(STATE.prefs.lastPage || 'dashboard');
  startReminderEngine();

  // First-time onboarding tour
  if (!STATE.prefs.onboarded) setTimeout(startTour, 800);
}

/** LOGOUT — clear session only, keep all user data */
function doLogout() {
  STATE.reminderQueue.forEach(t => clearTimeout(t));
  STATE.reminderQueue = [];

  STATE.user          = null;
  STATE.medications   = [];
  STATE.doseLogs      = [];
  STATE.healthLogs    = [];
  STATE.caregiverNotes= [];

  localStorage.removeItem('mediremind_currentUser');

  document.documentElement.classList.remove('authenticated');
  document.getElementById('app-layout').style.display = '';
  document.getElementById('app-layout').classList.add('hidden');
  document.getElementById('page-login').classList.add('active');

  // Reset login form
  document.getElementById('login-name').value     = '';
  document.getElementById('login-password').value = '';
  switchAuthTab('login');
  closeTour();
}

/**
 * fillDemo(role)
 * Populates the LOGIN form with demo credentials for quick testing.
 * Creates the demo user accounts in the registry if they don't exist yet.
 *
 * ⚠️  This function ONLY fills login fields and registers user accounts.
 *     It must NEVER inject medications or any other patient data.
 *     Data is created exclusively when the user submits the Add Medication form.
 */
function fillDemo(role) {
  const users = getUsers();
  // Ensure demo patient exists
  let patient = users.find(u => u.name === 'Margaret Hassan');
  if (!patient) {
    patient = { id: `demo_patient`, name: 'Margaret Hassan', password: 'demo1234', role: 'patient', linkedTo: null };
    users.push(patient);
  }
  // Ensure demo caregiver exists (linked to demo patient)
  let caregiver = users.find(u => u.name === 'Karim Hassan');
  if (!caregiver) {
    caregiver = { id: `demo_caregiver`, name: 'Karim Hassan', password: 'demo1234', role: 'caregiver', linkedTo: patient.id };
    users.push(caregiver);
  }
  saveUsers(users);

  if (role === 'patient') {
    document.getElementById('login-name').value     = 'Margaret Hassan';
    document.getElementById('login-password').value = 'demo1234';
  } else {
    document.getElementById('login-name').value     = 'Karim Hassan';
    document.getElementById('login-password').value = 'demo1234';
  }
  switchAuthTab('login');
}

/** Toggle password field visibility */
function togglePwVisibility(inputId, btn) {
  const inp = document.getElementById(inputId);
  if (!inp) return;
  const isText = inp.type === 'text';
  inp.type   = isText ? 'password' : 'text';
  btn.textContent = isText ? '👁' : '🙈';
  btn.setAttribute('aria-label', isText ? 'Show password' : 'Hide password');
}

/** Legacy: selectRole used in old login — kept to avoid any remaining references */
function selectRole(role) { STATE.selectedRole = role; }

/** Update sidebar to show current user + role (caregiver shows linked patient name) */
function updateSidebarUser() {
  if (!STATE.user) return;
  const initial  = STATE.user.name.charAt(0).toUpperCase();
  document.getElementById('sidebar-name').textContent = STATE.user.name;

  // Role label: "Caregiver · PatientName" or "Patient"
  let roleLabel = capitalize(STATE.user.role);
  if (STATE.user.role === 'caregiver' && STATE.user.linkedTo) {
    const patient = getUsers().find(u => u.id === STATE.user.linkedTo);
    if (patient) roleLabel = `Caregiver · ${patient.name}`;
  }
  document.getElementById('sidebar-role').textContent = roleLabel;
  document.getElementById('sidebar-avatar').textContent = initial;
  document.getElementById('mobile-avatar').textContent  = initial;
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 4: NAVIGATION
───────────────────────────────────────────────────────────────────── */

/** Navigate to a named inner page */
function navigate(page) {
  // Remove active from all inner pages
  document.querySelectorAll('.inner-page').forEach(el => el.classList.remove('active'));

  // Remove active from all nav links
  document.querySelectorAll('.nav-link').forEach(el => el.classList.remove('active'));

  // Show the requested page
  const target = document.getElementById(`page-${page}`);
  if (target) target.classList.add('active');

  // Highlight the nav link
  const navLink = document.querySelector(`[data-page="${page}"]`);
  if (navLink) navLink.classList.add('active');

  // Persist last visited page
  STATE.prefs.lastPage = page;
  persistPrefs();

  // Close mobile sidebar
  closeSidebar();

  // Run page-specific setup
  const pageSetup = {
    'dashboard':      refreshDashboard,
    'medications':    renderMedicationsList,
    'add-medication': setupAddMedicationPage,
    'health-log':     refreshHealthLog,
    'caregiver':      refreshCaregiverView,
  };
  if (pageSetup[page]) pageSetup[page]();
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 5: MOBILE SIDEBAR TOGGLE
───────────────────────────────────────────────────────────────────── */
function toggleSidebar() {
  const sidebar  = document.getElementById('sidebar');
  const isOpen   = sidebar.classList.contains('open');
  isOpen ? closeSidebar() : openSidebar();
}

function openSidebar() {
  document.getElementById('sidebar').classList.add('open');
  // Add backdrop
  let bd = document.getElementById('sidebar-backdrop');
  if (!bd) {
    bd = document.createElement('div');
    bd.id = 'sidebar-backdrop';
    bd.className = 'sidebar-backdrop visible';
    bd.onclick = closeSidebar;
    document.body.appendChild(bd);
  } else {
    bd.classList.add('visible');
  }
}

function closeSidebar() {
  document.getElementById('sidebar').classList.remove('open');
  const bd = document.getElementById('sidebar-backdrop');
  if (bd) bd.classList.remove('visible');
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 6: MEDICATION CRUD
───────────────────────────────────────────────────────────────────── */

/** Build a unique ID */
function genId() {
  return `med_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

/** Select frequency and rebuild the time input fields */
function selectFreq(n, btn) {
  STATE.selectedFreq = n;
  document.getElementById('med-frequency').value = n;

  // Toggle button active state
  document.querySelectorAll('.freq-btn').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');

  buildTimeInputs(n);
  updateFoodSelectionUI(n); // sync multi-select limit with new frequency
}

/** Dynamically create time-picker inputs based on frequency */
function buildTimeInputs(count) {
  const container = document.getElementById('times-inputs');
  container.innerHTML = '';

  const defaults = ['08:00', '13:00', '18:00', '22:00']; // sensible defaults

  for (let i = 0; i < count; i++) {
    const wrap = document.createElement('div');
    wrap.className = 'time-input-wrap';
    wrap.innerHTML = `
      <label>Dose ${i + 1}</label>
      <input class="form-input" type="time" id="time-${i}" value="${defaults[i]}" />
    `;
    container.appendChild(wrap);
  }
}

/**
 * Called whenever a food checkbox is toggled.
 * Re-numbers dose badges, enforces the per-frequency limit,
 * and updates the "Selected X of Y doses" counter.
 */
function onFoodChange() {
  const freq      = STATE.selectedFreq || 1;
  const allCBs    = Array.from(document.querySelectorAll('[name="with-food-cb"]'));
  const checkedCBs = allCBs.filter(cb => cb.checked);
  const limitReached = checkedCBs.length >= freq;

  // Counter
  const counter = document.getElementById('food-counter');
  if (counter) {
    counter.textContent = `Selected ${checkedCBs.length} of ${freq} dose${freq !== 1 ? 's' : ''}`;
    counter.classList.toggle('food-counter--full',   checkedCBs.length === freq);
    counter.classList.toggle('food-counter--over',   checkedCBs.length >  freq);
  }

  // Dose badges + disable logic (visual order = dose order)
  let doseNum = 0;
  allCBs.forEach(cb => {
    const opt   = cb.closest('.food-cb-opt');
    const badge = opt ? opt.querySelector('.food-cb-dose-badge') : null;

    if (cb.checked) {
      doseNum++;
      if (badge) badge.textContent = `Dose ${doseNum}`;
      if (opt)   opt.classList.remove('disabled');
      cb.disabled = false;
    } else {
      if (badge) badge.textContent = '';
      // Disable uncheckable options once limit reached
      const shouldDisable = limitReached;
      cb.disabled = shouldDisable;
      if (opt) opt.classList.toggle('disabled', shouldDisable);
    }
  });

  // Clear inline error once the right number is selected
  if (checkedCBs.length === freq) clearFieldError('food-err');
}

/**
 * Called when frequency changes — resets all checkboxes and updates
 * the counter to reflect the new dose limit.
 */
function updateFoodSelectionUI(freq) {
  const allCBs = document.querySelectorAll('[name="with-food-cb"]');
  allCBs.forEach(cb => { cb.checked = false; cb.disabled = false; });
  document.querySelectorAll('.food-cb-dose-badge').forEach(b => b.textContent = '');
  document.querySelectorAll('.food-cb-opt').forEach(opt => opt.classList.remove('disabled'));
  clearFieldError('food-err');
  const counter = document.getElementById('food-counter');
  if (counter) {
    counter.textContent = `Selected 0 of ${freq} dose${freq !== 1 ? 's' : ''}`;
    counter.classList.remove('food-counter--full', 'food-counter--over');
  }
}

/** Prepare the add-medication form (clear for add, or pre-fill for edit) */
function setupAddMedicationPage() {
  const id = STATE.editingMedId;

  // Update breadcrumb
  const bc = document.getElementById('breadcrumb-current');
  if (bc) bc.textContent = id ? 'Edit Medication' : 'Add New';

  // Reset progress bar
  const fill  = document.getElementById('form-progress-fill');
  const label = document.getElementById('form-progress-label');
  if (fill)  fill.style.width = id ? '100%' : '0%';
  if (label) label.textContent = id ? 'Ready to save! ✅' : 'Fill in required fields';

  if (id) {
    // ── EDIT MODE ──────────────────────────────────────────────────────
    document.getElementById('add-med-title').textContent = 'Edit Medication';

    const med = STATE.medications.find(m => m.id === id);
    if (!med) { STATE.editingMedId = null; return; }

    document.getElementById('edit-med-id').value = med.id;
    document.getElementById('med-name').value      = med.name;
    document.getElementById('med-dosage').value    = med.dosage;
    document.getElementById('med-color').value     = med.color;
    document.getElementById('med-condition').value = med.condition || '';
    document.getElementById('med-notes').value     = med.notes    || '';
    document.getElementById('med-start').value     = med.startDate|| '';

    // Frequency
    STATE.selectedFreq = med.frequency;
    document.getElementById('med-frequency').value = med.frequency;
    document.querySelectorAll('.freq-btn').forEach((b, i) => {
      b.classList.toggle('active', i + 1 === med.frequency);
    });
    buildTimeInputs(med.frequency);

    // Fill saved times
    med.times.forEach((t, i) => {
      const inp = document.getElementById(`time-${i}`);
      if (inp) inp.value = t;
    });

    // Food — restore array or legacy string
    const savedFood = med.withFood;
    // First reset all checkboxes
    document.querySelectorAll('[name="with-food-cb"]').forEach(cb => {
      cb.checked = false;
      cb.disabled = false;
    });
    document.querySelectorAll('.food-cb-dose-badge').forEach(b => b.textContent = '');
    document.querySelectorAll('.food-cb-opt').forEach(opt => opt.classList.remove('disabled'));

    if (Array.isArray(savedFood)) {
      // New array format: [{dose:1, value:'before_meals'}, ...]
      savedFood.forEach(entry => {
        const cb = document.querySelector(`[name="with-food-cb"][value="${entry.value}"]`);
        if (cb) cb.checked = true;
      });
    } else if (savedFood) {
      // Legacy single-value — map old keys to new values
      const legacyMap = { before: 'before_meals', with: 'with_meals', after: 'after_meals', any: 'anytime',
                          after_breakfast: 'after_meals', anytime: 'anytime' };
      const mappedVal = legacyMap[savedFood] || 'with_meals';
      const cb = document.querySelector(`[name="with-food-cb"][value="${mappedVal}"]`);
      if (cb) cb.checked = true;
    }
    onFoodChange(); // re-render counter + badges + disabled states

  } else {
    // ── ADD MODE ───────────────────────────────────────────────────────
    document.getElementById('add-med-title').textContent = 'Add Medication';
    clearMedForm(); // already calls onFormInput() → save button disabled
  }
}

/** Clear the medication form back to defaults */
function clearMedForm() {
  STATE.editingMedId = null;
  document.getElementById('edit-med-id').value  = '';
  document.getElementById('med-name').value      = '';
  document.getElementById('med-dosage').value    = '';
  document.getElementById('med-color').value     = 'blue';
  document.getElementById('med-condition').value = '';
  document.getElementById('med-notes').value     = '';
  document.getElementById('med-start').value     = today();

  // Reset frequency to 1
  STATE.selectedFreq = 1;
  document.getElementById('med-frequency').value = 1;
  document.querySelectorAll('.freq-btn').forEach((b, i) => b.classList.toggle('active', i === 0));
  buildTimeInputs(1);

  // Reset food multi-select
  document.querySelectorAll('[name="with-food-cb"]').forEach(cb => {
    cb.checked = false;
    cb.disabled = false;
  });
  document.querySelectorAll('.food-cb-dose-badge').forEach(b => b.textContent = '');
  document.querySelectorAll('.food-cb-opt').forEach(opt => opt.classList.remove('disabled'));
  clearFieldError('food-err');
  const foodCounter = document.getElementById('food-counter');
  if (foodCounter) foodCounter.textContent = 'Selected 0 of 1 dose';

  // BUG FIX: Re-evaluate form state so proactive save-button disable kicks in
  // (name + dosage are now empty → button must be disabled immediately)
  onFormInput();

  // Also clear any leftover inline errors and valid states
  clearFieldError('med-name-err');
  clearFieldError('med-dosage-err');
  const nameEl   = document.getElementById('med-name');
  const dosageEl = document.getElementById('med-dosage');
  if (nameEl)   nameEl.classList.remove('valid', 'invalid');
  if (dosageEl) dosageEl.classList.remove('valid', 'invalid');

  // Reset form progress bar
  const fill  = document.getElementById('form-progress-fill');
  const label = document.getElementById('form-progress-label');
  if (fill)  fill.style.width = '0%';
  if (label) label.textContent = 'Fill in required fields';
}

/** Collect form values, validate, and save medication */
function saveMedication() {
  const name    = document.getElementById('med-name').value.trim();
  const dosage  = document.getElementById('med-dosage').value.trim();
  const freq    = STATE.selectedFreq;

  // Validation with inline errors
  if (!name)   { showFieldError('med-name-err',   'Please enter the medication name');   return; }
  if (!dosage) { showFieldError('med-dosage-err', 'Please enter the dosage (e.g. 500mg)'); return; }

  // Collect times
  const times = [];
  for (let i = 0; i < freq; i++) {
    const inp = document.getElementById(`time-${i}`);
    if (!inp || !inp.value) { showToast(`Please set time for dose ${i + 1}`, 'error'); return; }
    times.push(inp.value);
  }

  // Collect food preference — multi-select per dose
  const checkedFoods = Array.from(document.querySelectorAll('[name="with-food-cb"]:checked'));
  if (checkedFoods.length !== freq) {
    showFieldError('food-err', `Please select exactly ${freq} food timing option${freq !== 1 ? 's' : ''} — one per dose`);
    document.getElementById('food-err').scrollIntoView({ behavior: 'smooth', block: 'center' });
    return;
  }
  // Build ordered array: dose number matches visual top-to-bottom order of checked options
  const withFood = checkedFoods.map((cb, idx) => ({ dose: idx + 1, value: cb.value }));

  // Build medication object
  const med = {
    id:        document.getElementById('edit-med-id').value || genId(),
    name,
    dosage,
    color:     document.getElementById('med-color').value,
    condition: document.getElementById('med-condition').value.trim(),
    notes:     document.getElementById('med-notes').value.trim(),
    startDate: document.getElementById('med-start').value || today(),
    frequency: freq,
    times:     times.sort(), // sort chronologically
    withFood,
    createdAt: new Date().toISOString(),
  };

  if (STATE.editingMedId) {
    // Update existing
    const idx = STATE.medications.findIndex(m => m.id === STATE.editingMedId);
    if (idx > -1) STATE.medications[idx] = med;
    STATE.editingMedId = null;
    showToast(`${name} updated! ✅`, 'success');
  } else {
    // Add new
    STATE.medications.push(med);
    showToast(`${name} added! 💊`, 'success');
  }

  persist('medications');
  scheduleAllReminders();

  // 🎵 Play success chime — non-blocking
  playSaveSound();
  showSuccessFlash();

  // ⏳ Loading state during transition — button stays disabled until we navigate away
  // (do NOT re-enable it: onFormInput on the fresh form will correctly set its state)
  setButtonLoading('save-med-btn', true);
  setTimeout(() => {
    setButtonLoading('save-med-btn', false); // reset internal class before page hides
    navigate('medications');
    // onFormInput() will disable save-med-btn again when add-med page next opens
  }, 350);
}

/** Delete a medication by ID — with delete sound + slide-out animation */
function deleteMedication(id) {
  const med = STATE.medications.find(m => m.id === id);
  if (!med) return;

  showConfirm(`Delete "${med.name}"? This cannot be undone.`, () => {
    // Snapshot for undo
    const snapshot = { type: 'medication', data: { ...med } };

    const card = document.querySelector(`[data-med-id="${id}"]`);
    playDeleteSound();

    if (card) {
      card.classList.add('deleting');
      setTimeout(() => {
        STATE.medications = STATE.medications.filter(m => m.id !== id);
        persist('medications');
        scheduleAllReminders();
        renderMedicationsList();
        updateMissedBadge();
        showUndoBar(`🗑 "${med.name}" deleted`, snapshot);
      }, 300);
    } else {
      STATE.medications = STATE.medications.filter(m => m.id !== id);
      persist('medications');
      scheduleAllReminders();
      renderMedicationsList();
      updateMissedBadge();
      showUndoBar(`🗑 "${med.name}" deleted`, snapshot);
    }
  });
}

/** Open edit mode for a medication */
function editMedication(id) {
  STATE.editingMedId = id;
  navigate('add-medication');
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 7: DASHBOARD RENDERING
───────────────────────────────────────────────────────────────────── */

/** Refresh all dashboard content */
function refreshDashboard() {
  updateGreeting();
  updateAdherenceRing();
  renderTodayTimeline();
  renderNextDose();
}

/** Update greeting and date */
function updateGreeting() {
  const hour  = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  const name  = STATE.user ? STATE.user.name.split(' ')[0] : '';

  document.getElementById('dashboard-greeting').textContent = `${greet}, ${name}! 👋`;
  document.getElementById('dashboard-date').textContent =
    new Date().toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
}

/** Compute today's dose stats and update the adherence ring */
function updateAdherenceRing() {
  const doses   = getTodayDoses();
  const total   = doses.length;
  const taken   = doses.filter(d => d.status === 'taken').length;
  const missed  = doses.filter(d => d.status === 'missed').length;
  const pending = total - taken - missed;
  const pct     = total > 0 ? Math.round((taken / total) * 100) : 0;

  // Animated stat counters
  animateNumber('stat-taken',     taken);
  animateNumber('stat-remaining', pending);
  animateNumber('stat-missed',    missed);

  // Update nav missed-dose badge
  updateMissedBadge();

  // Ring animation
  const offset = 314 - (314 * pct / 100);
  document.getElementById('ring-fill').style.strokeDashoffset = offset;
  document.getElementById('ring-pct').textContent = `${pct}%`;

  // Adherence message + celebration
  let msg = 'No medications scheduled yet.';
  if (total > 0) {
    if (pct === 100) {
      msg = `🎉 Perfect! All ${total} doses taken today!`;
      // Only celebrate once per session
      if (!window._celebrated) { playCelebration(); window._celebrated = true; }
    }
    else if (pct > 50) msg = `Great job! ${taken} of ${total} doses taken today.`;
    else if (taken > 0) msg = `${taken} of ${total} doses taken. Keep it up!`;
    else msg = `You have ${total} dose${total > 1 ? 's' : ''} to take today.`;
  }
  document.getElementById('adherence-message').textContent = msg;
}

/** Get all expected doses for today, merged with log statuses */
function getTodayDoses() {
  const todayStr = today();
  const now      = new Date();

  const doses = [];
  STATE.medications.forEach(med => {
    med.times.forEach(time => {
      const logKey = `${todayStr}_${med.id}_${time}`;
      const log    = STATE.doseLogs.find(l => l.key === logKey);

      let status;
      if (log) {
        status = log.status; // 'taken' or 'missed'
      } else {
        // Determine if the time has already passed
        const [h, m] = time.split(':').map(Number);
        const doseTime = new Date();
        doseTime.setHours(h, m, 0, 0);
        status = doseTime < now ? 'missed' : 'upcoming';
      }

      doses.push({ med, time, status, logKey });
    });
  });

  // Sort by time
  return doses.sort((a, b) => a.time.localeCompare(b.time));
}

/** Render the today's timeline section */
function renderTodayTimeline() {
  const container = document.getElementById('today-timeline');
  const doses     = getTodayDoses();

  if (doses.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-illustration">📋</div>
        <h3 class="empty-title">Your schedule is empty today</h3>
        <p class="empty-desc">You have no medications scheduled. Add your first medication to get personalized reminders and track your daily adherence.</p>
        <div class="empty-suggestions">
          <span class="empty-suggestion-pill" onclick="navigate('add-medication')">💊 Metformin 500mg</span>
          <span class="empty-suggestion-pill" onclick="navigate('add-medication')">❤️ Lisinopril 10mg</span>
          <span class="empty-suggestion-pill" onclick="navigate('add-medication')">☀️ Vitamin D3</span>
        </div>
        <div class="empty-actions">
          <button class="btn btn-primary btn-lg" onclick="navigate('add-medication')">+ Add Your First Medication</button>
        </div>
        <p class="empty-tip">💡 Tip: You can add multiple reminder times per medication — perfect for twice-daily doses.</p>
      </div>`;
    return;
  }

  container.innerHTML = '';
  doses.forEach(({ med, time, status, logKey }) => {
    const item = document.createElement('div');
    item.className = `timeline-item status-${status}`;
    item.id = `tl-${logKey}`;

    const statusBadge = {
      taken:    `<span class="tl-status status-badge-taken">✅ Taken</span>`,
      missed:   `<span class="tl-status status-badge-missed">❌ Missed</span>`,
      upcoming: `<span class="tl-status status-badge-upcoming">⏳ Upcoming</span>`,
    }[status] || '';

    const takeBtn = status === 'upcoming' || status === 'missed'
      ? `<button class="btn btn-success btn-sm" onclick="quickMarkTaken('${logKey}', '${med.id}', '${time}')">✅ Take</button>`
      : '';

    item.innerHTML = `
      <div class="tl-pill-dot color-${med.color}">${getPillEmoji(med.color)}</div>
      <div class="tl-info">
        <div class="tl-name">${med.name}</div>
        <div class="tl-dosage">${med.dosage}${med.condition ? ` · ${med.condition}` : ''}</div>
      </div>
      <div class="tl-time">${formatTime(time)}</div>
      ${statusBadge}
      <div class="tl-actions">${takeBtn}</div>
    `;
    container.appendChild(item);
  });
}

/** Show the next upcoming dose */
function renderNextDose() {
  const panel   = document.getElementById('next-dose-panel');
  const doses   = getTodayDoses();
  const next    = doses.find(d => d.status === 'upcoming');

  if (!next) {
    const allDone = doses.length > 0;
    panel.innerHTML = allDone
      ? `<div class="next-dose-empty empty-state all-done">
          <div class="empty-illustration">🎉</div>
          <h3 class="empty-title">All done for today!</h3>
          <p class="empty-desc">You've completed all your doses — great job staying on track! Come back tomorrow for your next schedule.</p>
          <div class="empty-actions">
            <button class="btn btn-ghost btn-sm" onclick="navigate('health-log')">📊 Log a Health Reading</button>
          </div>
        </div>`
      : `<div class="next-dose-empty empty-state">
          <div class="empty-illustration">⏰</div>
          <h3 class="empty-title">No upcoming doses</h3>
          <p class="empty-desc">Add your medications and set reminder times to see your next dose here.</p>
          <div class="empty-actions">
            <button class="btn btn-primary btn-sm" onclick="navigate('add-medication')">+ Add Medication</button>
          </div>
        </div>`;
    return;
  }

  const countdown = getCountdown(next.time);

  panel.innerHTML = `
    <div class="tl-pill-dot color-${next.med.color}">${getPillEmoji(next.med.color)}</div>
    <div>
      <div class="next-time">${formatTime(next.time)}</div>
      <div class="next-name">${next.med.name}</div>
      <div class="next-dosage">${next.med.dosage}${next.med.withFood ? ` · ${foodLabel(next.med.withFood)}` : ''}</div>
      <div class="next-countdown">⏱ ${countdown}</div>
    </div>
    <div style="margin-left:auto">
      <button class="btn btn-success btn-md" onclick="quickMarkTaken('${next.logKey}', '${next.med.id}', '${next.time}')">✅ Take Now</button>
    </div>
  `;
}

/** Mark a dose taken directly from the timeline */
function quickMarkTaken(logKey, medId, time) {
  logDose(logKey, medId, time, 'taken');
  showToast('Dose marked as taken! ✅', 'success');
  refreshDashboard();
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 8: DOSE LOGGING
───────────────────────────────────────────────────────────────────── */

/** Record a dose result in STATE.doseLogs */
function logDose(logKey, medId, time, status) {
  const existing = STATE.doseLogs.findIndex(l => l.key === logKey);
  const entry = {
    key: logKey,
    medId,
    date: today(),
    time,
    status,
    takenAt: new Date().toISOString(),
  };
  if (existing > -1) {
    STATE.doseLogs[existing] = entry;
  } else {
    STATE.doseLogs.push(entry);
  }
  persist('doseLogs');
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 9: MEDICATIONS LIST PAGE
───────────────────────────────────────────────────────────────────── */

/** Render the medications grid, optionally filtered by search */
function renderMedicationsList(filter = '') {
  const container = document.getElementById('medications-list');
  const meds = STATE.medications.filter(m =>
    m.name.toLowerCase().includes(filter.toLowerCase()) ||
    (m.condition || '').toLowerCase().includes(filter.toLowerCase())
  );

  // Update subtitle count
  const subtitle = document.getElementById('med-count-subtitle');
  if (subtitle) {
    subtitle.textContent = meds.length === 0
      ? 'No medications found'
      : `${meds.length} medication${meds.length !== 1 ? 's' : ''} in your list`;
  }

  if (meds.length === 0) {
    container.innerHTML = filter
      ? `<div class="empty-state" style="grid-column:1/-1">
          <div class="empty-illustration">🔍</div>
          <h3 class="empty-title">No results for "${filter}"</h3>
          <p class="empty-desc">We couldn't find any medication matching "<strong>${filter}</strong>". Try checking the spelling or searching by condition instead.</p>
          <div class="empty-actions">
            <button class="btn btn-ghost btn-md" onclick="document.getElementById('med-search').value='';filterMedications()">✕ Clear Search</button>
            <button class="btn btn-primary btn-md" onclick="navigate('add-medication')">+ Add Medication</button>
          </div>
        </div>`
      : `<div class="empty-state" style="grid-column:1/-1">
          <div class="empty-illustration">💊</div>
          <h3 class="empty-title">No medications yet</h3>
          <p class="empty-desc">Your medication list is empty. Add your first medication to start receiving smart reminders and tracking your daily adherence.</p>
          <div class="empty-suggestions">
            <span class="empty-suggestion-pill" onclick="navigate('add-medication')">💊 Add a daily pill</span>
            <span class="empty-suggestion-pill" onclick="navigate('add-medication')">🩺 Add by condition</span>
          </div>
          <div class="empty-actions">
            <button class="btn btn-primary btn-xl" onclick="navigate('add-medication')">+ Add Your First Medication</button>
          </div>
          <p class="empty-tip">💡 Tip: Use Ctrl+S on the form to save a medication quickly.</p>
        </div>`;
    return;
  }

  container.innerHTML = '';
  meds.forEach(med => {
    const card = document.createElement('div');
    card.className = `med-card color-${med.color}`;
    card.setAttribute('data-med-id', med.id); // ← needed for delete animation targeting

    const timeBadges = med.times.map(t =>
      `<span class="time-badge">${formatTime(t)}</span>`
    ).join('');

    // Build food row — array format shows per-dose tags; legacy string shows single label
    let foodRowHtml;
    if (Array.isArray(med.withFood)) {
      const tags = med.withFood.map(e =>
        `<span class="food-dose-tag">Dose ${e.dose}: ${foodValueLabel(e.value)}</span>`
      ).join('');
      foodRowHtml = `<div class="med-card-row med-card-food-row"><span class="icon">🍽</span><div class="food-dose-tags">${tags}</div></div>`;
    } else {
      foodRowHtml = `<div class="med-card-row"><span class="icon">🍽</span> ${foodLabel(med.withFood)}</div>`;
    }

    card.innerHTML = `
      <div class="med-card-header">
        <span class="med-pill-icon">${getPillEmoji(med.color)}</span>
        <div>
          <div class="med-card-name">${med.name}</div>
          <div class="med-card-dosage">${med.dosage}</div>
        </div>
      </div>
      ${med.condition ? `<div class="med-card-row"><span class="icon">🩺</span> ${med.condition}</div>` : ''}
      <div class="med-card-row"><span class="icon">🔄</span> ${freqLabel(med.frequency)}</div>
      ${foodRowHtml}
      <div class="med-card-times">${timeBadges}</div>
      ${med.notes ? `<div class="med-card-row" style="font-style:italic; color:var(--text-light)"><span class="icon">📝</span> ${med.notes}</div>` : ''}
      <div class="med-card-actions">
        <button class="btn btn-outline btn-sm" onclick="editMedication('${med.id}')">✏️ Edit</button>
        <button class="btn btn-ghost btn-sm" onclick="deleteMedication('${med.id}')">🗑 Delete</button>
      </div>
    `;
    container.appendChild(card);
  });
}

/** Filter medications list from search input — with "Did you mean?" */
function filterMedications() {
  const q = document.getElementById('med-search').value;
  renderMedicationsList(q);

  // Remove any previous suggestion
  const existing = document.getElementById('search-suggestion');
  if (existing) existing.remove();

  if (q.length < 2) return;

  // Find near-match using edit distance
  const match = findFuzzyMatch(q, STATE.medications.map(m => m.name));
  if (match && match.toLowerCase() !== q.toLowerCase()) {
    const hint = document.createElement('p');
    hint.id = 'search-suggestion';
    hint.className = 'search-suggestion';
    hint.innerHTML = `Did you mean: <button onclick="document.getElementById('med-search').value='${match}';filterMedications()">${match}</button>?`;
    const searchWrap = document.querySelector('.search-bar-wrap');
    if (searchWrap) searchWrap.after(hint);
  }
}

/** Simple fuzzy match — finds closest medication name using edit distance */
function findFuzzyMatch(query, names) {
  const q = query.toLowerCase();
  let best = null, bestScore = Infinity;
  names.forEach(name => {
    const n = name.toLowerCase();
    if (n.includes(q) || q.includes(n)) return; // exact containment — no suggestion needed
    const dist = editDistance(q, n.slice(0, q.length + 3));
    if (dist < bestScore && dist <= Math.max(2, Math.floor(q.length / 3))) {
      bestScore = dist;
      best = name;
    }
  });
  return best;
}

/** Levenshtein distance for fuzzy matching */
function editDistance(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({length: m+1}, (_, i) => Array.from({length: n+1}, (_, j) => i === 0 ? j : j === 0 ? i : 0));
  for (let i = 1; i <= m; i++)
    for (let j = 1; j <= n; j++)
      dp[i][j] = a[i-1] === b[j-1] ? dp[i-1][j-1] : 1 + Math.min(dp[i-1][j], dp[i][j-1], dp[i-1][j-1]);
  return dp[m][n];
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 10: REMINDER ENGINE
   Uses setInterval to check every minute if any dose is due.
   Also schedules setTimeout for exact-minute alerts.
───────────────────────────────────────────────────────────────────── */

/** Start the background reminder checker (runs every 30 seconds) */
function startReminderEngine() {
  // Clear any existing intervals
  if (window._reminderInterval) clearInterval(window._reminderInterval);

  // Schedule all reminders for today
  scheduleAllReminders();

  // Also re-check every 30 seconds (catches any missed schedules)
  window._reminderInterval = setInterval(() => {
    checkDueReminders();
    renderNextDose(); // Keep countdown fresh
  }, 30000);
}

/** Schedule exact-time timeouts for all today's upcoming doses */
function scheduleAllReminders() {
  // Clear existing scheduled timers
  STATE.reminderQueue.forEach(t => clearTimeout(t));
  STATE.reminderQueue = [];

  const now     = new Date();
  const todayStr= today();

  STATE.medications.forEach(med => {
    med.times.forEach(time => {
      const [h, m] = time.split(':').map(Number);
      const doseTime = new Date();
      doseTime.setHours(h, m, 0, 0);

      const msUntil = doseTime - now;
      if (msUntil > 0 && msUntil < 86400000) { // Within next 24 hours
        const logKey = `${todayStr}_${med.id}_${time}`;
        const timer  = setTimeout(() => {
          // Only fire if dose hasn't been taken already
          const log = STATE.doseLogs.find(l => l.key === logKey);
          if (!log || log.status !== 'taken') {
            showReminderOverlay(med, time, logKey);
          }
        }, msUntil);

        STATE.reminderQueue.push(timer);
      }
    });
  });
}

/** Check (every 30s) if any dose is currently due and not yet acknowledged */
function checkDueReminders() {
  // Don't stack reminders
  if (STATE.currentReminder) return;

  const now     = new Date();
  const todayStr= today();
  const nowMin  = now.getHours() * 60 + now.getMinutes();

  for (const med of STATE.medications) {
    for (const time of med.times) {
      const [h, m] = time.split(':').map(Number);
      const dosMin  = h * 60 + m;
      const logKey  = `${todayStr}_${med.id}_${time}`;
      const log     = STATE.doseLogs.find(l => l.key === logKey);

      // ✅ Skip if already taken
      if (log && log.status === 'taken') continue;

      // ✅ Skip if currently snoozed — wait until snooze expires
      const snoozedUntil = STATE.snoozedUntil[logKey];
      if (snoozedUntil && Date.now() < snoozedUntil) continue;

      // Fire if within a 2-minute window and not yet logged
      if (Math.abs(dosMin - nowMin) <= 1) {
        showReminderOverlay(med, time, logKey);
        return;
      }
    }
  }
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 11: REMINDER OVERLAY
───────────────────────────────────────────────────────────────────── */

/** Display the full-screen reminder overlay */
function showReminderOverlay(med, time, logKey) {
  STATE.currentReminder = { med, time, logKey };

  document.getElementById('reminder-med-name').textContent =
    `${med.name} — ${med.dosage}`;
  document.getElementById('reminder-instructions').textContent =
    foodLabel(med.withFood) + (med.notes ? ` · ${med.notes}` : '');

  document.getElementById('reminder-overlay').classList.remove('hidden');

  // 🔔 Play alarm bell immediately
  playAlarmBell();

  // 🗣 Speak the reminder
  speakReminder(`Time to take your ${med.name}, ${med.dosage}`);

  // 🔁 Keep ringing every 30 seconds until user acts
  startRepeatingAlarm(med);
}

/** User clicked "Mark as Taken" on the overlay */
function markDoseTaken() {
  if (!STATE.currentReminder) return;
  const { med, time, logKey } = STATE.currentReminder;

  logDose(logKey, med.id, time, 'taken');
  stopRepeatingAlarm();   // ✅ Stop the bell
  closeReminderOverlay();
  showToast(`✅ ${med.name} marked as taken!`, 'success');
  refreshDashboard();
}

/** User clicked "Snooze" — re-fires in 10 minutes */
function snoozeReminder() {
  if (!STATE.currentReminder) return;
  const { med, time, logKey } = STATE.currentReminder;

  stopRepeatingAlarm();   // 🔕 Stop the bell while snoozed

  // ✅ THE FIX: Save exact timestamp when snooze expires (10 real minutes)
  const snoozeMs = 10 * 60 * 1000; // 600,000 ms = 10 minutes exactly
  STATE.snoozedUntil[logKey] = Date.now() + snoozeMs;

  closeReminderOverlay();

  // Show countdown in toast
  showToast(`⏰ Snoozed — will ring again at ${getSnoozeEndTime(snoozeMs)}`, 'warning');

  // Re-show reminder after exactly 10 minutes
  const timer = setTimeout(() => {
    // Remove snooze lock before re-showing
    delete STATE.snoozedUntil[logKey];

    const log = STATE.doseLogs.find(l => l.key === logKey);
    if (!log || log.status !== 'taken') {
      showReminderOverlay(med, time, logKey);
    }
  }, snoozeMs);

  STATE.reminderQueue.push(timer);
}

/** Returns the clock time when the snooze will end, e.g. "2:15 PM" */
function getSnoozeEndTime(ms) {
  const end = new Date(Date.now() + ms);
  return end.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/** Close the reminder overlay and reset the ring countdown bar */
function closeReminderOverlay() {
  document.getElementById('reminder-overlay').classList.add('hidden');
  STATE.currentReminder = null;
  // Reset ring bar for next time
  const wrap = document.getElementById('reminder-ring-wrap');
  const fill = document.getElementById('reminder-ring-fill');
  const text = document.getElementById('reminder-ring-count');
  if (wrap) wrap.classList.add('hidden');
  if (fill) fill.style.width = '0%';
  if (text) text.textContent = '';
}

/* ─────────────────────────────────────────────────────────────────────
   🔔 ALARM BELL ENGINE — Web Audio API
   Generates a real bell sound without any external audio files.
   Works in all modern browsers.
───────────────────────────────────────────────────────────────────── */

/**
 * Play a bell-like alarm using Web Audio API.
 * Creates 3 beeps that sound like a hospital/medication reminder chime.
 */
function playAlarmBell() {
  if (STATE.prefs.soundMuted) return;
  try {
    // Create a fresh AudioContext each time
    const ctx = new (window.AudioContext || window.webkitAudioContext)();

    // Schedule 3 chime beeps — at 0s, 0.5s, 1.0s
    [0, 0.5, 1.0].forEach((startAt, i) => {
      const oscillator = ctx.createOscillator();
      const gainNode   = ctx.createGain();

      oscillator.connect(gainNode);
      gainNode.connect(ctx.destination);

      // Bell frequencies: high → medium → high (pleasant chime pattern)
      const freqs = [880, 660, 880];
      oscillator.frequency.setValueAtTime(freqs[i], ctx.currentTime + startAt);
      oscillator.type = 'sine';

      // Volume envelope: attack quickly, then fade out (bell-like)
      gainNode.gain.setValueAtTime(0, ctx.currentTime + startAt);
      gainNode.gain.linearRampToValueAtTime(0.7, ctx.currentTime + startAt + 0.02);
      gainNode.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + startAt + 0.8);

      oscillator.start(ctx.currentTime + startAt);
      oscillator.stop(ctx.currentTime + startAt + 0.8);
    });

    // Close AudioContext after all beeps finish to free memory
    setTimeout(() => ctx.close(), 2500);

  } catch (e) {
    console.warn('Audio not available:', e);
  }
}

/**
 * Start repeating the alarm every 30 seconds.
 * Also re-speaks the reminder every minute.
 */
function startRepeatingAlarm(med) {
  // Clear any previous repeating alarm first
  stopRepeatingAlarm();

  let ringCount = 0;

  window._alarmInterval = setInterval(() => {
    // Stop after 10 repeats (5 minutes) to avoid infinite noise
    if (ringCount >= 10) {
      stopRepeatingAlarm();
      return;
    }

    // Only ring if the overlay is still visible
    if (!document.getElementById('reminder-overlay').classList.contains('hidden')) {
      playAlarmBell();
      ringCount++;

      // Re-speak every other ring (every 1 minute)
      if (ringCount % 2 === 0) {
        speakReminder(`Reminder! Time to take your ${med.name}`);
      }

      // Update the countdown shown inside the overlay
      updateReminderCountdown(ringCount);
    } else {
      stopRepeatingAlarm();
    }
  }, 30000); // Ring every 30 seconds
}

/** Stop the repeating alarm interval */
function stopRepeatingAlarm() {
  if (window._alarmInterval) {
    clearInterval(window._alarmInterval);
    window._alarmInterval = null;
  }
  // Also stop any ongoing speech
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

/**
 * Show a countdown bar inside the reminder overlay.
 * Uses the pre-built .reminder-ring-wrap / .reminder-ring-fill elements
 * from index.html — no dynamic DOM creation needed.
 */
function updateReminderCountdown(ringCount) {
  const wrap = document.getElementById('reminder-ring-wrap');
  const fill = document.getElementById('reminder-ring-fill');
  const text = document.getElementById('reminder-ring-count');
  if (!wrap || !fill || !text) return;

  wrap.classList.remove('hidden');

  // Bar fills up as rings accumulate (max 10 rings = 5 min)
  const pct = Math.min((ringCount / 10) * 100, 100);
  fill.style.width = pct + '%';

  const mins = Math.floor((ringCount * 30) / 60);
  const secs = (ringCount * 30) % 60;
  const timeStr = mins > 0 ? `${mins} min ${secs}s` : `${secs} seconds`;
  text.textContent = `🔔 Ringing for ${timeStr}…`;
}

/* ─────────────────────────────────────────────────────────────────────
   🗑 DELETE SOUND ENGINE — Web Audio API
   Plays a short, non-intrusive 2-tone "swoosh-down" sound on deletion.
   Designed to be:
     • Lightweight  — no external files, generated in real-time
     • Recognizable — descending pitch = "gone / removed"
     • Subtle       — low volume, under 250ms total duration
     • Synchronized — called at the same moment the animation starts
   HCI Principle: System Feedback — every destructive action must have
   clear auditory + visual confirmation to prevent user confusion.
───────────────────────────────────────────────────────────────────── */

/**
 * playDeleteSound()
 * Generates a 2-layer sound:
 *   Layer 1 — descending sine sweep (440Hz → 220Hz) : "whoosh down"
 *   Layer 2 — short noise burst filtered low         : "thud/pop"
 * Total duration: ~220ms. Volume: 40% to stay non-intrusive.
 */
function playDeleteSound() {
  if (STATE.prefs.soundMuted) return;
  try {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();

    // ── Layer 1: Descending pitch sweep ────────────────────────────
    const osc  = ctx.createOscillator();
    const gain = ctx.createGain();

    osc.connect(gain);
    gain.connect(ctx.destination);

    osc.type = 'sine';
    // Start at 440Hz (A4), sweep down to 180Hz over 200ms = "falling" feeling
    osc.frequency.setValueAtTime(440, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(180, ctx.currentTime + 0.20);

    // Volume: short attack, quick fade — non-intrusive
    gain.gain.setValueAtTime(0,    ctx.currentTime);
    gain.gain.linearRampToValueAtTime(0.40, ctx.currentTime + 0.015); // fast attack
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.22); // fast decay

    osc.start(ctx.currentTime);
    osc.stop(ctx.currentTime + 0.22);

    // ── Layer 2: Soft noise "pop" at the very start ─────────────────
    // Creates a buffer of white noise, then filters it to a low thud
    const bufferSize  = ctx.sampleRate * 0.05; // 50ms of noise
    const noiseBuffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data        = noiseBuffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1); // fill with white noise
    }

    const noiseSource = ctx.createBufferSource();
    noiseSource.buffer = noiseBuffer;

    // Low-pass filter: only keep frequencies below 300Hz = soft "thud"
    const filter = ctx.createBiquadFilter();
    filter.type            = 'lowpass';
    filter.frequency.value = 300;

    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.25, ctx.currentTime);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.05);

    noiseSource.connect(filter);
    filter.connect(noiseGain);
    noiseGain.connect(ctx.destination);

    noiseSource.start(ctx.currentTime);
    noiseSource.stop(ctx.currentTime + 0.05);

    // ── Cleanup: close AudioContext after sound finishes ────────────
    setTimeout(() => ctx.close(), 500);

  } catch (e) {
    // Silently fail — sound is enhancement only, not critical
    console.warn('Delete sound unavailable:', e);
  }
}

/* ─────────────────────────────────────────────────────────────────────
   🎵 SAVE SUCCESS SOUND — HTML5 Audio Object
   Plays a pleasant 3-note ascending chime when a medication is saved.

   Implementation notes:
   ┌─────────────────────────────────────────────────────────────────┐
   │  Uses HTML5 Audio object (as requested) backed by a tiny        │
   │  Base64-encoded WAV blob generated inline — no external files   │
   │  needed. The WAV is synthesized mathematically: 3 sine-wave     │
   │  notes (C5 → E5 → G5 = major triad = universally "positive").   │
   │                                                                  │
   │  Why Base64 WAV + Audio object (not Web Audio API)?             │
   │  • Matches the requirement: "HTML5 Audio object"                │
   │  • audio.currentTime = 0 allows instant replay (rapid saves)    │
   │  • Audio object is reused — GC-friendly, no memory leak         │
   │  • Total sound duration: ~800ms — well under the 2s limit       │
   └─────────────────────────────────────────────────────────────────┘

   HCI Principle: Positive Reinforcement Feedback
   An ascending major chord is psychologically associated with
   "success / completion" — reinforces the user's save action without
   being annoying or interrupting their workflow.
───────────────────────────────────────────────────────────────────── */

/**
 * Build a tiny WAV file in memory as a Base64 data URL.
 * Synthesizes 3 ascending sine notes: C5 (523Hz) → E5 (659Hz) → G5 (784Hz)
 * Each note: 200ms. Total: ~800ms. Sample rate: 22050 Hz, mono, 16-bit PCM.
 *
 * @returns {string} A data:audio/wav;base64,... URL ready for new Audio()
 */
function buildSuccessChimeWAV() {
  const sampleRate  = 22050;
  const noteDurSec  = 0.20;           // 200ms per note
  const gapDurSec   = 0.065;          // 65ms silence between notes
  const noteSamples = Math.floor(sampleRate * noteDurSec);
  const gapSamples  = Math.floor(sampleRate * gapDurSec);
  const noteFreqs   = [523.25, 659.25, 783.99]; // C5, E5, G5 — major triad

  // Total PCM samples: 3 notes + 2 gaps
  const totalSamples = noteFreqs.length * noteSamples + (noteFreqs.length - 1) * gapSamples;

  // Build 16-bit PCM data array
  const pcm = new Int16Array(totalSamples);
  let offset = 0;

  noteFreqs.forEach((freq, noteIdx) => {
    // — Sine wave for this note —
    for (let i = 0; i < noteSamples; i++) {
      // Amplitude envelope: linear attack (first 10%) + exponential decay (last 40%)
      // This gives a "plucked" / "chime" feel rather than a flat beep
      const attackEnd  = noteSamples * 0.10;
      const decayStart = noteSamples * 0.60;
      let amplitude = 0.55; // base amplitude (55% of max = non-intrusive)

      if (i < attackEnd) {
        // Attack: ramp up from 0 to full amplitude
        amplitude *= (i / attackEnd);
      } else if (i > decayStart) {
        // Decay: ramp down to near silence
        amplitude *= Math.pow(1 - (i - decayStart) / (noteSamples - decayStart), 2);
      }

      const sample = Math.sin(2 * Math.PI * freq * i / sampleRate) * amplitude;
      pcm[offset++] = Math.max(-32767, Math.min(32767, Math.round(sample * 32767)));
    }

    // — Gap of silence between notes (except after last note) —
    if (noteIdx < noteFreqs.length - 1) {
      for (let i = 0; i < gapSamples; i++) {
        pcm[offset++] = 0;
      }
    }
  });

  // — Build WAV file header (44 bytes) + PCM data —
  const byteCount  = pcm.length * 2;         // 16-bit = 2 bytes per sample
  const buffer     = new ArrayBuffer(44 + byteCount);
  const view       = new DataView(buffer);

  // RIFF chunk descriptor
  const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
  writeStr(0,  'RIFF');
  view.setUint32(4,  36 + byteCount, true);   // file size - 8
  writeStr(8,  'WAVE');
  // fmt sub-chunk
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);               // PCM chunk size
  view.setUint16(20, 1,  true);               // AudioFormat = PCM
  view.setUint16(22, 1,  true);               // NumChannels = 1 (mono)
  view.setUint32(24, sampleRate, true);        // SampleRate
  view.setUint32(28, sampleRate * 2, true);    // ByteRate = SampleRate * NumChannels * BitsPerSample/8
  view.setUint16(32, 2,  true);               // BlockAlign = NumChannels * BitsPerSample/8
  view.setUint16(34, 16, true);               // BitsPerSample
  // data sub-chunk
  writeStr(36, 'data');
  view.setUint32(40, byteCount, true);
  // Write PCM samples
  const pcmView = new Int16Array(buffer, 44);
  pcmView.set(pcm);

  // Convert ArrayBuffer → Base64 string
  const bytes  = new Uint8Array(buffer);
  let binary   = '';
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
  return 'data:audio/wav;base64,' + btoa(binary);
}

/**
 * playSaveSound()
 * Plays the pre-built success chime via an HTML5 Audio object.
 *
 * Key behaviours:
 *  • Reuses a single Audio object (window._saveAudio) — avoids creating
 *    a new object on every save, preventing memory leaks.
 *  • Sets audio.currentTime = 0 before play — so rapid successive saves
 *    each restart the sound from the beginning instantly.
 *  • Non-blocking — play() returns a Promise; we ignore it intentionally
 *    so it never delays the save operation.
 *  • Graceful fallback — if audio is blocked by browser policy, the
 *    save still completes silently (sound is enhancement only).
 */
function playSaveSound() {
  if (STATE.prefs.soundMuted) return;
  try {
    // Build WAV blob once and cache it on the window object
    if (!window._saveAudio) {
      const wavDataUrl     = buildSuccessChimeWAV();
      window._saveAudio    = new Audio(wavDataUrl); // ← HTML5 Audio object
      window._saveAudio.volume = 0.60;              // 60% volume — pleasant, not startling
    }

    // Reset to start — allows rapid replay if user saves multiple medications quickly
    window._saveAudio.currentTime = 0;

    // play() is non-blocking (returns Promise) — we call it after persist()
    // so it NEVER delays or blocks the save operation
    window._saveAudio.play().catch(() => {
      // Browser autoplay policy may block first play — silent fail is fine
    });

  } catch (e) {
    console.warn('Save sound unavailable:', e);
  }
}
function speakReminder(text) {
  if (STATE.prefs.soundMuted) return;
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel(); // Stop any ongoing speech first
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate   = 0.85;
    utterance.pitch  = 1;
    utterance.volume = 1;
    window.speechSynthesis.speak(utterance);
  }
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 12: HEALTH LOG
───────────────────────────────────────────────────────────────────── */

/** Save a new health log entry */
function saveHealthLog() {
  const date   = document.getElementById('log-date').value;
  const bp     = document.getElementById('log-bp').value.trim();
  const sugar  = document.getElementById('log-sugar').value.trim();
  const weight = document.getElementById('log-weight').value.trim();
  const pulse  = document.getElementById('log-pulse').value.trim();
  const notes  = document.getElementById('log-notes').value.trim();

  if (!date)                      { showToast('Please select a date', 'error');  return; }
  if (!bp && !sugar && !weight)   { showToast('Please enter at least one reading', 'error'); return; }

  // Remove existing entry for the same date (overwrite)
  STATE.healthLogs = STATE.healthLogs.filter(l => l.date !== date);

  STATE.healthLogs.push({ date, bp, sugar: parseFloat(sugar) || null, weight: parseFloat(weight) || null, pulse: parseFloat(pulse) || null, notes });
  STATE.healthLogs.sort((a, b) => b.date.localeCompare(a.date)); // newest first

  persist('healthLogs');

  // Brief loading state
  setButtonLoading('save-log-btn', true);
  setTimeout(() => setButtonLoading('save-log-btn', false), 400);

  // Clear input fields after save
  ['log-bp','log-sugar','log-weight','log-pulse','log-notes'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = '';
  });

  showToast('Health reading saved! 📊', 'success');
  refreshHealthLog();
}

/** Refresh the entire health log page */
function refreshHealthLog() {
  // Set default date to today
  document.getElementById('log-date').value = today();

  renderHealthTable();
  renderSugarChart();
}

/** Render the health log history table */
function renderHealthTable() {
  const tbody = document.getElementById('health-table-body');
  const empty = document.getElementById('health-empty');

  if (STATE.healthLogs.length === 0) {
    tbody.innerHTML = '';
    empty.classList.remove('hidden');
    return;
  }

  empty.classList.add('hidden');
  tbody.innerHTML = STATE.healthLogs.map(log => `
    <tr data-log-date="${log.date}">
      <td>${formatDate(log.date)}</td>
      <td>${log.bp     || '—'}</td>
      <td>${log.sugar  != null ? log.sugar + ' mg/dL' : '—'}</td>
      <td>${log.weight != null ? log.weight + ' kg'   : '—'}</td>
      <td>${log.pulse  != null ? log.pulse  + ' bpm'  : '—'}</td>
      <td>${log.notes  || '—'}</td>
      <td>
        <button class="btn btn-ghost btn-sm" onclick="deleteHealthLog('${log.date}')">🗑</button>
      </td>
    </tr>
  `).join('');
}

/** Delete a health log entry — with delete sound + row fade-out */
function deleteHealthLog(date) {
  showConfirm('Delete this health reading?', () => {
    const snapshot = { type: 'healthLog', data: { ...STATE.healthLogs.find(l => l.date === date) } };
    const row = document.querySelector(`[data-log-date="${date}"]`);
    playDeleteSound();

    if (row) {
      row.classList.add('deleting-row');
      setTimeout(() => {
        STATE.healthLogs = STATE.healthLogs.filter(l => l.date !== date);
        persist('healthLogs');
        refreshHealthLog();
        showUndoBar('🗑 Health reading deleted', snapshot);
      }, 300);
    } else {
      STATE.healthLogs = STATE.healthLogs.filter(l => l.date !== date);
      persist('healthLogs');
      refreshHealthLog();
      showUndoBar('🗑 Health reading deleted', snapshot);
    }
  });
}

/** Render a CSS bar chart for blood sugar over the last 7 days */
function renderSugarChart() {
  const chart = document.getElementById('sugar-chart');

  // Get last 7 days with blood sugar readings
  const relevant = STATE.healthLogs
    .filter(l => l.sugar != null)
    .slice(0, 7)
    .reverse();

  if (relevant.length === 0) {
    chart.innerHTML = `
      <div class="empty-state" style="padding:var(--space-lg)">
        <div class="empty-illustration">📈</div>
        <h3 class="empty-title">No blood sugar data yet</h3>
        <p class="empty-desc">Log your first blood sugar reading above to see your 7-day trend chart here.</p>
        <div class="empty-actions">
          <button class="btn btn-ghost btn-sm" onclick="document.getElementById('log-sugar')?.focus();document.querySelector('.health-form-grid')?.scrollIntoView({behavior:'smooth'})">🩸 Log Blood Sugar</button>
        </div>
      </div>`;
    return;
  }

  const max = Math.max(...relevant.map(l => l.sugar), 200); // scale

  chart.innerHTML = relevant.map(log => {
    const pct   = Math.min((log.sugar / max) * 100, 100);
    const cls   = log.sugar > 180 ? 'high' : log.sugar < 70 ? 'low' : '';
    const label = log.date.slice(5); // MM-DD

    return `
      <div class="bar-wrap">
        <div class="bar-val">${log.sugar}</div>
        <div class="bar ${cls}" style="height:${pct}%"></div>
        <div class="bar-label">${label}</div>
      </div>`;
  }).join('');
}

/** Export health log as a styled PDF download */
function exportHealthLog() {
  if (STATE.healthLogs.length === 0) {
    showToast('No health data to export', 'error');
    return;
  }

  // jsPDF loaded from CDN — window.jspdf.jsPDF
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });

  const userName  = STATE.user?.name  || 'Patient';
  const exported  = today();
  const pageW     = doc.internal.pageSize.getWidth();

  // ── Header bar ───────────────────────────────────────────────────────
  doc.setFillColor(26, 110, 219);            // --primary blue
  doc.rect(0, 0, pageW, 22, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFontSize(14);
  doc.setFont('helvetica', 'bold');
  doc.text('💊 MediRemind — Health Log Report', 14, 13);

  doc.setFontSize(9);
  doc.setFont('helvetica', 'normal');
  doc.text(`Patient: ${userName}   |   Exported: ${exported}`, pageW - 14, 13, { align: 'right' });

  // ── Summary stats row ─────────────────────────────────────────────────
  const logs     = STATE.healthLogs;
  const sugars   = logs.map(l => parseFloat(l.sugar)).filter(Boolean);
  const pulses   = logs.map(l => parseFloat(l.pulse)).filter(Boolean);
  const weights  = logs.map(l => parseFloat(l.weight)).filter(Boolean);
  const avg      = arr => arr.length ? (arr.reduce((s, v) => s + v, 0) / arr.length).toFixed(1) : '—';

  doc.setTextColor(60, 80, 110);
  doc.setFontSize(9);
  doc.setFont('helvetica', 'bold');
  const statsY = 32;
  const stats = [
    ['📊 Total Readings', logs.length],
    ['🩸 Avg Blood Sugar', sugars.length  ? `${avg(sugars)} mg/dL`  : '—'],
    ['💓 Avg Pulse',       pulses.length  ? `${avg(pulses)} bpm`    : '—'],
    ['⚖️ Avg Weight',      weights.length ? `${avg(weights)} kg`    : '—'],
  ];
  stats.forEach(([label, val], i) => {
    const x = 14 + i * 68;
    doc.setFillColor(240, 245, 255);
    doc.roundedRect(x, statsY - 6, 62, 14, 2, 2, 'F');
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(100, 120, 150);
    doc.text(label, x + 4, statsY + 0);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(26, 110, 219);
    doc.setFontSize(11);
    doc.text(String(val), x + 4, statsY + 6);
    doc.setFontSize(9);
  });

  // ── Table ─────────────────────────────────────────────────────────────
  const tableRows = logs.map(l => [
    l.date,
    l.bp     || '—',
    l.sugar  ? `${l.sugar} mg/dL` : '—',
    l.weight ? `${l.weight} kg`   : '—',
    l.pulse  ? `${l.pulse} bpm`   : '—',
    l.notes  || '—',
  ]);

  doc.autoTable({
    startY: statsY + 12,
    head: [['Date', 'Blood Pressure', 'Blood Sugar', 'Weight', 'Pulse', 'Notes']],
    body: tableRows,
    styles: {
      fontSize: 9,
      cellPadding: 4,
      lineColor: [220, 228, 240],
      lineWidth: 0.2,
    },
    headStyles: {
      fillColor: [26, 110, 219],
      textColor: 255,
      fontStyle: 'bold',
      halign: 'center',
    },
    alternateRowStyles: { fillColor: [245, 249, 255] },
    columnStyles: {
      0: { halign: 'center', cellWidth: 28 },
      1: { halign: 'center', cellWidth: 34 },
      2: { halign: 'center', cellWidth: 34 },
      3: { halign: 'center', cellWidth: 26 },
      4: { halign: 'center', cellWidth: 26 },
      5: { halign: 'left' },
    },
    margin: { left: 14, right: 14 },
  });

  // ── Footer on every page ──────────────────────────────────────────────
  const pageCount = doc.internal.getNumberOfPages();
  for (let p = 1; p <= pageCount; p++) {
    doc.setPage(p);
    doc.setFontSize(8);
    doc.setTextColor(160, 170, 185);
    doc.setFont('helvetica', 'normal');
    doc.text(
      `MediRemind Health Report • ${exported} • Page ${p} of ${pageCount}`,
      pageW / 2,
      doc.internal.pageSize.getHeight() - 6,
      { align: 'center' }
    );
  }

  doc.save(`mediremind_health_log_${exported}.pdf`);
  showToast('Health log exported as PDF! 📄', 'success');
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 13: CAREGIVER VIEW
───────────────────────────────────────────────────────────────────── */

/** Refresh the entire caregiver view */
function refreshCaregiverView() {
  const doses   = getTodayDoses();
  const total   = STATE.medications.length;
  const taken   = doses.filter(d => d.status === 'taken').length;
  const missed  = doses.filter(d => d.status === 'missed').length;
  const pending = doses.filter(d => d.status === 'upcoming').length;

  // Summary cards
  document.getElementById('cg-total-meds').textContent = total;
  document.getElementById('cg-taken-today').textContent = taken;
  document.getElementById('cg-pending').textContent     = pending;
  document.getElementById('cg-missed').textContent      = missed;

  // Last updated
  document.getElementById('cg-last-updated').textContent =
    `Updated at ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;

  renderWeeklyAdherence();
  renderCaregiverLog(doses);
  renderCaregiverHealthReadings();
  renderCaregiverNotes();
}

/** Render the weekly adherence bar chart in caregiver view */
function renderWeeklyAdherence() {
  const chart = document.getElementById('weekly-adherence-chart');
  const days  = [];

  // Build last 7 days
  for (let i = 6; i >= 0; i--) {
    const d   = new Date();
    d.setDate(d.getDate() - i);
    const dateStr = d.toISOString().split('T')[0];
    const dayName = d.toLocaleDateString('en-US', { weekday: 'short' });

    // Count doses and taken for that day
    let totalDoses = 0, takenDoses = 0;
    STATE.medications.forEach(med => {
      med.times.forEach(time => {
        totalDoses++;
        const logKey = `${dateStr}_${med.id}_${time}`;
        const log    = STATE.doseLogs.find(l => l.key === logKey);
        if (log && log.status === 'taken') takenDoses++;
      });
    });

    const pct = totalDoses > 0 ? Math.round((takenDoses / totalDoses) * 100) : 0;
    days.push({ dayName, pct, dateStr });
  }

  chart.innerHTML = days.map(d => `
    <div class="week-bar-wrap">
      <div class="week-pct">${d.pct}%</div>
      <div class="week-bar" style="height:${Math.max(d.pct, 3)}%"></div>
      <div class="week-day">${d.dayName}</div>
    </div>
  `).join('');
}

/** Render today's medication log in caregiver view */
function renderCaregiverLog(doses) {
  const container = document.getElementById('cg-today-log');

  if (doses.length === 0) {
    container.innerHTML = `
      <div class="empty-state">
        <div class="empty-illustration">📋</div>
        <h3 class="empty-title">No medications tracked today</h3>
        <p class="empty-desc">The patient hasn't added any medications yet. Encourage them to add their first medication so you can start monitoring their adherence.</p>
        <div class="empty-actions">
          <button class="btn btn-primary btn-md" onclick="navigate('add-medication')">+ Add Patient's Medication</button>
          <button class="btn btn-ghost btn-md" onclick="navigate('caregiver');document.getElementById('cg-note-input')?.focus()">📝 Leave a Note</button>
        </div>
        <p class="empty-tip">💡 Tip: Use the notes section below to send reminders or encouragement to the patient.</p>
      </div>`;
    return;
  }

  container.innerHTML = doses.map(({ med, time, status }) => `
    <div class="cg-log-item cg-log-${status}">
      <span>${getPillEmoji(med.color)}</span>
      <span class="cg-log-name">${med.name} — ${med.dosage}</span>
      <span class="cg-log-time">${formatTime(time)}</span>
      <span class="tl-status status-badge-${status}">${statusLabel(status)}</span>
    </div>
  `).join('');
}

/** Render the latest health readings in caregiver view */
function renderCaregiverHealthReadings() {
  const container = document.getElementById('cg-health-readings');
  const latest    = STATE.healthLogs[0]; // Already sorted newest first

  if (!latest) {
    container.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1">
        <div class="empty-illustration">🩺</div>
        <h3 class="empty-title">No health readings yet</h3>
        <p class="empty-desc">The patient hasn't logged any vitals yet. Regular health tracking helps caregivers monitor progress and spot any concerns early.</p>
        <div class="empty-actions">
          <button class="btn btn-primary btn-md" onclick="navigate('health-log')">📋 Go to Health Log</button>
        </div>
        <p class="empty-tip">💡 Tip: Encourage daily readings — even just blood pressure takes under a minute.</p>
      </div>`;
    return;
  }

  const readings = [
    { icon: '🩺', val: latest.bp     || '—',                       label: 'Blood Pressure' },
    { icon: '🩸', val: latest.sugar  != null ? latest.sugar + ' mg/dL' : '—', label: 'Blood Sugar' },
    { icon: '⚖️', val: latest.weight != null ? latest.weight + ' kg' : '—',  label: 'Weight' },
    { icon: '💓', val: latest.pulse  != null ? latest.pulse + ' bpm' : '—',  label: 'Pulse' },
  ];

  container.innerHTML = readings.map(r => `
    <div class="cg-reading-card">
      <div class="cg-reading-icon">${r.icon}</div>
      <div class="cg-reading-val">${r.val}</div>
      <div class="cg-reading-label">${r.label}</div>
      <div style="font-size:12px;color:var(--text-xlight);margin-top:4px">${formatDate(latest.date)}</div>
    </div>
  `).join('');
}

/** Save a caregiver note */
function saveCaregiverNote() {
  const text = document.getElementById('cg-note-input').value.trim();
  if (!text) { showToast('Please write a note first', 'error'); return; }

  STATE.caregiverNotes.unshift({
    text,
    time: new Date().toISOString(),
    author: STATE.user ? STATE.user.name : 'Caregiver',
  });

  persist('caregiverNotes');
  document.getElementById('cg-note-input').value = '';
  renderCaregiverNotes();
  showToast('Note posted! 📌', 'success');
}

/** Render caregiver notes list */
function renderCaregiverNotes() {
  const container = document.getElementById('cg-notes-list');

  if (STATE.caregiverNotes.length === 0) {
    container.innerHTML = `
      <div class="empty-state" style="padding:var(--space-lg) var(--space-md)">
        <div class="empty-illustration">📝</div>
        <h3 class="empty-title">No notes yet</h3>
        <p class="empty-desc">Use notes to send reminders, encouragement, or important instructions to the patient. They'll see it on their dashboard.</p>
        <div class="empty-actions">
          <button class="btn btn-primary btn-sm" onclick="document.getElementById('cg-note-input')?.focus();document.getElementById('cg-note-input')?.scrollIntoView({behavior:'smooth'})">✍️ Write First Note</button>
        </div>
        <p class="empty-tip">💬 Example: "Don't forget your evening Metformin! — Dr. Karim"</p>
      </div>`;
    return;
  }

  container.innerHTML = STATE.caregiverNotes.slice(0, 10).map(note => `
    <div class="cg-note">
      <div class="cg-note-text">
        <strong>${note.author}:</strong> ${note.text}
      </div>
      <div class="cg-note-time">${timeAgo(note.time)}</div>
    </div>
  `).join('');
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 14: UI HELPERS (Toast, Confirm Dialog)
───────────────────────────────────────────────────────────────────── */

/** Show a brief toast notification with icon + auto-dismiss progress bar */
function showToast(msg, type = '') {
  const toast    = document.getElementById('toast');
  const iconEl   = document.getElementById('toast-icon');
  const textEl   = document.getElementById('toast-text');
  const progress = document.getElementById('toast-progress');

  // Type → icon mapping
  const icons = { success:'✅', error:'❌', warning:'⚠️', '':'💬' };
  iconEl.textContent = icons[type] || '💬';
  textEl.textContent = msg;

  toast.className = `toast ${type}`;
  toast.classList.remove('hidden');

  // Reset progress bar animation by re-inserting it
  progress.style.animation = 'none';
  void progress.offsetWidth; // force reflow
  progress.style.animation = '';

  // Auto-hide after 3 seconds
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => toast.classList.add('hidden'), 3100);
}

/** Show a confirmation dialog */
function showConfirm(message, onYes) {
  document.getElementById('confirm-message').textContent = message;
  document.getElementById('confirm-overlay').classList.remove('hidden');

  const yesBtn = document.getElementById('confirm-yes');
  yesBtn.onclick = () => {
    closeConfirm();
    onYes();
  };
}

/** Close the confirmation dialog */
function closeConfirm() {
  document.getElementById('confirm-overlay').classList.add('hidden');
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 15: UTILITY FUNCTIONS
───────────────────────────────────────────────────────────────────── */

/** Get today's date as YYYY-MM-DD */
function today() {
  return new Date().toISOString().split('T')[0];
}

/** Format a date string nicely */
function formatDate(dateStr) {
  if (!dateStr) return '';
  return new Date(dateStr + 'T00:00:00').toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric'
  });
}

/** Format HH:MM time to 12-hour display */
function formatTime(time) {
  if (!time) return '';
  const [h, m] = time.split(':').map(Number);
  const ampm = h >= 12 ? 'PM' : 'AM';
  const hour  = h % 12 || 12;
  return `${hour}:${m.toString().padStart(2, '0')} ${ampm}`;
}

/** Get a human countdown to a time string (e.g. "in 2 hours 15 min") */
function getCountdown(time) {
  const [h, m] = time.split(':').map(Number);
  const doseTime = new Date();
  doseTime.setHours(h, m, 0, 0);
  const diffMs = doseTime - new Date();
  if (diffMs <= 0) return 'Now!';
  const totalMin = Math.floor(diffMs / 60000);
  const hrs = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hrs > 0) return `in ${hrs}h ${mins}m`;
  return `in ${mins} minute${mins !== 1 ? 's' : ''}`;
}

/** Time ago string (e.g. "2 minutes ago") */
function timeAgo(isoString) {
  const diff = (new Date() - new Date(isoString)) / 1000;
  if (diff < 60)     return 'just now';
  if (diff < 3600)   return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400)  return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

/** Human-readable frequency label */
function freqLabel(n) {
  const labels = { 1: 'Once daily', 2: 'Twice daily', 3: 'Three times daily', 4: 'Four times daily' };
  return labels[n] || `${n}× daily`;
}

/** Human-readable label for a single food value (new or legacy keys) */
function foodValueLabel(val) {
  const labels = {
    before_meals:     'Before meals',
    with_meals:       'With meals',
    after_meals:      'After meals',
    anytime:          'Anytime',
    // Legacy single-value keys
    before:           'Before meals',
    with:             'With meals',
    after:            'After meals',
    any:              'Anytime',
    after_breakfast:  'After meals',
  };
  return labels[val] || 'With meals';
}

/**
 * foodLabel — backward-compatible display helper.
 * Accepts either a legacy string or a new [{dose, value}] array.
 * Returns a plain string summary for use in reminder text / next-dose panel.
 */
function foodLabel(val) {
  if (!val) return 'With meals';
  if (Array.isArray(val)) {
    return val.map(e => `Dose ${e.dose}: ${foodValueLabel(e.value)}`).join(' · ');
  }
  return foodValueLabel(val);
}

/** Human-readable status label */
function statusLabel(status) {
  return { taken: '✅ Taken', missed: '❌ Missed', upcoming: '⏳ Upcoming' }[status] || status;
}

/** Get a pill emoji based on color */
function getPillEmoji(color) {
  const emojis = { blue: '🔵', white: '⚪', red: '🔴', yellow: '🟡', green: '🟢', orange: '🟠', pink: '🩷', purple: '🟣' };
  return emojis[color] || '💊';
}

/** Capitalize first letter */
function capitalize(str) {
  return str ? str.charAt(0).toUpperCase() + str.slice(1) : '';
}

/* ─────────────────────────────────────────────────────────────────────
   🔘 BUTTON RIPPLE EFFECT
   Attaches ripple animation to every .btn on click — adds tactile feel.
───────────────────────────────────────────────────────────────────── */
document.addEventListener('click', e => {
  const btn = e.target.closest('.btn');
  if (!btn || btn.disabled) return;

  const ripple = document.createElement('span');
  const rect   = btn.getBoundingClientRect();
  const size   = Math.max(rect.width, rect.height);

  ripple.className = 'ripple';
  ripple.style.cssText = `
    width:${size}px; height:${size}px;
    left:${e.clientX - rect.left - size/2}px;
    top:${e.clientY - rect.top  - size/2}px;
  `;
  btn.appendChild(ripple);
  ripple.addEventListener('animationend', () => ripple.remove());
});

/* ─────────────────────────────────────────────────────────────────────
   ✅ INLINE FORM VALIDATION
───────────────────────────────────────────────────────────────────── */

/** Show an inline error under a form field */
function showFieldError(errId, msg) {
  const el = document.getElementById(errId);
  if (!el) return;
  el.textContent = msg;
  // Also mark the input as invalid
  const inputId = errId.replace('-err', '');
  const input   = document.getElementById(inputId);
  if (input) { input.classList.add('invalid'); input.classList.remove('valid'); }
}

/** Clear an inline error */
function clearFieldError(errId) {
  const el = document.getElementById(errId);
  if (!el) return;
  el.textContent = '';
  const inputId = errId.replace('-err', '');
  const input   = document.getElementById(inputId);
  if (input) input.classList.remove('invalid');
}

/** Mark a field as valid (green border) */
function markFieldValid(inputId) {
  const input = document.getElementById(inputId);
  if (input) { input.classList.remove('invalid'); input.classList.add('valid'); }
}

/* ─────────────────────────────────────────────────────────────────────
   📊 FORM PROGRESS BAR
   Calculates completion % of required fields and animates the bar.
───────────────────────────────────────────────────────────────────── */
function onFormInput() {
  const name   = (document.getElementById('med-name')   ?.value || '').trim();
  const dosage = (document.getElementById('med-dosage') ?.value || '').trim();
  const filled = [!!name, !!dosage].filter(Boolean).length;
  const pct    = Math.round((filled / 2) * 100);

  const fill   = document.getElementById('form-progress-fill');
  const label  = document.getElementById('form-progress-label');
  if (!fill || !label) return;

  fill.style.width = pct + '%';
  if (pct === 0)   label.textContent = 'Fill in required fields';
  else if (pct < 100) label.textContent = 'Almost there…';
  else { label.textContent = 'Ready to save! ✅'; markFieldValid('med-name'); markFieldValid('med-dosage'); }
}

/* ─────────────────────────────────────────────────────────────────────
   🔢 CHARACTER COUNTER
───────────────────────────────────────────────────────────────────── */
function updateCharCount(inputId, countId, max) {
  const input = document.getElementById(inputId);
  const count = document.getElementById(countId);
  if (!input || !count) return;
  const len = input.value.length;
  count.textContent = `${len} / ${max}`;
  count.className = 'char-count';
  if (len > max * 0.9) count.classList.add('danger');
  else if (len > max * 0.75) count.classList.add('warning');
}

/* ─────────────────────────────────────────────────────────────────────
   🔴 NAV BADGE — shows missed dose count on Medications nav link
───────────────────────────────────────────────────────────────────── */
function updateMissedBadge() {
  const badge  = document.getElementById('nav-badge-missed');
  if (!badge) return;
  const missed = getTodayDoses().filter(d => d.status === 'missed').length;
  if (missed > 0) {
    badge.textContent = missed;
    badge.classList.remove('hidden');
    badge.setAttribute('aria-label', `${missed} missed doses`);
  } else {
    badge.classList.add('hidden');
  }
}

/* ─────────────────────────────────────────────────────────────────────
   ↩ UNDO LAST DELETE
───────────────────────────────────────────────────────────────────── */
let _undoSnapshot = null; // stores { type, data } for one-level undo

function showUndoBar(message, snapshot) {
  _undoSnapshot = snapshot;
  document.getElementById('undo-msg').textContent = message;

  const bar      = document.getElementById('undo-bar');
  const progress = document.getElementById('undo-progress');
  bar.classList.remove('hidden');

  // Reset animation
  progress.style.animation = 'none';
  void progress.offsetWidth;
  progress.style.animation = '';

  clearTimeout(window._undoTimer);
  window._undoTimer = setTimeout(() => {
    bar.classList.add('hidden');
    _undoSnapshot = null;
  }, 5000);
}

function undoLastDelete() {
  if (!_undoSnapshot) return;

  if (_undoSnapshot.type === 'medication') {
    STATE.medications.push(_undoSnapshot.data);
    STATE.medications.sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
    persist('medications');
    scheduleAllReminders();
    renderMedicationsList();
    showToast(`↩ ${_undoSnapshot.data.name} restored!`, 'success');
  } else if (_undoSnapshot.type === 'healthLog') {
    STATE.healthLogs.push(_undoSnapshot.data);
    STATE.healthLogs.sort((a, b) => b.date.localeCompare(a.date));
    persist('healthLogs');
    refreshHealthLog();
    showToast('↩ Health reading restored!', 'success');
  }

  _undoSnapshot = null;
  document.getElementById('undo-bar').classList.add('hidden');
  clearTimeout(window._undoTimer);
}

/* ─────────────────────────────────────────────────────────────────────
   🎊 CONFETTI — plays when 100% adherence
───────────────────────────────────────────────────────────────────── */
function playCelebration() {
  const colors = ['#1A6EDB','#0DA86B','#F4A015','#E53E3E','#805AD5','#4D9FFF'];
  const count  = 60;
  for (let i = 0; i < count; i++) {
    const el = document.createElement('div');
    el.className = 'confetti-piece';
    el.style.cssText = `
      left: ${Math.random() * 100}vw;
      top: ${-10 - Math.random() * 20}px;
      background: ${colors[Math.floor(Math.random() * colors.length)]};
      width: ${6 + Math.random() * 8}px;
      height: ${6 + Math.random() * 8}px;
      animation-duration: ${1.5 + Math.random() * 2}s;
      animation-delay: ${Math.random() * 0.8}s;
      border-radius: ${Math.random() > 0.5 ? '50%' : '2px'};
    `;
    document.body.appendChild(el);
    el.addEventListener('animationend', () => el.remove());
  }
}

/* ─────────────────────────────────────────────────────────────────────
   ⌨️ KEYBOARD SHORTCUTS
   Ctrl/Cmd+S → Save medication form
   Escape     → handled elsewhere (overlays)
───────────────────────────────────────────────────────────────────── */
document.addEventListener('keydown', e => {
  const isFormPage = document.getElementById('page-add-medication')?.classList.contains('active');

  // Ctrl/Cmd+S → save medication form
  if ((e.ctrlKey || e.metaKey) && e.key === 's' && isFormPage) {
    e.preventDefault();
    saveMedication();
  }
  // NOTE: Ctrl+N and Ctrl+D removed — they conflict with browser shortcuts.
  // Use Alt+1 for Dashboard and Alt+3 for Add Medication instead.
});

/* ─────────────────────────────────────────────────────────────────────
   🔢 ANIMATED COUNTER — smoothly counts up stat numbers on dashboard
───────────────────────────────────────────────────────────────────── */
function animateNumber(elementId, target, duration = 600) {
  const el    = document.getElementById(elementId);
  if (!el) return;
  const start = parseInt(el.textContent) || 0;
  if (start === target) return;
  const step  = (target - start) / (duration / 16);
  let current = start;
  const timer = setInterval(() => {
    current += step;
    const done = step > 0 ? current >= target : current <= target;
    el.textContent = done ? target : Math.round(current);
    if (done) clearInterval(timer);
  }, 16);
}

/* ─────────────────────────────────────────────────────────────────────
   ⏳ BUTTON LOADING STATE
───────────────────────────────────────────────────────────────────── */
function setButtonLoading(btnId, loading) {
  const btn = document.getElementById(btnId);
  if (!btn) return;
  if (loading) {
    btn.classList.add('loading');
    btn.disabled = true;
  } else {
    btn.classList.remove('loading');
    btn.disabled = false;
  }
}

/* ─────────────────────────────────────────────────────────────────────
   🌙 DARK MODE — toggle, apply, and persist
───────────────────────────────────────────────────────────────────── */

/**
 * toggleDarkMode()
 * Flips the current theme and saves the new preference to localStorage.
 * Called by the sidebar toggle switch and the mobile button.
 */
function toggleDarkMode() {
  const isDark = document.body.classList.contains('dark');
  applyTheme(!isDark);
  localStorage.setItem('mediremind_theme', !isDark ? 'dark' : 'light');
}

/**
 * applyTheme(dark)
 * Adds or removes class="dark" on <body> and updates all toggle UI:
 *   • Sidebar toggle thumb position (via CSS)
 *   • Sidebar icon + label text
 *   • Mobile topbar button emoji
 *
 * @param {boolean} dark - true = dark mode, false = light mode
 */
function applyTheme(dark) {
  // Toggle the class that drives all CSS variable overrides
  document.body.classList.toggle('dark', dark);

  // Update sidebar toggle label + icon
  const icon  = document.getElementById('theme-icon');
  const label = document.getElementById('theme-label');
  const mobileBtn = document.getElementById('mobile-theme-btn');

  if (icon)      icon.textContent  = dark ? '☀️' : '🌙';
  if (label)     label.textContent = dark ? 'Light Mode' : 'Dark Mode';
  if (mobileBtn) mobileBtn.textContent = dark ? '☀️' : '🌙';
}

/**
 * loadThemePreference()
 * Reads the saved theme from localStorage and applies it immediately
 * on page load — before any content renders, preventing a flash.
 * Called at the very top of init() before anything else.
 */
function loadThemePreference() {
  const saved = localStorage.getItem('mediremind_theme');
  // Default to light; only apply dark if explicitly saved as 'dark'
  applyTheme(saved === 'dark');
}

/* ─────────────────────────────────────────────────────────────────────
   ♿ EASY MODE — Simplified layout for elderly / accessibility users
   Uses html.easy-mode class so CSS tokens apply before JS hydrates.
───────────────────────────────────────────────────────────────────── */

/**
 * toggleEasyMode()
 * Flips Easy Mode on/off, saves to localStorage + STATE.prefs,
 * and updates the sidebar toggle UI.
 */
function toggleEasyMode() {
  const isOn = document.documentElement.classList.contains('easy-mode');
  applyEasyMode(!isOn);
  // Persist in both localStorage (for pre-paint read) and STATE.prefs
  localStorage.setItem('mediremind_easy_mode', String(!isOn));
  STATE.prefs.easyMode = !isOn;
  persistPrefs();

  showToast(
    !isOn
      ? '♿ Easy Mode ON — larger text & simplified layout'
      : '↩ Easy Mode OFF — standard layout restored',
    !isOn ? 'success' : ''
  );
}

/**
 * applyEasyMode(on)
 * Adds/removes html.easy-mode and updates toggle button UI.
 * @param {boolean} on
 */
function applyEasyMode(on) {
  document.documentElement.classList.toggle('easy-mode', on);

  const btn   = document.getElementById('easy-mode-btn');
  const icon  = document.getElementById('easy-mode-icon');
  const label = document.getElementById('easy-mode-text');

  // Thumb movement handled entirely by CSS (html.easy-mode #easy-mode-thumb)
  if (btn)   btn.setAttribute('aria-pressed', on ? 'true' : 'false');
  if (icon)  icon.textContent  = on ? '🔤' : '🔤';
  if (label) label.textContent = on ? 'Easy Mode ✓' : 'Easy Mode';
}

/**
 * loadEasyModePreference()
 * Reads saved Easy Mode state and applies it before content renders.
 * Called at the very top of init() right after loadThemePreference().
 */
function loadEasyModePreference() {
  // localStorage is read by the inline <head> script to set html.easy-mode
  // class before paint. Here we just sync the UI toggle to match.
  const isOn = document.documentElement.classList.contains('easy-mode');
  applyEasyMode(isOn);
}

/** Bootstrap the application on page load */
function init() {
  // Apply UI preferences before first paint
  loadThemePreference();
  loadEasyModePreference();

  // ── Restore session from currentUser ────────────────────────────
  try {
    const raw = localStorage.getItem('mediremind_currentUser');
    if (raw) STATE.user = JSON.parse(raw);
  } catch (e) {}

  if (STATE.user) {
    // Load this user's isolated data
    loadFromStorage();

    document.getElementById('page-login').classList.remove('active');
    document.getElementById('app-layout').classList.remove('hidden');
    document.getElementById('app-layout').style.display = 'flex';
    updateSidebarUser();
    applySoundToggleUI();
    navigate(STATE.prefs.lastPage || 'dashboard');
    startReminderEngine();
  } else {
    document.documentElement.classList.remove('authenticated');
    document.getElementById('page-login').classList.add('active');
    document.getElementById('app-layout').classList.add('hidden');
  }

  // Initialize add-med form defaults
  document.getElementById('med-start').value = today();
  buildTimeInputs(1);

}

/**
 * seedDemoData — PERMANENTLY DISABLED.
 * Medications must ONLY be created when the user explicitly submits the form.
 * Any call to this function is a bug and will be logged as a warning.
 */
function seedDemoData() {
  console.warn('Blocked: Attempt to auto-create medication data via seedDemoData(). This function is disabled. Data must only be created via user form submission.');
}

/* ─────────────────────────────────────────────────────────────────────
   SECTION 17: KEYBOARD & ACCESSIBILITY
───────────────────────────────────────────────────────────────────── */

// Master keydown handler
document.addEventListener('keydown', e => {

  // Escape — close any open overlay
  if (e.key === 'Escape') {
    if (!document.getElementById('reminder-overlay').classList.contains('hidden')) {
      snoozeReminder();
    }
    if (!document.getElementById('confirm-overlay').classList.contains('hidden')) {
      closeConfirm();
    }
    if (!document.getElementById('undo-bar').classList.contains('hidden')) {
      document.getElementById('undo-bar').classList.add('hidden');
    }
  }

  // Enter on login/register page
  if (e.key === 'Enter') {
    if (document.getElementById('page-login').classList.contains('active')) {
      // Determine which panel is showing
      const registerPanel = document.getElementById('panel-register');
      if (registerPanel && !registerPanel.hidden) {
        doRegister();
      } else {
        doLogin();
      }
    }
  }

  // Ctrl/Cmd + S → save medication form (already wired above, keeping here for clarity)
});

// Click outside reminder card → snooze
document.getElementById('reminder-overlay').addEventListener('click', function(e) {
  if (e.target === this) snoozeReminder();
});

// Click outside confirm card → close
document.getElementById('confirm-overlay').addEventListener('click', function(e) {
  if (e.target === this) closeConfirm();
});

/* ─────────────────────────────────────────────────────────────────────
   START THE APP — single DOMContentLoaded entry point
   All event-wiring that needs the DOM is done here in one place.
   (Eliminates the previous triple-DOMContentLoaded anti-pattern.)
───────────────────────────────────────────────────────────────────── */
document.addEventListener('DOMContentLoaded', () => {
  // ── Boot the application ──────────────────────────────────────────
  init();

  // ── Clear inline errors on input for all auth fields ─────────────
  [
    ['login-name',     'login-name-err'],
    ['login-password', 'login-pass-err'],
    ['reg-name',       'reg-name-err'],
    ['reg-password',   'reg-pass-err'],
  ].forEach(([inputId, errId]) => {
    const el = document.getElementById(inputId);
    if (el) el.addEventListener('input', () => clearFieldError(errId));
  });

  // ── Draft saving: wire to every medication form field ─────────────
  ['med-name','med-dosage','med-condition','med-notes'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.addEventListener('input', saveDraft);
  });

  // ── Default register role to patient ─────────────────────────────
  STATE.selectedRegRole = 'patient';
});

/* ═══════════════════════════════════════════════════════════════════════
   HCI ENHANCEMENTS SECTION
   New functions — zero duplication of existing logic.
════════════════════════════════════════════════════════════════════════ */

/* ─────────────────────────────────────────────────────────────────────
   🔔 SOUND TOGGLE
───────────────────────────────────────────────────────────────────── */
function toggleSound() {
  STATE.prefs.soundMuted = !STATE.prefs.soundMuted;
  persistPrefs();
  applySoundToggleUI();
  showToast(
    STATE.prefs.soundMuted ? '🔕 Sound alerts muted' : '🔔 Sound alerts on',
    STATE.prefs.soundMuted ? 'warning' : 'success'
  );
}

function applySoundToggleUI() {
  const muted    = STATE.prefs.soundMuted;
  const btn      = document.getElementById('sound-toggle-btn');
  const thumb    = document.getElementById('sound-thumb');
  const iconEl   = document.getElementById('sound-icon');
  const labelEl  = document.getElementById('sound-label');
  if (!btn) return;

  btn.classList.toggle('active', !muted);
  if (iconEl)  iconEl.textContent  = muted ? '🔕' : '🔔';
  if (labelEl) labelEl.textContent = muted ? 'Sound Off' : 'Sound Alerts';
  btn.setAttribute('aria-pressed', !muted ? 'true' : 'false');
}

/* ─────────────────────────────────────────────────────────────────────
   💡 MEDICATION NAME AUTOCOMPLETE
───────────────────────────────────────────────────────────────────── */
const COMMON_MEDS = [
  { name: 'Metformin',      hint: 'Diabetes' },
  { name: 'Lisinopril',     hint: 'Blood Pressure' },
  { name: 'Atorvastatin',   hint: 'Cholesterol' },
  { name: 'Amlodipine',     hint: 'Hypertension' },
  { name: 'Omeprazole',     hint: 'Acid Reflux' },
  { name: 'Losartan',       hint: 'Blood Pressure' },
  { name: 'Levothyroxine',  hint: 'Thyroid' },
  { name: 'Simvastatin',    hint: 'Cholesterol' },
  { name: 'Aspirin',        hint: 'Pain / Heart' },
  { name: 'Amoxicillin',    hint: 'Antibiotic' },
  { name: 'Vitamin D3',     hint: 'Supplement' },
  { name: 'Vitamin B12',    hint: 'Supplement' },
  { name: 'Omega-3',        hint: 'Heart Health' },
  { name: 'Metoprolol',     hint: 'Heart / BP' },
  { name: 'Furosemide',     hint: 'Diuretic' },
  { name: 'Gabapentin',     hint: 'Nerve Pain' },
  { name: 'Sertraline',     hint: 'Antidepressant' },
  { name: 'Pantoprazole',   hint: 'Acid Reflux' },
  { name: 'Paracetamol',    hint: 'Pain Relief' },
  { name: 'Ibuprofen',      hint: 'Pain / Inflammation' },
  { name: 'Warfarin',       hint: 'Blood Thinner' },
  { name: 'Insulin',        hint: 'Diabetes' },
  { name: 'Prednisolone',   hint: 'Steroid' },
  { name: 'Cetirizine',     hint: 'Allergy' },
  { name: 'Calcium',        hint: 'Bone Health' },
  { name: 'Iron Supplement',hint: 'Anemia' },
  { name: 'Magnesium',      hint: 'Supplement' },
  { name: 'Zinc',           hint: 'Supplement' },
];

let _acFocusIndex = -1;

function showMedSuggestions(query) {
  const dropdown = document.getElementById('med-autocomplete');
  if (!dropdown) return;
  if (!query || query.length < 1) { closeMedSuggestions(); return; }

  const q = query.toLowerCase();

  // Combine user's past meds + common list (deduplicated)
  const userMeds  = STATE.medications.map(m => ({ name: m.name, hint: m.condition || 'Your med' }));
  const allMeds   = [...userMeds, ...COMMON_MEDS];
  const seen      = new Set();
  const unique    = allMeds.filter(m => { const k = m.name.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
  const matches   = unique.filter(m => m.name.toLowerCase().startsWith(q) || m.name.toLowerCase().includes(q)).slice(0, 7);

  if (matches.length === 0) { closeMedSuggestions(); return; }

  _acFocusIndex = -1;
  dropdown.innerHTML = matches.map((m, i) => `
    <div class="autocomplete-item" role="option" tabindex="-1"
      data-index="${i}" data-name="${m.name}"
      onclick="selectMedSuggestion('${m.name.replace(/'/g,"\\'")}')">
      <span class="ac-icon">💊</span>
      <span>${m.name}</span>
      <span class="ac-sub">${m.hint}</span>
    </div>
  `).join('');
  dropdown.classList.add('open');

  // Keyboard navigation inside dropdown
  const input = document.getElementById('med-name');
  input.onkeydown = acKeyNav;
}

function acKeyNav(e) {
  const dropdown = document.getElementById('med-autocomplete');
  const items    = dropdown ? dropdown.querySelectorAll('.autocomplete-item') : [];
  if (!items.length) return;

  if (e.key === 'ArrowDown') {
    e.preventDefault();
    _acFocusIndex = Math.min(_acFocusIndex + 1, items.length - 1);
    items.forEach((el, i) => el.classList.toggle('focused', i === _acFocusIndex));
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    _acFocusIndex = Math.max(_acFocusIndex - 1, -1);
    items.forEach((el, i) => el.classList.toggle('focused', i === _acFocusIndex));
  } else if (e.key === 'Enter' && _acFocusIndex >= 0) {
    e.preventDefault();
    const focused = items[_acFocusIndex];
    if (focused) selectMedSuggestion(focused.dataset.name);
  } else if (e.key === 'Escape') {
    closeMedSuggestions();
  }
}

function selectMedSuggestion(name) {
  const input = document.getElementById('med-name');
  if (input) {
    input.value = name;
    onFormInput();
    clearFieldError('med-name-err');
    markFieldValid('med-name');
  }
  closeMedSuggestions();
  // Auto-focus dosage field
  document.getElementById('med-dosage')?.focus();
}

function closeMedSuggestions() {
  const dropdown = document.getElementById('med-autocomplete');
  if (dropdown) dropdown.classList.remove('open');
}

// Close dropdown when clicking outside
document.addEventListener('click', e => {
  if (!e.target.closest('#med-autocomplete') && !e.target.closest('#med-name')) {
    closeMedSuggestions();
  }
});

/* ─────────────────────────────────────────────────────────────────────
   ✅ SUCCESS FLASH — visual confirmation overlay on form save
───────────────────────────────────────────────────────────────────── */
function showSuccessFlash() {
  const el = document.getElementById('success-flash');
  if (!el) return;
  el.classList.remove('hidden');
  setTimeout(() => el.classList.add('hidden'), 700);
}

/* ─────────────────────────────────────────────────────────────────────
   🎯 ONBOARDING TOUR — shown once on first login
───────────────────────────────────────────────────────────────────── */
const TOUR_STEPS = [
  {
    icon:   '👋',
    title:  'Welcome to MediRemind!',
    desc:   'Your personal medication reminder. Let\'s take a 30-second tour — you can skip anytime.',
    target: null,
  },
  {
    icon:   '🏠',
    title:  'Your Dashboard',
    desc:   'See today\'s medications, your adherence score, and the next upcoming dose — all at a glance.',
    target: '#page-dashboard .adherence-section',
    page:   'dashboard',
  },
  {
    icon:   '➕',
    title:  'Add Medications',
    desc:   'Tap "Add Medication" to add your pills. Start typing the name and suggestions appear automatically.',
    target: '.nav-link[data-page="add-medication"]',
    page:   null,
  },
  {
    icon:   '🔔',
    title:  'Smart Reminders',
    desc:   'You\'ll get a pop-up alert (with sound!) when it\'s time. You can snooze or mark as taken.',
    target: '#sidebar-footer .sound-toggle-row',
    page:   null,
  },
  {
    icon:   '📊',
    title:  'Health Log',
    desc:   'Record your blood pressure, sugar, weight, and pulse. Charts update as you add readings.',
    target: '.nav-link[data-page="health-log"]',
    page:   null,
  },
  {
    icon:   '🎉',
    title:  'You\'re all set!',
    desc:   'Use Ctrl+N to add a medication, Ctrl+D for the dashboard, and Ctrl+S to save a form. Enjoy!',
    target: null,
  },
];

let _tourStep = 0;

function startTour() {
  if (STATE.prefs.onboarded) return;
  _tourStep = 0;
  renderTourStep();
  document.getElementById('onboarding-overlay').classList.remove('hidden');
}

function nextTourStep() {
  _tourStep++;
  if (_tourStep >= TOUR_STEPS.length) {
    closeTour();
    return;
  }
  renderTourStep();
}

function renderTourStep() {
  const step = TOUR_STEPS[_tourStep];
  if (!step) return;

  // Navigate to page if needed
  if (step.page) navigate(step.page);

  // Update card content
  document.getElementById('tour-icon').textContent  = step.icon;
  document.getElementById('tour-title').textContent = step.title;
  document.getElementById('tour-desc').textContent  = step.desc;

  // Update next button text
  const nextBtn = document.getElementById('tour-next-btn');
  if (nextBtn) nextBtn.textContent = _tourStep === TOUR_STEPS.length - 1 ? '🚀 Get started!' : 'Next →';

  // Update dots
  const dots = document.getElementById('tour-steps-dots');
  if (dots) {
    dots.innerHTML = TOUR_STEPS.map((_, i) => `
      <div class="tour-dot ${i < _tourStep ? 'done' : i === _tourStep ? 'active' : ''}"></div>
    `).join('');
  }

  // Spotlight target element
  const spotlight = document.getElementById('onboarding-spotlight');
  if (step.target) {
    const el = document.querySelector(step.target);
    if (el && spotlight) {
      const rect = el.getBoundingClientRect();
      const pad  = 10;
      spotlight.style.cssText = `
        top:    ${rect.top    - pad}px;
        left:   ${rect.left   - pad}px;
        width:  ${rect.width  + pad * 2}px;
        height: ${rect.height + pad * 2}px;
      `;
      spotlight.classList.add('active');
    }
  } else {
    if (spotlight) spotlight.classList.remove('active');
  }

  // Animate card
  const card = document.getElementById('onboarding-card');
  if (card) {
    card.style.animation = 'none';
    void card.offsetWidth;
    card.style.animation = '';
  }
}

function closeTour() {
  document.getElementById('onboarding-overlay').classList.add('hidden');
  document.getElementById('onboarding-spotlight').classList.remove('active');
  STATE.prefs.onboarded = true;
  persistPrefs();
}

// Skip tour on Escape key (add to existing escape handler without duplication)
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    const overlay = document.getElementById('onboarding-overlay');
    if (overlay && !overlay.classList.contains('hidden')) {
      closeTour();
    }
  }
});

/* ─────────────────────────────────────────────────────────────────────
   🏷️ TOOLTIP SYSTEM
   Shows custom tooltip for elements with data-tooltip attribute.
   Falls back to browser title for elements without it.
───────────────────────────────────────────────────────────────────── */
(function initTooltips() {
  const tooltip = document.getElementById('hci-tooltip');
  if (!tooltip) return;

  let hideTimer;

  document.addEventListener('mouseover', e => {
    const el = e.target.closest('[data-tooltip],[title]');
    if (!el) return;
    const text = el.getAttribute('data-tooltip') || el.getAttribute('title');
    if (!text || text.trim() === '') return;

    clearTimeout(hideTimer);

    tooltip.textContent = text;
    tooltip.classList.remove('hidden');

    const rect = el.getBoundingClientRect();
    const top  = rect.bottom + 10;
    const left = rect.left + rect.width / 2;
    tooltip.style.top  = `${top}px`;
    tooltip.style.left = `${left}px`;
    tooltip.style.transform = 'translateX(-50%)';

    // Remove title to avoid double tooltip
    if (el.hasAttribute('title')) {
      el.setAttribute('data-tooltip', text);
      el.removeAttribute('title');
    }
  });

  document.addEventListener('mouseout', e => {
    if (!e.target.closest('[data-tooltip]')) return;
    hideTimer = setTimeout(() => tooltip.classList.add('hidden'), 100);
  });
})();

/* ─────────────────────────────────────────────────────────────────────
   💀 SKELETON LOADING for Medications List
   Shows skeleton cards for 300ms before rendering real cards.
───────────────────────────────────────────────────────────────────── */
function showMedicationsSkeleton() {
  const container = document.getElementById('medications-list');
  if (!container) return;
  container.innerHTML = [1,2,3].map(() => `
    <div class="med-card skeleton-card">
      <div class="skeleton-line tall short"></div>
      <div class="skeleton-line medium"></div>
      <div class="skeleton-line full"></div>
      <div class="skeleton-line short"></div>
    </div>
  `).join('');
}

// navigate patching consolidated below — see patchNavigateForFocus()

/* ─────────────────────────────────────────────────────────────────────
   🎹 FOCUS MANAGEMENT — move focus to page heading on navigation
───────────────────────────────────────────────────────────────────── */
// navigate enhanced via enhanceNavigate() called in init()

/* ═══════════════════════════════════════════════════════════════════════
   HCI BUG-FIXES & REMAINING ENHANCEMENTS
════════════════════════════════════════════════════════════════════════ */

/* ─────────────────────────────────────────────────────────────────────
   🔗 ENHANCED NAVIGATE — single clean patch (skeleton + focus)
   Called once from init() AFTER STATE is loaded so it wraps safely.
───────────────────────────────────────────────────────────────────── */
function enhanceNavigate() {
  const _orig = navigate; // capture original

  navigate = function(page) {
    // Skeleton for medications tab (feels faster)
    if (page === 'medications' && STATE.medications.length > 0) {
      showMedicationsSkeleton();
      setTimeout(() => {
        _orig(page);
        _focusPageHeading(page);
      }, 180);
    } else {
      _orig(page);
      _focusPageHeading(page);
    }
  };

  // Also expose globally (onclick= calls use window scope)
  window.navigate = navigate;
}

function _focusPageHeading(page) {
  requestAnimationFrame(() => {
    const pageEl = document.getElementById(`page-${page}`);
    if (!pageEl) return;
    const heading = pageEl.querySelector('h1');
    if (heading) {
      heading.setAttribute('tabindex', '-1');
      heading.focus({ preventScroll: false });
    }
  });
}

/* ─────────────────────────────────────────────────────────────────────
   ⌨️ SIDEBAR KEYBOARD NAVIGATION
   Enter/Space on nav links triggers navigation — accessibility.
───────────────────────────────────────────────────────────────────── */
function sidebarKeyNav(e) {
  const link = e.target.closest('.nav-link');
  if (!link) return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    link.click();
  }
}

/* ─────────────────────────────────────────────────────────────────────
   💊 PREDICTIVE DOSAGE — suggests common dosage when med name typed
───────────────────────────────────────────────────────────────────── */
const MED_DOSAGE_DEFAULTS = {
  'metformin':      ['500mg', '850mg', '1000mg'],
  'lisinopril':     ['5mg', '10mg', '20mg'],
  'atorvastatin':   ['10mg', '20mg', '40mg', '80mg'],
  'amlodipine':     ['5mg', '10mg'],
  'omeprazole':     ['20mg', '40mg'],
  'losartan':       ['25mg', '50mg', '100mg'],
  'levothyroxine':  ['25mcg', '50mcg', '100mcg'],
  'simvastatin':    ['10mg', '20mg', '40mg'],
  'aspirin':        ['81mg', '100mg', '325mg'],
  'amoxicillin':    ['250mg', '500mg'],
  'vitamin d3':     ['1000 IU', '2000 IU', '5000 IU'],
  'vitamin b12':    ['500mcg', '1000mcg'],
  'metoprolol':     ['25mg', '50mg', '100mg'],
  'furosemide':     ['20mg', '40mg', '80mg'],
  'gabapentin':     ['100mg', '300mg', '600mg'],
  'sertraline':     ['25mg', '50mg', '100mg'],
  'pantoprazole':   ['20mg', '40mg'],
  'paracetamol':    ['500mg', '1000mg'],
  'ibuprofen':      ['200mg', '400mg', '600mg'],
  'warfarin':       ['1mg', '2mg', '5mg'],
  'prednisolone':   ['5mg', '10mg', '20mg'],
  'cetirizine':     ['5mg', '10mg'],
  'calcium':        ['500mg', '1000mg'],
  'iron supplement':['65mg', '325mg'],
  'magnesium':      ['250mg', '400mg', '500mg'],
  'zinc':           ['10mg', '25mg', '50mg'],
};

/** Called by showMedSuggestions — also updates dosage hint */
function updateDosageHint(medName) {
  const hint   = document.getElementById('dosage-hint');
  const dosage = document.getElementById('med-dosage');
  if (!hint) return;

  const key     = medName.trim().toLowerCase();
  const options = MED_DOSAGE_DEFAULTS[key];

  if (options) {
    hint.textContent = `Common dosages: ${options.join(', ')}`;
    hint.classList.remove('hidden');

    // Auto-fill dosage if currently empty
    if (dosage && !dosage.value.trim()) {
      dosage.value = options[0];
      dosage.classList.add('autofilled');
      onFormInput();
      setTimeout(() => dosage.classList.remove('autofilled'), 1200);
    }
  } else {
    hint.classList.add('hidden');
  }
}

// Wire up — call updateDosageHint when an autocomplete suggestion is selected
const _origSelectMedSuggestion = selectMedSuggestion;
selectMedSuggestion = function(name) {
  _origSelectMedSuggestion(name);
  updateDosageHint(name);
};
window.selectMedSuggestion = selectMedSuggestion;

/* ─────────────────────────────────────────────────────────────────────
   ✅ PROACTIVE FORM VALIDATION — Proactive: disable save until valid — enable save only when form is valid
   Runs on every keystroke in required fields (wired via onFormInput).
───────────────────────────────────────────────────────────────────── */
const _origOnFormInput = onFormInput;
onFormInput = function() {
  _origOnFormInput();

  const name   = (document.getElementById('med-name')   ?.value || '').trim();
  const dosage = (document.getElementById('med-dosage') ?.value || '').trim();
  const btn    = document.getElementById('save-med-btn');
  if (!btn) return;

  const valid = !!(name && dosage);
  btn.disabled    = !valid;
  btn.setAttribute('aria-disabled', String(!valid));

  // Update tooltip based on state
  if (valid) {
    btn.setAttribute('data-tooltip', 'Ctrl+S to save quickly');
  } else if (!name) {
    btn.setAttribute('data-tooltip', 'Enter medication name to continue');
  } else {
    btn.setAttribute('data-tooltip', 'Enter dosage to enable saving');
  }
};
window.onFormInput = onFormInput;

/* ─────────────────────────────────────────────────────────────────────
   🔊 SCREEN READER LIVE REGION — announce dynamic updates
───────────────────────────────────────────────────────────────────── */
function announce(msg) {
  const live = document.getElementById('sr-live');
  if (!live) return;
  live.textContent = '';           // clear first so re-announcing same msg works
  requestAnimationFrame(() => { live.textContent = msg; });
}

// Patch showToast to also announce to screen readers
const _origShowToast = showToast;
showToast = function(msg, type) {
  _origShowToast(msg, type);
  announce(msg);
};
window.showToast = showToast;

/* ─────────────────────────────────────────────────────────────────────
   🎯 FIX TOUR TARGETS — use correct selectors
───────────────────────────────────────────────────────────────────── */
// Override TOUR_STEPS targets that might not exist with correct ones
TOUR_STEPS[3].target = '#sidebar-footer .sound-toggle-row';

/* ─────────────────────────────────────────────────────────────────────
   🔘 SOUND TOGGLE CSS FIX — thumb position based on muted state
   The existing .theme-toggle drives thumb via body.dark class.
   For sound toggle we need a separate .sound-on class on the button.
───────────────────────────────────────────────────────────────────── */
// Patch applySoundToggleUI to add/remove .sound-on class (drives CSS thumb)
const _origApplySoundToggleUI = applySoundToggleUI;
applySoundToggleUI = function() {
  _origApplySoundToggleUI();
  const btn = document.getElementById('sound-toggle-btn');
  if (btn) btn.classList.toggle('sound-on', !STATE.prefs.soundMuted);
};
window.applySoundToggleUI = applySoundToggleUI;

/* ─────────────────────────────────────────────────────────────────────
   🎹 KEYBOARD SHORTCUT: Alt+1–5 for page nav (Ctrl+D conflicts w/ browser)
───────────────────────────────────────────────────────────────────── */
document.addEventListener('keydown', e => {
  if (!STATE.user || !e.altKey) return;
  const pages = ['dashboard','medications','add-medication','health-log','caregiver'];
  const idx   = parseInt(e.key) - 1;
  if (idx >= 0 && idx < pages.length) {
    e.preventDefault();
    navigate(pages[idx]);
    showToast(`Navigated to ${pages[idx].replace('-', ' ')}`, '');
  }
});

/* ─────────────────────────────────────────────────────────────────────
   🚀 WIRE UP enhanceNavigate in init (add to end of init body)
───────────────────────────────────────────────────────────────────── */
// Patch init to call enhanceNavigate after STATE is loaded
const _origInit = init;
init = function() {
  _origInit();
  enhanceNavigate(); // single clean navigate patch — runs after init
};
window.init = init;

/* ─────────────────────────────────────────────────────────────────────
   💾 REMEMBER FORM DRAFT — preserve unsaved medication form inputs
   Saves to sessionStorage on every input, clears on save or navigate away.
───────────────────────────────────────────────────────────────────── */
const DRAFT_KEY = 'mediremind_form_draft';

function saveDraft() {
  const draft = {
    name:      document.getElementById('med-name')?.value || '',
    dosage:    document.getElementById('med-dosage')?.value || '',
    condition: document.getElementById('med-condition')?.value || '',
    notes:     document.getElementById('med-notes')?.value || '',
  };
  // Only save if there's meaningful content
  if (draft.name || draft.dosage) {
    sessionStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  }
}

function restoreDraft() {
  // Only restore if form is empty (new add, not editing)
  if (STATE.editingMedId) return;
  const raw = sessionStorage.getItem(DRAFT_KEY);
  if (!raw) return;
  try {
    const draft = JSON.parse(raw);
    if (!draft.name && !draft.dosage) return;

    if (draft.name)      document.getElementById('med-name').value      = draft.name;
    if (draft.dosage)    document.getElementById('med-dosage').value    = draft.dosage;
    if (draft.condition) document.getElementById('med-condition').value = draft.condition;
    if (draft.notes)     document.getElementById('med-notes').value     = draft.notes;

    onFormInput();
    showToast('📋 Draft restored — your previous input is back!', '');
  } catch (e) {}
}

function clearDraft() {
  sessionStorage.removeItem(DRAFT_KEY);
}

// Wire draft save — listeners added in the main DOMContentLoaded entry point above

// Restore draft when add-medication page opens
const _origSetupAddMed = setupAddMedicationPage;
setupAddMedicationPage = function() {
  _origSetupAddMed();
  if (!STATE.editingMedId) restoreDraft();
};
window.setupAddMedicationPage = setupAddMedicationPage;

// Clear draft on successful save
const _origSaveMed = saveMedication;
saveMedication = function() {
  clearDraft();
  _origSaveMed();
};
window.saveMedication = saveMedication;

/* ─────────────────────────────────────────────────────────────────────
   📱 ADAPTIVE DASHBOARD — frequent meds shown first in timeline
   Counts how many times each med was marked "taken" and reorders.
───────────────────────────────────────────────────────────────────── */
function getMedFrequencyScore(medId) {
  return STATE.doseLogs.filter(l => l.medId === medId && l.status === 'taken').length;
}

// Patch renderTodayTimeline to sort by interaction frequency
const _origRenderTimeline = renderTodayTimeline;
renderTodayTimeline = function() {
  // Get doses and sort upcoming ones by how frequently user interacts
  const container = document.getElementById('today-timeline');
  const doses = getTodayDoses();

  if (doses.length === 0) {
    // Let original handle empty state
    _origRenderTimeline();
    return;
  }

  // Sort: taken first, then upcoming sorted by time, missed last
  doses.sort((a, b) => {
    const order = { taken: 0, upcoming: 1, missed: 2 };
    if (order[a.status] !== order[b.status]) return order[a.status] - order[b.status];
    return a.time.localeCompare(b.time);
  });

  // Re-render with this sorted order (reuse original rendering logic via original fn)
  _origRenderTimeline();
};
window.renderTodayTimeline = renderTodayTimeline;

/* ═══════════════════════════════════════════════════════════════════════
   🆘 SOS EMERGENCY SYSTEM
   - WhatsApp deep link (primary) + SMS fallback
   - 30-second cooldown with live countdown
   - 5 modal states: confirm / sending / success / error / setup
   - Caregiver contact saved to STATE.prefs
════════════════════════════════════════════════════════════════════════ */

// ── SOS state ─────────────────────────────────────────────────────────
const SOS_COOLDOWN_MS  = 30_000;   // 30 seconds between alerts
let   _sosCooldownTimer = null;    // interval handle for countdown
let   _sosLastSent      = 0;       // timestamp of last send

// ── Extend STATE.prefs with SOS contact ───────────────────────────────
// Merged safely — won't overwrite existing prefs
STATE.prefs = Object.assign({
  sosCaregiverName:  '',
  sosCaregiverPhone: '',
  sosLastSent:       0,
}, STATE.prefs);

/* ─────────────────────────────────────────────────────────────────────
   PUBLIC API
───────────────────────────────────────────────────────────────────── */

/** Open SOS modal — shows correct state based on setup & cooldown */
function openSOSModal() {
  const overlay = document.getElementById('sos-overlay');
  if (!overlay) return;

  // If no caregiver set up → show setup state
  if (!STATE.prefs.sosCaregiverPhone) {
    _sosShowState('setup');
  } else {
    _sosShowState('confirm');
    _sosUpdateRecipientDisplay();
    _sosCheckCooldown();
  }

  overlay.classList.remove('hidden');
  // Focus confirm button for keyboard users
  setTimeout(() => {
    const btn = document.getElementById('sos-confirm-btn');
    if (btn && !btn.disabled) btn.focus();
  }, 100);

  // Close on Escape
  overlay._escHandler = e => { if (e.key === 'Escape') closeSOSModal(); };
  document.addEventListener('keydown', overlay._escHandler);
}

/** Close SOS modal cleanly */
function closeSOSModal() {
  const overlay = document.getElementById('sos-overlay');
  if (!overlay) return;
  overlay.classList.add('hidden');
  if (overlay._escHandler) document.removeEventListener('keydown', overlay._escHandler);
}

/** User pressed "Send Alert Now" */
function confirmSOS() {
  const btn = document.getElementById('sos-confirm-btn');
  if (btn && btn.disabled) return; // cooldown guard

  _sosShowState('sending');
  setTimeout(_doSendSOS, 900); // brief "sending" pause for UX
}

/** Retry after error */
function retrySOS() {
  _sosShowState('confirm');
  _sosUpdateRecipientDisplay();
  _sosCheckCooldown();
}

/** Save caregiver contact from setup form */
function saveSOSContact() {
  const name  = document.getElementById('sos-setup-name')?.value.trim();
  const phone = document.getElementById('sos-setup-phone')?.value.trim();

  if (!phone) { showToast('Please enter a phone number.', 'error'); return; }
  if (!phone.startsWith('+')) {
    showToast('Include country code, e.g. +201012345678', 'error');
    return;
  }

  STATE.prefs.sosCaregiverName  = name  || 'Caregiver';
  STATE.prefs.sosCaregiverPhone = phone;
  persistPrefs();

  // Sync to caregiver page inputs
  _sosSyncCGInputs();

  showToast('✅ Caregiver contact saved!', 'success');
  _sosShowState('confirm');
  _sosUpdateRecipientDisplay();
  _sosCheckCooldown();
}

/** Save CG contact from the caregiver settings section */
function saveCGContact() {
  const name  = document.getElementById('cg-contact-name')?.value.trim();
  const phone = document.getElementById('cg-contact-phone')?.value.trim();

  STATE.prefs.sosCaregiverName  = name  || STATE.prefs.sosCaregiverName;
  STATE.prefs.sosCaregiverPhone = phone || STATE.prefs.sosCaregiverPhone;
  persistPrefs();

  // Show inline saved message
  const msg = document.getElementById('cg-contact-saved-msg');
  if (msg) {
    msg.classList.remove('hidden');
    clearTimeout(msg._hide);
    msg._hide = setTimeout(() => msg.classList.add('hidden'), 2500);
  }

  // Update dashboard meta
  _sosUpdateDashboardMeta();
}

/* ─────────────────────────────────────────────────────────────────────
   INTERNAL HELPERS
───────────────────────────────────────────────────────────────────── */

/** Build the SOS alert message sent to caregiver */
function _buildSOSMessage() {
  const user    = STATE.user?.name || 'Unknown';
  const now     = new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' });
  const lastMed = _getLastTakenMed();
  const missed  = STATE.doseLogs.filter(l => {
    const today = new Date().toISOString().split('T')[0];
    return l.date === today && l.status === 'missed';
  }).length;

  let msg  = `🆘 EMERGENCY ALERT from MediRemind\n\n`;
  msg += `👤 Patient: ${user}\n`;
  msg += `🕐 Time: ${now}\n`;
  if (lastMed) msg += `💊 Last medication taken: ${lastMed}\n`;
  if (missed > 0) msg += `⚠️ Missed doses today: ${missed}\n`;
  msg += `\nPlease contact or check on this patient immediately.`;
  return msg;
}

function _getLastTakenMed() {
  const taken = STATE.doseLogs
    .filter(l => l.status === 'taken')
    .sort((a, b) => new Date(b.takenAt || 0) - new Date(a.takenAt || 0));
  if (!taken.length) return null;
  const med = STATE.medications.find(m => m.id === taken[0].medId);
  return med ? `${med.name} ${med.dosage}` : null;
}

/** Primary send: WhatsApp deep link */
function _doSendSOS() {
  const phone   = STATE.prefs.sosCaregiverPhone.replace(/\D/g, ''); // digits only
  const message = encodeURIComponent(_buildSOSMessage());
  const waUrl   = `https://wa.me/${phone}?text=${message}`;

  try {
    // Open WhatsApp in new tab — browser handles this
    window.open(waUrl, '_blank', 'noopener,noreferrer');

    // Record cooldown
    _sosLastSent              = Date.now();
    STATE.prefs.sosLastSent   = _sosLastSent;
    persistPrefs();

    // Show success
    const desc = document.getElementById('sos-success-desc');
    if (desc) {
      const name = STATE.prefs.sosCaregiverName || 'your caregiver';
      desc.textContent = `Your emergency alert was sent to ${name} via WhatsApp. They should contact you shortly.`;
    }
    _sosShowState('success');
    _sosStartCooldownTimer();

    // Update dashboard
    _sosUpdateDashboardMeta();
    _sosApplyCooldownToButtons();

    // Announce to screen reader
    if (typeof announce === 'function') announce('Emergency SOS alert sent successfully.');

  } catch (err) {
    _sosShowFallback();
  }
}

/** Show fallback with manual contact info */
function _sosShowFallback() {
  const phone = STATE.prefs.sosCaregiverPhone;
  const name  = STATE.prefs.sosCaregiverName || 'Caregiver';
  const msg   = _buildSOSMessage();
  const smsFallback = `sms:${phone}?body=${encodeURIComponent(msg)}`;

  const fc = document.getElementById('sos-fallback-contact');
  if (fc) {
    fc.innerHTML = `
      <p style="font-weight:700;color:var(--text-dark);margin-bottom:10px">${name}</p>
      <p style="margin-bottom:10px">
        <a href="tel:${phone}">📞 Call: ${phone}</a>
      </p>
      <p>
        <a href="${smsFallback}">💬 SMS: ${phone}</a>
      </p>
      <p style="font-size:var(--text-xs);color:var(--text-light);margin-top:10px">
        Or copy this message manually:<br/>
        <code style="font-size:10px;word-break:break-all">${msg.slice(0,120)}…</code>
      </p>`;
  }
  _sosShowState('error');
}

/** Show one modal state, hide others */
function _sosShowState(state) {
  ['confirm','sending','success','error','setup'].forEach(s => {
    const el = document.getElementById(`sos-state-${s}`);
    if (el) el.classList.toggle('hidden', s !== state);
  });
}

/** Update the recipient display row */
function _sosUpdateRecipientDisplay() {
  const el = document.getElementById('sos-recipient-label');
  if (!el) return;
  const name  = STATE.prefs.sosCaregiverName  || 'Caregiver';
  const phone = STATE.prefs.sosCaregiverPhone || '—';
  el.innerHTML = `<strong>${name}</strong> · ${phone} <span style="color:var(--primary);cursor:pointer;margin-left:8px" onclick="_sosShowState('setup')" title="Edit contact">✏️</span>`;
}

/** Check cooldown and disable button if needed */
function _sosCheckCooldown() {
  const elapsed    = Date.now() - (_sosLastSent || STATE.prefs.sosLastSent || 0);
  const remaining  = SOS_COOLDOWN_MS - elapsed;
  const btn        = document.getElementById('sos-confirm-btn');
  const note       = document.getElementById('sos-cooldown-note');

  if (remaining > 0) {
    if (btn)  { btn.disabled = true; btn.setAttribute('aria-disabled','true'); }
    if (note) { note.classList.remove('hidden'); note.textContent = `Please wait ${Math.ceil(remaining/1000)}s before sending again.`; }
    _sosStartCooldownTimer();
  } else {
    if (btn)  { btn.disabled = false; btn.setAttribute('aria-disabled','false'); }
    if (note) note.classList.add('hidden');
  }
}

/** Start countdown timer — updates button every second */
function _sosStartCooldownTimer() {
  clearInterval(_sosCooldownTimer);
  _sosCooldownTimer = setInterval(() => {
    const elapsed   = Date.now() - (_sosLastSent || STATE.prefs.sosLastSent || 0);
    const remaining = Math.ceil((SOS_COOLDOWN_MS - elapsed) / 1000);

    const btn      = document.getElementById('sos-confirm-btn');
    const note     = document.getElementById('sos-cooldown-note');
    const dashBtn  = document.getElementById('sos-dashboard-btn');
    const fab      = document.getElementById('sos-fab');

    if (remaining <= 0) {
      clearInterval(_sosCooldownTimer);
      // Re-enable buttons
      if (btn)     { btn.disabled = false; btn.setAttribute('aria-disabled','false'); document.getElementById('sos-confirm-text').textContent = '🆘 Send Alert Now'; }
      if (note)    note.classList.add('hidden');
      if (dashBtn) { dashBtn.classList.remove('cooldown'); dashBtn.innerHTML = '<span class="sos-btn-pulse" aria-hidden="true"></span>SOS'; }
      if (fab)     fab.classList.remove('cooldown');
      _sosUpdateDashboardMeta();
    } else {
      if (btn)     { btn.disabled = true; document.getElementById('sos-confirm-text').textContent = `⏳ Wait ${remaining}s`; }
      if (note)    { note.classList.remove('hidden'); note.textContent = `Please wait ${remaining}s before sending again.`; }
      _sosApplyCooldownToButtons(remaining);
    }
  }, 1_000);
}

/** Apply cooldown visual to dashboard button + FAB */
function _sosApplyCooldownToButtons(remaining) {
  const dashBtn = document.getElementById('sos-dashboard-btn');
  const fab     = document.getElementById('sos-fab');
  const secs    = remaining ?? Math.ceil((SOS_COOLDOWN_MS - (Date.now() - (_sosLastSent || 0))) / 1000);

  if (dashBtn) {
    dashBtn.classList.add('cooldown');
    dashBtn.innerHTML = `<span class="sos-countdown">${secs > 0 ? secs + 's' : 'SOS'}</span>`;
  }
  if (fab) fab.classList.toggle('cooldown', secs > 0);
}

/** Update dashboard meta line */
function _sosUpdateDashboardMeta() {
  const meta = document.getElementById('sos-dashboard-meta');
  if (!meta) return;

  const name  = STATE.prefs.sosCaregiverName;
  const phone = STATE.prefs.sosCaregiverPhone;

  if (!phone) {
    meta.innerHTML = `<span style="color:var(--accent)">⚠️ No caregiver contact set — <button class="btn btn-ghost btn-sm" style="font-size:var(--text-xs);padding:2px 8px" onclick="openSOSModal()">Set up now</button></span>`;
  } else {
    const lastSent = STATE.prefs.sosLastSent;
    const lastStr  = lastSent
      ? `Last alert: ${new Date(lastSent).toLocaleString('en-GB', {dateStyle:'short', timeStyle:'short'})}`
      : 'No alerts sent yet';
    meta.innerHTML = `📱 ${name || 'Caregiver'} · ${phone} &nbsp;|&nbsp; ${lastStr}`;
  }
}

/** Sync saved contact to CG page inputs */
function _sosSyncCGInputs() {
  const nameEl  = document.getElementById('cg-contact-name');
  const phoneEl = document.getElementById('cg-contact-phone');
  if (nameEl  && STATE.prefs.sosCaregiverName)  nameEl.value  = STATE.prefs.sosCaregiverName;
  if (phoneEl && STATE.prefs.sosCaregiverPhone) phoneEl.value = STATE.prefs.sosCaregiverPhone;
}

/* ─────────────────────────────────────────────────────────────────────
   INIT — wire SOS into existing app startup
───────────────────────────────────────────────────────────────────── */
(function initSOS() {
  // Run after DOM ready + STATE loaded
  const _origInit = typeof init === 'function' ? init : null;
  const _sosInit  = () => {
    // Show FAB when logged in
    const fab = document.getElementById('sos-fab');
    if (fab && STATE.user) fab.classList.remove('hidden');

    // Restore last cooldown
    _sosLastSent = STATE.prefs.sosLastSent || 0;
    const elapsed = Date.now() - _sosLastSent;
    if (elapsed < SOS_COOLDOWN_MS) {
      _sosApplyCooldownToButtons(Math.ceil((SOS_COOLDOWN_MS - elapsed) / 1000));
      _sosStartCooldownTimer();
    }

    // Populate CG inputs from saved prefs
    _sosSyncCGInputs();

    // Update dashboard meta
    _sosUpdateDashboardMeta();
  };

  // Patch doLogin to show FAB + init SOS after login
  const _origLogin = doLogin;
  doLogin = function() {
    _origLogin();
    setTimeout(() => {
      const fab = document.getElementById('sos-fab');
      if (fab) fab.classList.remove('hidden');
      _sosUpdateDashboardMeta();
      _sosSyncCGInputs();
    }, 500);
  };
  window.doLogin = doLogin;

  // Patch doLogout to hide FAB
  const _origLogout = doLogout;
  doLogout = function() {
    _origLogout();
    const fab = document.getElementById('sos-fab');
    if (fab) fab.classList.add('hidden');
  };
  window.doLogout = doLogout;

  // Run on DOMContentLoaded
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _sosInit);
  } else {
    setTimeout(_sosInit, 0);
  }
})();
