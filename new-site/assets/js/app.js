// ── ALL imports must be at the top of a module script ──────────
import { initializeApp }
  from "https://www.gstatic.com/firebasejs/12.14.0/firebase-app.js";
import { initializeAppCheck, ReCaptchaEnterpriseProvider }
  from "https://www.gstatic.com/firebasejs/12.14.0/firebase-app-check.js";
import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  onAuthStateChanged,
  signOut
} from "https://www.gstatic.com/firebasejs/12.14.0/firebase-auth.js";
import {
  getFirestore,
  doc,
  setDoc,
  getDoc,
  updateDoc,
  collection,
  collectionGroup,
  addDoc,
  query,
  where,
  orderBy,
  getDocs,
  deleteDoc,
  serverTimestamp,
  onSnapshot
} from "https://www.gstatic.com/firebasejs/12.14.0/firebase-firestore.js";
import { getMessaging, getToken, onMessage }
  from "https://www.gstatic.com/firebasejs/12.14.0/firebase-messaging.js";
import { getFunctions, httpsCallable }
  from "https://www.gstatic.com/firebasejs/12.14.0/firebase-functions.js";

// ── Firebase config ───────────────────────────────────────────
const firebaseConfig = {
  apiKey:            "AIzaSyDT8VadPvwFZCAMGL0i73wkuMxPIQJCbKM",
  authDomain:        "ironclad-fitness-8b32c.firebaseapp.com",
  projectId:         "ironclad-fitness-8b32c",
  storageBucket:     "ironclad-fitness-8b32c.firebasestorage.app",
  messagingSenderId: "24329016900",
  appId:             "1:24329016900:web:90487d14da95b052a7ce11"
};

const app      = initializeApp(firebaseConfig);

// ── App Check (reCAPTCHA Enterprise) ─────────────────────────
initializeAppCheck(app, {
  provider: new ReCaptchaEnterpriseProvider('6Ldr6w8tAAAAACj_9EVKLituj_VW2ZTeKzrkI60P'),
  isTokenAutoRefreshEnabled: true
});

const auth      = getAuth(app);
const db        = getFirestore(app);
const functions = getFunctions(app);
const provider  = new GoogleAuthProvider();
provider.setCustomParameters({ prompt: 'select_account' });

// Messaging initialised separately — fails gracefully if SW not set up
let messaging = null;
try { messaging = getMessaging(app); } catch (err) { console.warn('Firebase Messaging init failed:', err); }

const VAPID_KEY = 'BCfON6a5DUAdWTb9mq8xXQ9JCk1P_GilrPy60VyF95mSTs2UCVg573KqZMFxvW2l4SF1qcSDeWGywyRGug4shKA';

// Expose to non-module scripts
window._db   = db;
window._auth = auth;

// ── Security utilities ────────────────────────────────────────
// escapeHTML — prevents XSS when interpolating user data into innerHTML
function escapeHTML(str) {
  if (str == null) return '';
  return String(str)
    .replace(/&/g,  '&amp;')
    .replace(/</g,  '&lt;')
    .replace(/>/g,  '&gt;')
    .replace(/"/g,  '&quot;')
    .replace(/'/g,  '&#x27;');
}

// localISO — the calendar date where the user is (toISOString would give the UTC date,
// which is already tomorrow after 7pm in Jamaica)
function localISO(d = new Date()) {
  const pad = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}

// debounce — prevents rapid-fire Firestore writes on button spam
function debounce(fn, wait) {
  let timer;
  return function(...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), wait);
  };
}

// ── Firestore structure ───────────────────────────────────────
// /users/{uid}                         role, name, email, planType, bodyType,
//                                      weight, injuries, healthProblems,
//                                      lastTraining, badExperience, goals,
//                                      onboardingComplete, createdAt
// /users/{uid}/workoutHistory/{docId}  date, dayLabel, status, done, total, completedAt
// /users/{uid}/feedback/{docId}        sessionDate, rating, comment, submittedAt
// /reviews/{uid}                       name, text, rating, status, submittedAt, uid
// /payments/{uid}                      status, plan, onboardingComplete
// /notificationQueue/{docId}           targetUid, senderUid, title, body, sentAt, status

// ── Helpers ───────────────────────────────────────────────────
function showMsg(el, text, type) {
  el.textContent = text;
  el.className   = `auth-msg ${type}`;
}

function friendlyError(code) {
  const map = {
    'auth/user-not-found':         'No account found with that email.',
    'auth/wrong-password':         'Incorrect password. Try again.',
    'auth/invalid-credential':     'Email or password is incorrect.',
    'auth/email-already-in-use':   'An account with that email already exists.',
    'auth/invalid-email':          'Please enter a valid email address.',
    'auth/weak-password':          'Password must be at least 8 characters.',
    'auth/too-many-requests':      'Too many tries. Wait a few minutes, then try again.',
    'auth/popup-closed-by-user':   'Google sign-in was cancelled.',
    'auth/network-request-failed': 'Network error. Check your connection.',
  };
  return map[code] || 'Something went wrong. Please try again.';
}

// ── reCAPTCHA Enterprise token helper ────────────────────────
// Generates a token and sends it to the verifyRecaptcha Firebase Function.
// Returns true if score passes (>= 0.5), false if bot-like, null on error.
// Always fails open so users aren't blocked by a reCAPTCHA service hiccup.
const RECAPTCHA_KEY      = '6Ldr6w8tAAAAACj_9EVKLituj_VW2ZTeKzrkI60P';
const verifyRecaptchaFn  = httpsCallable(functions, 'verifyRecaptcha');

async function getRecaptchaToken(action) {
  try {
    const token = await new Promise((resolve, reject) => {
      grecaptcha.enterprise.ready(async () => {
        try { resolve(await grecaptcha.enterprise.execute(RECAPTCHA_KEY, { action })); }
        catch (err) { reject(err); }
      });
    });
    // Send to Firebase Function for server-side score verification
    const result = await verifyRecaptchaFn({ token, action });
    return result.data; // { passed: true/false, score: 0.0–1.0 }
  } catch (err) {
    console.warn('reCAPTCHA error:', err);
    return null; // fail open — never block the user on a reCAPTCHA error
  }
}

// ── Firestore profile helpers ─────────────────────────────────
async function createClientProfile(uid, profileData) {
  await setDoc(doc(db, 'users', uid), {
    role:               'client',
    name:               (profileData.name || '').slice(0, 100),
    email:              profileData.email           || '',
    planType:           profileData.planType        || '',
    bodyType:           profileData.bodyType        || '',
    weight:             profileData.weight          || '',
    injuries:           profileData.injuries        || '',
    healthProblems:     profileData.healthProblems  || '',
    lastTraining:       profileData.lastTraining    || '',
    badExperience:      profileData.badExperience   || '',
    goals:              profileData.goals           || '',
    onboardingComplete: false,
    createdAt:          serverTimestamp(),
  });
}

async function getClientProfile(uid) {
  const snap = await getDoc(doc(db, 'users', uid));
  return snap.exists() ? snap.data() : null;
}

// ── Workout history: admin ────────────────────────────────────
window.clearWorkoutHistory = async (uid, name) => {
  if (!confirm('Delete ALL workout history for ' + name + '? This cannot be undone.')) return;
  const snap = await getDocs(collection(db, 'users', uid, 'workoutHistory'));
  for (const d of snap.docs) await deleteDoc(d.ref);
  alert('Cleared ' + snap.size + ' entries for ' + name + '.');
  window.showClientList({ preventDefault: () => {} });
};

// Note: review approval is handled directly in Firebase console, not on the frontend

window.viewClientHistory = async (uid, name) => {
  try {
    const snap = await getDocs(query(
      collection(db, 'users', uid, 'workoutHistory'),
      orderBy('completedAt', 'desc')
    ));
    const stars = n => '★'.repeat(n) + '☆'.repeat(5 - n);
    const rows = snap.empty
      ? '<tr><td colspan="4" style="opacity:0.5;text-align:center;">No history yet.</td></tr>'
      : snap.docs.map(d => {
          const e = d.data();
          const allowedStatuses = { completed: '#6bffb8', missed: '#ff8a80', 'in-progress': 'var(--yellow)' };
          const statusColor = allowedStatuses[e.status] || 'var(--stone)';
          return `<tr>
            <td>${escapeHTML(e.date) || '—'}</td>
            <td>${escapeHTML(e.exercise || e.dayLabel) || '—'}</td>
            <td style="color:${statusColor};text-transform:uppercase;font-size:0.78rem;">${escapeHTML(e.status) || '—'}</td>
            <td>${e.exercise
              ? `${escapeHTML(e.sets ?? '—')} sets / ${escapeHTML(e.reps ?? '—')} reps${e.weight ? ' @ ' + escapeHTML(String(e.weight)) + 'kg' : ''}`
              : Array.isArray(e.done) && e.done.length ? `${escapeHTML(e.done.length)} of ${escapeHTML(e.total)} done: ${escapeHTML(e.done.join(', '))}` : '—'}</td>
          </tr>`;
        }).join('');
    const safeName    = escapeHTML(name);
    // raw uid used in data-* (Firebase UIDs are alphanumeric — safe as attr values)
    renderDetailPanel(`
      <div class="detail-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1rem;flex-wrap:wrap;gap:0.5rem;">
          <h4>${safeName}'s Workout History</h4>
          <div style="display:flex;gap:0.5rem;">
            <button data-action="view-client-details" data-uid="${uid}" data-name="${safeName}" style="background:rgba(212,175,55,0.15);color:var(--gold);border:1px solid rgba(212,175,55,0.35);border-radius:6px;padding:0.25rem 0.75rem;font-size:0.75rem;cursor:pointer;letter-spacing:1px;">Details</button>
            <button data-action="clear-workout-history" data-uid="${uid}" data-name="${safeName}" style="background:rgba(255,107,107,0.15);color:#ff8a80;border:1px solid rgba(255,107,107,0.35);border-radius:6px;padding:0.25rem 0.75rem;font-size:0.75rem;cursor:pointer;letter-spacing:1px;">Clear History</button>
          </div>
        </div>
        <table>
          <thead><tr><th>Date</th><th>Session</th><th>Status</th><th>Details</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>`);
  } catch(err) {
    console.error('Client history error:', err);
    renderDetailPanel('<div class="detail-panel"><div class="empty">Could not load history.</div></div>');
  }
};

// ── Client Details (onboarding responses) ────────────────────
window.viewClientDetails = async (uid, name) => {
  try {
    const snap = await getDoc(doc(db, 'users', uid));
    if (!snap.exists()) { renderDetailPanel('<div class="detail-panel"><div class="empty">No profile found.</div></div>'); return; }
    const p = snap.data();
    const answered = PROFILE_FIELDS.some(f => f !== 'name' && p[f]);
    const field = (label, value) => value ? `
      <div style="margin-bottom:1rem;">
        <div style="font-size:0.72rem;letter-spacing:1.5px;color:var(--stone);text-transform:uppercase;margin-bottom:0.25rem;">${escapeHTML(label)}</div>
        <div style="color:var(--light);font-size:0.9rem;">${escapeHTML(value)}</div>
      </div>` : '';
    renderDetailPanel(`
      <div class="detail-panel">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:1.25rem;">
          <h4>${escapeHTML(name)}'s Profile</h4>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:0.5rem 1.5rem;">
          ${field('Email', p.email)}
          ${field('Plan', p.planType)}
          ${field('Body Type', p.bodyType)}
          ${field('Weight', p.weight ? p.weight + ' kg' : '')}
          ${field('Last Training', p.lastTraining)}
          ${field('Injuries', p.injuries)}
          ${field('Health Problems', p.healthProblems)}
          ${field('Bad Experiences', p.badExperience)}
        </div>
        ${field('Goals', p.goals)}
        ${answered ? '' : '<div class="empty">This client hasn\'t filled in their profile yet.</div>'}
      </div>`);
  } catch(err) {
    console.error('Client details error:', err);
    renderDetailPanel('<div class="detail-panel"><div class="empty">Could not load details.</div></div>');
  }
};

// ── Feedback saving ───────────────────────────────────────────
window.saveFeedback = async (uid, sessionDate, rating, comment) => {
  await addDoc(collection(db, 'users', uid, 'feedback'), {
    sessionDate,
    rating:      Number(rating),
    comment,
    submittedAt: serverTimestamp(),
  });
};

// ── Workout history fetch ─────────────────────────────────────
window.getWorkoutHistory = async (uid) => {
  const snap = await getDocs(query(
    collection(db, 'users', uid, 'workoutHistory'),
    orderBy('completedAt', 'desc')
  ));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
};

// ── Workout week tracking ─────────────────────────────────────
const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];

function getWeekStart(d) {
  const day = d.getDay();
  const diff = (day === 0) ? -6 : 1 - day;
  const mon = new Date(d);
  mon.setDate(d.getDate() + diff);
  return localISO(mon);
}
function getWeekEnd(d) {
  const start = new Date(getWeekStart(d) + 'T12:00:00');
  start.setDate(start.getDate() + 4);
  return localISO(start);
}
// The calendar date of a card in this week
function dateOfDay(day) {
  const d = new Date(getWeekStart(new Date()) + 'T12:00:00');
  d.setDate(d.getDate() + DAYS.indexOf(day));
  return localISO(d);
}
function fmt(dateStr) {
  return new Date(dateStr + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

window.loadWeekTracking = async (uid) => {
  const today     = new Date();
  const weekStart = getWeekStart(today);
  const weekEnd   = getWeekEnd(today);

  const el = document.getElementById('splits-date');
  if (el) el.textContent = `Week of ${fmt(weekStart)} – ${fmt(weekEnd)}`;

  const snap = await getDocs(query(
    collection(db, 'users', uid, 'workoutHistory'),
    where('date', '>=', weekStart),
    where('date', '<=', weekEnd)
  ));

  // If a day has two entries (its title was changed in admin that day), the newest one counts
  const saved = {};
  snap.docs.map(d => d.data())
    .sort((a, b) => (a.completedAt?.toMillis() ?? 0) - (b.completedAt?.toMillis() ?? 0))
    .forEach(entry => {
      const day = entry.dayLabel?.split('–')[0].trim().toLowerCase();
      if (day) saved[day] = entry;
    });
  DAYS.forEach(day => renderWorkoutCard(day, saved[day]?.status || null, saved[day]?.done));
  updateWeekProgress();
};

function updateWeekProgress() {
  const count = document.querySelectorAll('.ic-day.wcard-completed:not(.is-rest)').length;
  const total = document.querySelectorAll('.ic-day:not(.is-rest)').length;
  const bar = document.getElementById('week-progress-bar');
  const lbl = document.getElementById('week-progress-label');
  if (bar) bar.style.width = `${total ? (count / total) * 100 : 0}%`;
  if (lbl) lbl.textContent = `${count}/${total}`;
}

const tickedIn = card => [...card.querySelectorAll('li input:checked')].map(box => box.value);

// status: completed, in-progress, missed or null    done: the ticked exercises
function renderWorkoutCard(day, status, done = []) {
  const card = document.getElementById('wcard-' + day);
  if (!card) return;
  const isToday = dateOfDay(day) === localISO();
  const canEdit = isToday && status !== 'completed' && !card.classList.contains('is-rest');

  card.classList.toggle('wcard-completed', status === 'completed');
  card.classList.toggle('wcard-missed', status === 'missed');
  card.classList.toggle('wcard-progress', status === 'in-progress');
  card.classList.toggle('wcard-today', isToday);

  // Exercises can be ticked on the day itself. Afterwards the ticks stay visible.
  const boxes = [...card.querySelectorAll('li input')];
  boxes.forEach(box => { box.checked = done.includes(box.value); box.disabled = !canEdit; });
  const count = boxes.filter(box => box.checked).length;
  card.classList.toggle('has-ticks', canEdit || count > 0);
  showDayNote(day, !canEdit ? (count ? `${count} of ${boxes.length} exercises done` : '')
    : count === boxes.length ? `All ${count} done. Press Complete to finish the day.`
    : count ? `${count} of ${boxes.length} exercises done`
    : 'Tick each exercise as you finish it.');

  const actions = document.getElementById('wactions-' + day);
  if (canEdit) {
    actions.innerHTML = [['completed', 'btn-complete', 'Complete'], ['in-progress', 'btn-inprogress', 'In Progress'], ['missed', 'btn-missed', 'Missed']]
      .map(([value, look, text]) => `<button type="button" class="${look}${status === value ? ' active' : ''}" data-action="mark-workout" data-day="${day}" data-status="${value}">${text}</button>`).join('');
  } else {
    actions.innerHTML = !status ? ''
      : isToday && status === 'completed' ? '<span class="workout-day-locked">✓ Completed — locked</span>'
      : `<span class="workout-day-locked">Logged: ${escapeHTML(status)}</span>`;
  }
}

function showDayNote(day, text, isError = false) {
  const note = document.getElementById('wnote-' + day);
  if (!note) return;
  note.textContent = text;
  note.classList.toggle('is-error', isError);
}

// Saves today's card: its status and which exercises are ticked
async function saveDay(uid, day, status) {
  const card = document.getElementById('wcard-' + day);
  if (!card || auth.currentUser?.uid !== uid) return;
  const today = localISO();
  const reload = async message => {
    await window.loadWeekTracking(uid).catch(() => {});
    showDayNote(day, message, true);
  };
  if (dateOfDay(day) !== today) return reload('You can only log a workout on its own day.');
  const label = card.dataset.label;
  const entry = doc(db, 'users', uid, 'workoutHistory', today + '_' + label.replace(/\s+/g, '-').toLowerCase());
  try {
    // Once a day is marked complete it can't be changed (it may have been done on another device)
    if ((await getDoc(entry)).data()?.status === 'completed') return reload('This day is already marked complete.');
    const done = tickedIn(card);
    await setDoc(entry, {
      date: today, dayLabel: label, status, done, total: card.querySelectorAll('li input').length, completedAt: serverTimestamp()
    });
    renderWorkoutCard(day, status, tickedIn(card));
    updateWeekProgress();
  } catch (err) {
    console.error('Workout save error:', err);
    reload('Not saved. Check your connection and try again.');
  }
}

// One save at a time, so a tick can never overwrite a Complete that was pressed just after it
let _daySaves = Promise.resolve();
const queueDay = (...args) => { _daySaves = _daySaves.then(() => saveDay(...args)); };

document.addEventListener('click', e => {
  const btn = e.target.closest('[data-action="mark-workout"]');
  if (btn) queueDay(auth.currentUser?.uid, btn.dataset.day, btn.dataset.status);
});

document.addEventListener('change', e => {
  const card = e.target.closest('.ic-day');
  if (!card) return;
  const day = card.id.replace('wcard-', '');
  renderWorkoutCard(day, 'in-progress', tickedIn(card));
  queueDay(auth.currentUser?.uid, day, 'in-progress');
});

// ── History table ─────────────────────────────────────────────
async function loadWorkoutHistory(uid) {
  try {
    // Only exercises the client logged. Days marked on the checklist (dayLabel, status) show on its cards.
    const entries = (await window.getWorkoutHistory(uid)).filter(e => e.exercise);
    const tbody   = document.getElementById('history-tbody');
    const table   = document.getElementById('history-table');
    const empty   = document.getElementById('history-empty-msg');
    if (!tbody) return;
    _historyCount = entries.length;
    updateHistoryPanel();
    if (!entries.length) {
      tbody.replaceChildren();
      if (empty) empty.style.display = 'block';
      if (table) table.style.display = 'none';
      return;
    }
    if (empty) empty.style.display = 'none';
    if (table) table.style.display = 'table';
    tbody.innerHTML = entries.slice(0, 10).map(e => `
      <tr>
        <td>${escapeHTML(e.date) || '—'}</td>
        <td>${escapeHTML(e.exercise)}</td>
        <td>${escapeHTML(e.sets ?? '—')}</td>
        <td>${escapeHTML(e.reps ?? '—')}</td>
        <td>${e.weight ? escapeHTML(String(e.weight)) + ' kg' : '—'}</td>
        <td>${escapeHTML(e.notes) || '—'}</td>
      </tr>`).join('');
  } catch (err) {
    console.warn('History load error:', err);
  }
}

window.toggleHistoryForm = () => {
  const wrap = document.getElementById('history-log-form-wrap');
  wrap.style.display = wrap.style.display === 'none' ? 'block' : 'none';
  document.getElementById('hist-date').max = localISO(); // greys out future days
};

// ── Spell check for exercise names ────────────────────────────
// Words used in exercise names. The words in the client's own checklist count too.
const EXERCISE_WORDS = `
  bench press squat deadlift row curl raise fly pull push dip lunge plank crunch extension pushup pullup chinup situp burpee
  chest back shoulder shoulders leg legs arm arms bicep biceps tricep triceps ab abs abdominal core glute hamstring quad calf calves
  lat delt deltoid trap forearm wrist hip knee ankle neck thigh groin oblique pec rotator cuff spine heel toe hand finger foot feet elbow
  upper lower full body front rear side lateral inner outer middle mid high low top bottom left right single double one two three arm legged
  barbell dumbbell kettlebell cable machine smith bar band rope plate ball medicine bosu box step sled tire battle ring trx landmine bodyweight
  weight weighted assisted banded resistance suspension swiss stability foam roller wheel vest chain trapbar hex pulley handle strap mat wall floor
  incline decline flat seated standing lying kneeling bent over overhead under behind hanging prone supine leaning supported unsupported elevated
  close wide narrow neutral grip reverse underhand overhand hammer supinated pronated alternating alternate isometric static hold pause tempo eccentric negative
  explosive slow fast light heavy warm warmup cool cooldown stretch stretching mobility drop set superset circuit interval hiit amrap emom tabata
  pulldown pushdown pullover pushover pressdown kickback shrug crossover rollout pullapart face skull crusher skullcrusher preacher concentration spider
  arnold military strict romanian bulgarian sumo stiff straight conventional deficit rack goblet hack split sissy pistol zercher overhead nordic cossack
  curtsy walking walk stationary good morning morning thrust bridge abduction adduction abductor adductor clamshell donkey kick fire hydrant
  hyperextension flexion rotation twist russian woodchop chop pallof bird dog dead bug superman hollow flutter scissor bicycle climber mountain
  jumping jack jump rope skipping skip bear crawl crab farmer carry suitcase sit stand get turkish swing snatch clean jerk thruster windmill halo
  power explosive hang muscle kipping ring handstand dragon flag human front lever inverted renegade pendlay yates seal meadows tbar kroc gorilla
  french tate svend guillotine pendulum belt vertical horizontal upright diagonal reach drag rolling roll plyo plyometric depth broad tuck star
  ext chin climb day morning evening gym workout run running jog jogging sprint sprinting hill treadmill elliptical stair stairs stairmaster stepper cycling cycle bike biking spin spinning rowing rower erg
  swim swimming hike hiking yoga pilates boxing shadow bag punching kickboxing dance dancing football soccer basketball netball cricket tennis track field
  cardio training workout exercise session strength conditioning endurance speed agility ladder cone drill shuttle marching march
  vacuum hug world greatest cat cow cobra child pigeon downward warrior pose opener circle dislocate and with the for from per each both min mins minute
  minutes sec secs second seconds hour metre metres meter meters mile miles rep reps set sets kilo kilos pound pounds lbs flye flyes flies ups downs
`.trim().split(/\s+/);

// How many letters differ. Two swapped letters ("bnech") count as one.
function letterDistance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}

const lettersIn = text => text.toLowerCase().match(/\p{L}+/gu) || [];
const keptWords = () => (localStorage.getItem('_ic_kept_words') || '').split(' ');

// Returns the words it doesn't know, and the corrected text if there's a close match
function checkSpelling(text) {
  const checklist = [...document.querySelectorAll('#splits-grid li span')].flatMap(x => lettersIn(x.textContent));
  const words = new Set([...EXERCISE_WORDS, ...checklist, ...keptWords()].filter(w => w.length > 2));
  const known = w => [w, w.replace(/s$/, ''), w.replace(/es$/, ''), w.replace(/ing$/, '')].some(x => words.has(x));
  const options = [...words, ...[...words].map(w => w + (/(s|x|ch|sh)$/.test(w) ? 'es' : 's'))];
  const unknown = [];
  const fixed = text.replace(/\p{L}+/gu, typed => {
    const word = typed.toLowerCase();
    if (word.length < 3 || known(word)) return typed;
    unknown.push(typed);
    // Two words run together, like "benchpress"
    for (let i = 3; i <= word.length - 3; i++)
      if (known(word.slice(0, i)) && known(word.slice(i))) return typed.slice(0, i) + ' ' + typed.slice(i);
    const limit = word.length > 5 ? 2 : 1;
    const [best] = options
      .map(w => ({ w, far: letterDistance(word, w) + (w[0] === word[0] ? 0 : .5) }))
      .filter(x => x.far <= limit + .5)
      .sort((a, b) => a.far - b.far);
    if (!best) return typed;
    if (typed.length > 1 && typed === typed.toUpperCase()) return best.w.toUpperCase();
    return typed[0] === word[0] ? best.w : best.w[0].toUpperCase() + best.w.slice(1);
  });
  return { unknown, fixed };
}

window.clearSpelling = () => {
  const box = document.getElementById('hist-spelling');
  if (!box.childElementCount) return;
  box.replaceChildren();
  document.getElementById('hist-msg').textContent = '';
};

function askAboutSpelling(text, { unknown, fixed }) {
  const input = document.getElementById('hist-exercise');
  const msg = document.getElementById('hist-msg');
  const button = (label, action) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ic-small-btn';
    btn.textContent = label;
    btn.onclick = action;
    return btn;
  };
  const save = value => { input.value = value; window.submitHistoryEntry(value); };
  const keep = button(fixed === text ? 'Save it anyway' : 'No, keep mine', () => {
    localStorage.setItem('_ic_kept_words', [...new Set([...keptWords(), ...unknown.map(w => w.toLowerCase())])].join(' ').trim());
    save(text);
  });
  msg.style.color = 'var(--ic-warn)';
  msg.textContent = fixed === text
    ? `Check the spelling of “${unknown.join('”, “')}”.`
    : `Did you mean “${fixed}”?`;
  document.getElementById('hist-spelling').replaceChildren(...(fixed === text ? [] : [button('Yes, fix it', () => save(fixed))]), keep);
}

// approved: the exercise name the client chose after a spelling question
window.submitHistoryEntry = debounce(async (approved) => {
  const user = auth.currentUser;
  const msg  = document.getElementById('hist-msg');
  const fail = text => { msg.textContent = text; msg.style.color = 'var(--ic-bad)'; };
  window.clearSpelling();
  if (!user) return fail('Please log in.');
  const date = document.getElementById('hist-date');
  date.max = localISO();
  const entry = {
    date:     date.value || localISO(),
    exercise: document.getElementById('hist-exercise').value.trim(),
    sets:     Number(document.getElementById('hist-sets').value)   || null,
    reps:     Number(document.getElementById('hist-reps').value)   || null,
    weight:   Number(document.getElementById('hist-weight').value) || null,
    notes:    document.getElementById('hist-notes').value.trim(),
  };
  if (date.validity.rangeOverflow) return fail("You can't log a future date. Pick today or an earlier day.");
  if (!date.validity.valid) return fail("That date isn't right. Check it, or leave it empty for today.");
  if (!entry.exercise) return fail('Please enter an exercise name.');
  if (!lettersIn(entry.exercise).length) return fail('Please enter the exercise name in words.');
  if (entry.exercise.length > 100) return fail('Exercise name must be 100 characters or fewer.');
  if (entry.sets   !== null && (entry.sets   < 1 || entry.sets   > 100)) return fail('Sets must be between 1 and 100.');
  if (entry.reps   !== null && (entry.reps   < 1 || entry.reps   > 999)) return fail('Reps must be between 1 and 999.');
  if (entry.weight !== null && (entry.weight < 0 || entry.weight > 999)) return fail('Weight must be between 0 and 999 kg.');
  if (entry.notes.length > 300) return fail('Notes must be 300 characters or fewer.');
  if (approved !== entry.exercise) {
    const spelling = checkSpelling(entry.exercise);
    if (spelling.unknown.length) return askAboutSpelling(entry.exercise, spelling);
  }
  try {
    await addDoc(collection(db, 'users', user.uid, 'workoutHistory'), { ...entry, completedAt: serverTimestamp() });
    msg.textContent = '✓ Saved!'; msg.style.color = 'var(--ic-good)';
    ['hist-exercise','hist-sets','hist-reps','hist-weight','hist-notes'].forEach(id => {
      document.getElementById(id).value = '';
    });
    loadWorkoutHistory(user.uid);
    setTimeout(() => { if (msg.textContent === '✓ Saved!') msg.textContent = ''; }, 2500);
  } catch (err) {
    console.error('History save error:', err);
    fail('Error saving. Please try again.');
  }
});

// ── Reviews ───────────────────────────────────────────────────
async function loadApprovedReviews() {
  try {
    const snap = await getDocs(query(
      collection(db, 'reviews'),
      where('status', '==', 'approved'),
      orderBy('submittedAt', 'desc')
    ));
    const grid = document.getElementById('reviews-grid');
    if (!grid || snap.empty) return;

    const stars = n => '★'.repeat(n) + '☆'.repeat(5 - n);

    // Take the 6 most recent approved reviews
    const latest = snap.docs.slice(0, 6);

    // Build the 6 cards — if fewer than 6 approved, pad with static placeholders
    const staticCards = [
      { name: 'Marcus T.',  stars: 5, text: 'I lost 18 lbs in 10 weeks without losing muscle. Nicholas builds programs that actually fit your life — not some cookie-cutter plan. Best investment I\'ve made in myself.', date: 'March 2025' },
      { name: 'Kiesha R.',  stars: 5, text: 'The meal plan was a game changer. Every meal felt doable, the substitutions made it flexible, and I never felt like I was suffering. Down two dress sizes in 2 months.', date: 'January 2025' },
      { name: 'Devon A.',   stars: 5, text: 'Started as a complete beginner — now 6 months in and I deadlift twice my bodyweight. The splits are perfectly structured and the accountability tracking keeps me honest.', date: 'April 2025' },
      { name: 'Simone W.',  stars: 5, text: 'I travel constantly for work and thought fitness coaching wouldn\'t work for me. The home option proved me wrong. I train from hotel rooms and have never been in better shape.', date: 'February 2025' },
      { name: 'Jamal F.',   stars: 5, text: 'The bundle is worth every dollar. Having the workout and nutrition side handled together made the results come faster than I expected. Gained 12 lbs of lean muscle in 3 months.', date: 'May 2025' },
      { name: 'Natasha B.', stars: 5, text: 'I\'d tried every program online. IronClad is the first one that felt like it was made for me. The check-ins, the structure, the attention to detail — this is what real coaching looks like.', date: 'March 2025' },
    ];

    const cards = latest.map(d => {
      const r = d.data();
      return {
        name:    r.name || 'Anonymous',
        stars:   r.rating || 5,
        text:    r.text || '',
        date:    r.submittedAt?.toDate?.()?.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' }) || '',
        dynamic: true,
      };
    });

    // Pad with static cards if fewer than 6 real reviews
    const padded = [...cards, ...staticCards].slice(0, 6);

    grid.innerHTML = padded.map(r => `
      <div class="single-testimonial">
        <div class="testimonial-caption">
          <div class="ic-stars" aria-label="${Number(r.stars)} out of 5 stars">${stars(r.stars)}</div>
          <p>${escapeHTML(r.text)}</p>
          <div class="rattiong-caption"><span>${escapeHTML(r.name)}<span>${escapeHTML(r.date)}</span></span></div>
        </div>
      </div>`).join('');

  } catch (_) {
    // Firestore rules may block unauthenticated reads — static cards stay visible
  }
}

let _selectedStars = 0;
window.setReviewStars = (val) => {
  _selectedStars = val;
  document.querySelectorAll('.star-btn').forEach(b => {
    b.classList.toggle('selected', Number(b.dataset.val) <= val);
  });
};

window.submitReview = debounce(async () => {
  const user     = auth.currentUser;
  const statusEl = document.getElementById('review-status-msg');
  if (!user)          { statusEl.textContent = 'Please log in to submit a review.'; statusEl.className = 'review-status pending'; return; }
  const text = document.getElementById('review-text').value.trim();
  if (!text)           { statusEl.textContent = 'Please write your review first.'; statusEl.className = 'review-status pending'; return; }
  if (text.length > 1500) { statusEl.textContent = 'Review must be 1,500 characters or fewer.'; statusEl.className = 'review-status pending'; return; }
  if (!_selectedStars) { statusEl.textContent = 'Please select a star rating.';    statusEl.className = 'review-status pending'; return; }
  try {
    // reCAPTCHA Enterprise score check
    const rc = await getRecaptchaToken('submit_review');
    if (rc && rc.passed === false) {
      statusEl.textContent = 'Request blocked as suspicious. Please try again.';
      statusEl.className = 'review-status pending';
      return;
    }
    const profile = await getClientProfile(user.uid);
    await setDoc(doc(db, 'reviews', user.uid), {
      name:        profile?.name || user.displayName || user.email.split('@')[0],
      text,
      rating:      _selectedStars,
      status:      'pending',
      submittedAt: serverTimestamp(),
      uid:         user.uid,
    });
    document.getElementById('review-text').value = '';
    _selectedStars = 0;
    document.querySelectorAll('.star-btn').forEach(b => b.classList.remove('selected'));
    statusEl.textContent = 'Review submitted! It will appear once approved.';
    statusEl.className   = 'review-status pending';
  } catch (err) {
    console.error('Review submit error:', err);
    statusEl.textContent = 'Could not submit review. Please try again.';
    statusEl.className   = 'review-status pending';
  }
});

// ── Onboarding modal ──────────────────────────────────────────
// Closing it without saving means "later": remembered per account, in this browser tab only.
const PROFILE_FIELDS = ['name','planType','bodyType','weight','injuries','healthProblems','lastTraining','badExperience','goals'];
const profileLaterKey = (uid) => '_ic_profile_later_' + uid;
let _profileDone = false;

function showProfileButton(done) {
  _profileDone = done;
  const btn = document.getElementById('profile-btn');
  if (!btn) return;
  btn.hidden = false;
  btn.textContent = done ? 'Edit my profile' : 'Complete your profile';
  btn.classList.toggle('btn', !done);
}
window.openOnboardingModal = (uid) => {
  window._onboardingUid = uid;
  document.getElementById('onboardingOverlay').classList.add('open');
};
// "Complete your profile" / "Edit my profile" button on the checklist
window.openMyProfile = async () => {
  const uid = auth.currentUser?.uid;
  if (!uid) return;
  const profile = await getClientProfile(uid);
  PROFILE_FIELDS.forEach(f => { document.getElementById('ob-' + f).value = profile?.[f] || ''; });
  window.openOnboardingModal(uid);
};
window.closeOnboardingModal = () => {
  if (window._onboardingUid && !_profileDone) sessionStorage.setItem(profileLaterKey(window._onboardingUid), '1');
  document.getElementById('onboardingOverlay').classList.remove('open');
  document.getElementById('onboardingMsg').textContent = '';
};
window.saveOnboardingProfile = debounce(async () => {
  const uid = window._onboardingUid || auth.currentUser?.uid;
  if (!uid) return;
  const msg = document.getElementById('onboardingMsg');
  const profileData = {
    name:               document.getElementById('ob-name').value.trim(),
    planType:           document.getElementById('ob-planType').value,
    bodyType:           document.getElementById('ob-bodyType').value.trim(),
    weight:             document.getElementById('ob-weight').value,
    injuries:           document.getElementById('ob-injuries').value.trim(),
    healthProblems:     document.getElementById('ob-healthProblems').value.trim(),
    lastTraining:       document.getElementById('ob-lastTraining').value.trim(),
    badExperience:      document.getElementById('ob-badExperience').value.trim(),
    goals:              document.getElementById('ob-goals').value.trim(),
    onboardingComplete: true,
  };
  // Payload size guards — reject implausible or oversized values before writing
  if (profileData.name        && profileData.name.length        > 100)  { msg.textContent = 'Name must be 100 characters or fewer.';          msg.className = 'onboarding-msg error'; return; }
  if (profileData.bodyType    && profileData.bodyType.length    > 80)   { msg.textContent = 'Body type must be 80 characters or fewer.';       msg.className = 'onboarding-msg error'; return; }
  if (profileData.injuries    && profileData.injuries.length    > 300)  { msg.textContent = 'Injuries must be 300 characters or fewer.';       msg.className = 'onboarding-msg error'; return; }
  if (profileData.lastTraining && profileData.lastTraining.length > 100) { msg.textContent = 'Last training must be 100 characters or fewer.'; msg.className = 'onboarding-msg error'; return; }
  if (profileData.healthProblems && profileData.healthProblems.length > 1000) { msg.textContent = 'Health history must be 1,000 characters or fewer.'; msg.className = 'onboarding-msg error'; return; }
  if (profileData.badExperience  && profileData.badExperience.length  > 1000) { msg.textContent = 'Past experience must be 1,000 characters or fewer.'; msg.className = 'onboarding-msg error'; return; }
  if (profileData.goals          && profileData.goals.length          > 1000) { msg.textContent = 'Goals must be 1,000 characters or fewer.';           msg.className = 'onboarding-msg error'; return; }
  const _w = Number(profileData.weight);
  if (profileData.weight && (_w < 20 || _w > 500 || isNaN(_w))) { msg.textContent = 'Please enter a valid weight (20–500 kg).'; msg.className = 'onboarding-msg error'; return; }
  try {
    // reCAPTCHA Enterprise score check
    const rc = await getRecaptchaToken('onboarding');
    if (rc && rc.passed === false) {
      msg.textContent = 'Request blocked as suspicious. Please try again.';
      msg.className = 'onboarding-msg error';
      return;
    }
    const userRef = doc(db, 'users', uid);
    const snap    = await getDoc(userRef);
    if (snap.exists()) {
      await updateDoc(userRef, profileData);
    } else {
      await setDoc(userRef, { role: 'client', email: auth.currentUser?.email || '', createdAt: serverTimestamp(), ...profileData });
    }
    msg.textContent = _profileDone ? 'Profile updated.' : 'Profile saved! Welcome to IronClad.';
    msg.className   = 'onboarding-msg success';
    showProfileButton(true);
    setTimeout(() => window.closeOnboardingModal(), 1800);
  } catch (err) {
    console.error('Onboarding save error:', err);
    msg.textContent = 'Could not save profile. Please try again.';
    msg.className   = 'onboarding-msg error';
  }
});

// ── Auth state change ─────────────────────────────────────────
onAuthStateChanged(auth, async (user) => {
  const actions = document.getElementById('header-actions');

  if (user) {
    const profile = await getClientProfile(user.uid);
    const role    = profile?.role || 'client';

    // Update header — for admin show 'Admin', for clients show their name
    const displayName = role === 'admin'
      ? (profile?.name || 'Admin')
      : (profile?.name || user.email?.split('@')[0] || 'Member');
    const homeLink = role === 'admin' ? 'admin.html' : 'index.html#checklist';
    actions.innerHTML = `
      <a class="ic-link-btn" id="header-user-name" href="${homeLink}">${escapeHTML(displayName)}</a>
      <button class="btn" id="logoutBtn" onclick="window._auth.signOut()">Logout</button>
    `;
    const mobileLink = document.getElementById('mobile-nav-link');
    if (mobileLink) {
      mobileLink.href = homeLink;
      mobileLink.textContent = role === 'admin' ? 'Admin dashboard' : 'My checklist';
    }

    // Update mobile nav auth state
    const mobileAuth = document.getElementById('mobile-nav-auth');
    const mobileUser = document.getElementById('mobile-nav-user');
    const mobileUserName = document.getElementById('mobile-nav-user-name');
    if (mobileAuth) mobileAuth.style.display = 'none';
    if (mobileUser) mobileUser.style.display = 'flex';
    if (mobileUserName) mobileUserName.textContent = displayName;

    // Dashboard visibility
    const loading = document.getElementById('dashboard-loading');
    const gate    = document.getElementById('dashboard-gate');
    const content = document.getElementById('dashboard-content');
    if (loading) loading.style.display = 'none';

    if (role === 'admin') {
      window._adminProfile = { uid: user.uid, ...profile };
      window.dispatchEvent(new Event('ic:admin-login')); // admin.js: payments and meal plans
      if (gate)    gate.style.display    = 'none';
      if (content) content.style.display = 'block';
      if (content) {
        bindDashboardStats();
        checkNotifStatus(user.uid);
      }
    } else {
      if (gate) {
        gate.style.display = 'block';
        document.getElementById('dashboard-gate-text').textContent = 'This account does not have admin access.';
      }
      if (content) content.style.display = 'none';
      // Show payment listener for clients
      bindPaymentListener(user.uid);
    }

    // Checklist, workout history and the client's own meal plan
    document.querySelectorAll('.ic-client-only').forEach(el => el.classList.remove('ic-hidden'));
    refreshPaidContent();
    if (document.getElementById('history-tab-wrap')) loadWorkoutHistory(user.uid);

    // Review submission
    const revSection = document.getElementById('review-submit-section');
    if (revSection) revSection.style.display = 'block';

    // Load approved reviews
    loadApprovedReviews();

    // Close auth modal
    if (typeof closeAuthModal === 'function') closeAuthModal();

    // ── Login alert ───────────────────────────────────────────
    // Fires once per actual sign-in (not on every page load/tab focus).
    // Delivers: (1) in-app toast to the user, (2) push queue entry for the user,
    // (3) admin alert in notificationQueue (Cloud Function delivers email/push).
    const _alertKey = '_ic_alerted_' + user.uid;
    if (!sessionStorage.getItem(_alertKey)) {
      sessionStorage.setItem(_alertKey, '1');
      try {
        const _loginTime = new Date().toLocaleString('en-US', {
          month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
        });
        const _alertBody = `New login detected at ${_loginTime}.`;

        // 1. Immediate in-app toast
        if (typeof window.showInAppNotif === 'function') {
          window.showInAppNotif('🔐 New Login', _alertBody);
        }

        // 2. Push queue entry for the user
        await addDoc(collection(db, 'notificationQueue'), {
          targetUid: user.uid, senderUid: 'system',
          title: 'New Login to IronClad', body: _alertBody,
          sentAt: serverTimestamp(), status: 'pending', type: 'login-alert',
        });

        // 3. Admin alert — admin UID is stored in /config/admin
        const _adminSnap = await getDoc(doc(db, 'config', 'admin'));
        const _adminUid  = _adminSnap.exists() ? _adminSnap.data().uid : null;
        if (_adminUid && _adminUid !== user.uid) {
          const _uName = profile?.name || user.email?.split('@')[0] || 'Unknown';
          await addDoc(collection(db, 'notificationQueue'), {
            targetUid: _adminUid, senderUid: 'system',
            title: 'Client Login — IronClad',
            body: `${_uName} logged in at ${_loginTime}.`,
            sentAt: serverTimestamp(), status: 'pending', type: 'admin-login-alert',
          });
        }
      } catch (_alertErr) {
        // Non-fatal — never block the login flow over a notification error
        console.warn('Login alert error:', _alertErr);
      }
    }

    // Show onboarding for new sign-ups (profile exists but not yet complete)
    // On mobile, the Firestore write from createClientProfile can race with
    // onAuthStateChanged, so retry up to 3 times with a short delay.
    if (role === 'client') {
      const tryShowOnboarding = async (attempts = 0) => {
        const freshProfile = await getClientProfile(user.uid);
        if (freshProfile) showProfileButton(!!freshProfile.onboardingComplete);
        if (freshProfile && !freshProfile.onboardingComplete && !sessionStorage.getItem(profileLaterKey(user.uid))) {
          // Pre-fill any existing values
          PROFILE_FIELDS.forEach(f => {
            const el = document.getElementById('ob-' + f);
            if (el && freshProfile[f]) el.value = freshProfile[f];
          });
          setTimeout(() => window.openOnboardingModal(user.uid), 600);
        } else if (!freshProfile && attempts < 3) {
          // Profile not written yet — retry after a short delay
          setTimeout(() => tryShowOnboarding(attempts + 1), 800);
        }
      };
      tryShowOnboarding();
    }

  } else {
    // Logged out state
    window._adminProfile = null;
    window.dispatchEvent(new Event('ic:admin-logout'));
    // Never leave one person's answers in the form for the next person on this device
    document.getElementById('onboardingForm').reset();
    document.getElementById('onboardingOverlay').classList.remove('open');
    _profileDone = false;
    const profileBtn = document.getElementById('profile-btn');
    if (profileBtn) profileBtn.hidden = true;
    actions.innerHTML = `
      <button class="ic-link-btn" onclick="openAuthModal('login')">Login</button>
      <button class="btn" onclick="openAuthModal('signup')">Join now</button>
    `;

    // Restore mobile nav to show Join/Login
    const mobileAuth = document.getElementById('mobile-nav-auth');
    const mobileUser = document.getElementById('mobile-nav-user');
    if (mobileAuth) mobileAuth.style.display = 'flex';
    if (mobileUser) mobileUser.style.display = 'none';

    // Dashboard
    showDashboardGate();

    document.querySelectorAll('.ic-client-only').forEach(el => el.classList.add('ic-hidden'));

    // History / review sections hidden
    _historyCount = 0;
    document.getElementById('history-tbody')?.replaceChildren();
    const revSection = document.getElementById('review-submit-section');
    if (revSection) revSection.style.display = 'none';

    // Unsubscribe payment listener
    if (window._paymentUnsub) { window._paymentUnsub(); window._paymentUnsub = null; }
    _myPayment = null;
    _myStamps = [];
    _payLoaded = _stampsLoaded = false;
    refreshPaidContent();

    // Unsubscribe dashboard stat listeners
    if (window._dashUnsubs) { window._dashUnsubs.forEach(fn => fn()); window._dashUnsubs = []; }

    // Still show approved reviews to visitors
    loadApprovedReviews();
  }
});

// ── Wrong password limit (3 tries, then a 15-minute wait) ─────
// Counted in this browser tab only, so nobody's email is saved in the database.
// Firebase has its own limit on its servers, which can't be skipped.
const RATE_LIMIT_MAX      = 3;
const RATE_LIMIT_WINDOW   = 15 * 60 * 1000; // 15 minutes in ms

const triesKey = email => '_ic_tries_' + email.toLowerCase();

function getTries(email) {
  const tries = JSON.parse(sessionStorage.getItem(triesKey(email)) || 'null');
  return tries && Date.now() - tries.since < RATE_LIMIT_WINDOW ? tries : { count: 0, since: Date.now() };
}

function checkRateLimit(email) {
  const { count, since } = getTries(email);
  return { blocked: count >= RATE_LIMIT_MAX, remainingMs: since + RATE_LIMIT_WINDOW - Date.now() };
}

function recordFailedAttempt(email) {
  const count = getTries(email).count + 1;
  sessionStorage.setItem(triesKey(email), JSON.stringify({ count, since: Date.now() }));
  return count;
}

const clearRateLimit = email => sessionStorage.removeItem(triesKey(email));

function fmtLockout(ms) {
  const mins = Math.ceil(ms / 60000);
  return mins <= 1 ? 'about 1 minute' : `${mins} minutes`;
}

// ── Email login ───────────────────────────────────────────────
window.handleEmailLogin = async () => {
  const email    = document.getElementById('loginEmail').value.trim();
  const password = document.getElementById('loginPassword').value;
  const msg      = document.getElementById('loginMsg');
  msg.className  = 'auth-msg';
  msg.textContent = '';
  if (!email || !password) { showMsg(msg, 'Please fill in all fields.', 'error'); return; }
  try {
    // reCAPTCHA Enterprise score check — blocks bots before hitting Firebase Auth
    const rc = await getRecaptchaToken('login');
    if (rc && rc.passed === false) {
      showMsg(msg, 'Request blocked as suspicious. Please try again.', 'error');
      return;
    }
    // Rate limit check
    const limit = checkRateLimit(email);
    if (limit.blocked) {
      showMsg(msg, `Too many failed attempts. Try again in ${fmtLockout(limit.remainingMs)}.`, 'error');
      return;
    }
    await signInWithEmailAndPassword(auth, email, password);
    clearRateLimit(email); // Success — reset counter
    showMsg(msg, 'Logged in!', 'success');
  } catch (err) {
    // Only count credential failures toward the limit
    if (['auth/wrong-password','auth/invalid-credential','auth/user-not-found'].includes(err.code)) {
      const attempts = recordFailedAttempt(email);
      const remaining = RATE_LIMIT_MAX - attempts;
      const extra = remaining > 0
        ? ` ${remaining} attempt${remaining === 1 ? '' : 's'} remaining.`
        : ` Account locked for 15 minutes.`;
      showMsg(msg, friendlyError(err.code) + extra, 'error');
    } else {
      showMsg(msg, friendlyError(err.code), 'error');
    }
  }
};

// ── Email sign-up ─────────────────────────────────────────────
// ── Have I Been Pwned — k-anonymity password check ───────────
// The full password never leaves the browser. Only the first 5 chars
// of its SHA-1 hash are sent; HIBP returns all matching hash suffixes.
async function checkPasswordPwned(password) {
  try {
    const msgBuffer  = new TextEncoder().encode(password);
    const hashBuffer = await crypto.subtle.digest('SHA-1', msgBuffer);
    const hashHex    = Array.from(new Uint8Array(hashBuffer))
      .map(b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
    const prefix  = hashHex.slice(0, 5);
    const suffix  = hashHex.slice(5);
    const res     = await fetch(`https://api.pwnedpasswords.com/range/${prefix}`, {
      headers: { 'Add-Padding': 'true' }   // prevents traffic-analysis side-channel
    });
    if (!res.ok) return { pwned: false };  // fail open — don't block signup on API error
    const text    = await res.text();
    const match   = text.split('\r\n').find(line => line.startsWith(suffix));
    if (!match) return { pwned: false };
    const count = parseInt(match.split(':')[1], 10);
    return { pwned: true, count };
  } catch (_) {
    return { pwned: false };               // network error → fail open
  }
}

// ── Email sign-up ─────────────────────────────────────────────
window.handleEmailSignup = async () => {
  const email    = document.getElementById('signupEmail').value.trim();
  const password = document.getElementById('signupPassword').value;
  const msg      = document.getElementById('signupMsg');
  msg.className  = 'auth-msg';
  msg.textContent = '';
  if (!email || !password) { showMsg(msg, 'Please fill in all fields.', 'error'); return; }
  if (password.length < 8)  { showMsg(msg, 'Password must be at least 8 characters.', 'error'); return; }
  // reCAPTCHA Enterprise score check
  const rc = await getRecaptchaToken('signup');
  if (rc && rc.passed === false) {
    showMsg(msg, 'Request blocked as suspicious. Please try again.', 'error');
    return;
  }
  // HIBP breach check — warn and block if password is in a known breach
  showMsg(msg, 'Checking password security…', '');
  const hibp = await checkPasswordPwned(password);
  if (hibp.pwned) {
    const times = hibp.count.toLocaleString();
    showMsg(msg, `This password has appeared in ${times} data breach${hibp.count === 1 ? '' : 'es'}. Please choose a different password.`, 'error');
    return;
  }
  try {
    // Rate limit check (also guards against signup spam)
    const limit = checkRateLimit(email);
    if (limit.blocked) {
      showMsg(msg, `Too many attempts. Try again in ${fmtLockout(limit.remainingMs)}.`, 'error');
      return;
    }
    const cred = await createUserWithEmailAndPassword(auth, email, password);
    clearRateLimit(email);
    // Create a minimal profile — onboarding modal fills the rest
    await createClientProfile(cred.user.uid, { email });
    showMsg(msg, 'Account created! Setting up your profile…', 'success');
    // Profile write confirmed — open onboarding directly.
    // onAuthStateChanged may race the Firestore write so we trigger here.
    setTimeout(() => {
      if (typeof closeAuthModal === 'function') closeAuthModal();
      window.openOnboardingModal(cred.user.uid);
    }, 800);
  } catch (err) {
    if (['auth/email-already-in-use'].includes(err.code)) {
      const attempts = recordFailedAttempt(email);
      const remaining = RATE_LIMIT_MAX - attempts;
      const extra = remaining > 0 ? `` : ` Please wait 15 minutes.`;
      showMsg(msg, friendlyError(err.code) + extra, 'error');
    } else {
      showMsg(msg, friendlyError(err.code), 'error');
    }
  }
};

// ── Google sign-in ────────────────────────────────────────────
window.handleGoogleLogin = async () => {
  const loginMsg  = document.getElementById('loginMsg');
  const signupMsg = document.getElementById('signupMsg');
  const msgEl     = document.getElementById('loginForm').style.display !== 'none' ? loginMsg : signupMsg;
  try {
    const cred    = await signInWithPopup(auth, provider);
    const email   = cred.user.email || '';
    // Rate-limit Google sign-in on the resolved email, same as email/password login
    const limit = checkRateLimit(email);
    if (limit.blocked) {
      await auth.signOut(); // cancel the session — they are blocked
      showMsg(msgEl, `Too many failed attempts. Try again in ${fmtLockout(limit.remainingMs)}.`, 'error');
      return;
    }
    clearRateLimit(email); // successful auth — reset any prior fail counter
    const profile = await getClientProfile(cred.user.uid);
    if (!profile) {
      // First-time Google user — create minimal profile then open onboarding directly.
      // onAuthStateChanged may race the Firestore write, so we trigger here once confirmed.
      await createClientProfile(cred.user.uid, {
        name:  cred.user.displayName || '',
        email: cred.user.email       || '',
      });
      setTimeout(() => {
        if (typeof closeAuthModal === 'function') closeAuthModal();
        window.openOnboardingModal(cred.user.uid);
      }, 800);
    }
    // onAuthStateChanged handles header update, splits tracking, etc.
  } catch (err) {
    const isLogin = document.getElementById('loginForm').style.display !== 'none';
    // Count auth/popup-closed and credential errors toward the rate limit if we have an email
    const attemptedEmail = document.getElementById('loginEmail')?.value.trim()
                        || document.getElementById('signupEmail')?.value.trim()
                        || '';
    if (attemptedEmail && ['auth/wrong-password','auth/invalid-credential','auth/user-not-found'].includes(err.code)) {
      recordFailedAttempt(attemptedEmail);
    }
    showMsg(isLogin ? loginMsg : signupMsg, friendlyError(err.code), 'error');
  }
};

// ── Enter key submits active auth modal form ──────────────────
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  const overlay = document.getElementById('authOverlay');
  if (!overlay?.classList.contains('open')) return;
  const isLogin = document.getElementById('loginForm').style.display !== 'none';
  isLogin ? window.handleEmailLogin() : window.handleEmailSignup();
});

// ── Dashboard stats (admin only) ──────────────────────────────
// Track snapshot unsubscribers so they can be cleaned up on logout
window._dashUnsubs = [];

function bindDashboardStats() {
  const today = localISO();

  // Unsubscribe any previous listeners before re-binding
  window._dashUnsubs.forEach(fn => fn());
  window._dashUnsubs = [];

  // Active clients — load first so _clientCache is ready before snapshot callbacks fire
  getDocs(query(collection(db, 'users'), where('role', '==', 'client'))).then(snap => {
    // Always text, so one odd profile can't break the lists for everyone
    const text = value => (['string', 'number'].includes(typeof value) ? String(value) : '');
    window._clientCache = snap.docs.map(d => {
      const { name, email, planType, goals, weight } = d.data();
      return { uid: d.id, name: text(name), email: text(email), planType: text(planType), goals: text(goals), weight: text(weight) };
    });
    window.dispatchEvent(new Event('ic:clients-loaded'));
    const el = document.getElementById('stat-active-clients');
    if (el) el.textContent = snap.size;
    const upd = document.getElementById('dashboard-updated');
    if (upd) upd.textContent = 'Updated ' + new Date().toLocaleTimeString();

    // Bind live listeners AFTER client cache is ready so getName() works immediately
    bindWorkoutSnapshots(today);
  });
}

function bindWorkoutSnapshots(today) {
  // Completed workouts today — LIVE via onSnapshot
  const unsubCompleted = onSnapshot(
    query(
      collectionGroup(db, 'workoutHistory'),
      where('date',   '==', today),
      where('status', '==', 'completed')
    ),
    snap => {
      // Extract uid from doc path: users/{uid}/workoutHistory/{entry}
      window._completedCache = snap.docs.map(d => ({
        ...d.data(),
        uid: d.ref.parent.parent.id
      }));
      const el = document.getElementById('stat-completed-today');
      if (el) el.textContent = snap.size;
      const upd = document.getElementById('dashboard-updated');
      if (upd) upd.textContent = 'Updated ' + new Date().toLocaleTimeString();
    },
    err => console.error('Completed snapshot error:', err)
  );
  window._dashUnsubs.push(unsubCompleted);

  // Missed workouts today — LIVE via onSnapshot
  const unsubMissed = onSnapshot(
    query(
      collectionGroup(db, 'workoutHistory'),
      where('date',   '==', today),
      where('status', '==', 'missed')
    ),
    snap => {
      // Extract uid from doc path: users/{uid}/workoutHistory/{entry}
      window._missedCache = snap.docs.map(d => ({
        ...d.data(),
        uid: d.ref.parent.parent.id
      }));
      const el = document.getElementById('stat-missed-today');
      if (el) el.textContent = snap.size;
      const upd = document.getElementById('dashboard-updated');
      if (upd) upd.textContent = 'Updated ' + new Date().toLocaleTimeString();
    },
    err => console.error('Missed snapshot error:', err)
  );
  window._dashUnsubs.push(unsubMissed);

  // Reviews submitted (all, for admin read-only view) — LIVE via onSnapshot
  const unsubReviews = onSnapshot(
    collection(db, 'reviews'),
    snap => {
      window._reviewsCache = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      const el = document.getElementById('stat-feedback-today');
      if (el) el.textContent = snap.size;
      const upd = document.getElementById('dashboard-updated');
      if (upd) upd.textContent = 'Updated ' + new Date().toLocaleTimeString();
    },
    err => console.error('Reviews snapshot error:', err)
  );
  window._dashUnsubs.push(unsubReviews);
}  // end bindWorkoutSnapshots

function showDashboardGate() {
  const loading = document.getElementById('dashboard-loading');
  const gate    = document.getElementById('dashboard-gate');
  const content = document.getElementById('dashboard-content');
  if (loading) loading.style.display = 'none';
  if (gate) {
    gate.style.display = 'block';
    document.getElementById('dashboard-gate-text').textContent = 'Log in with your admin account to view the dashboard.';
  }
  if (content) content.style.display = 'none';
}

// ── Lynk payments (client side) ───────────────────────────────
// The Lynk link only opens the Lynk app. It carries no amount and Lynk sends
// nothing back to this site, so a payment moves through these steps:
//   initiated     client opened Lynk from the site
//   submitted     client says it is sent and gives their Lynk name or number
//   confirmed     admin found it in Lynk and confirmed it (admin.html);
//                 this pays for one month, then the client can renew
//   not_received  admin could not find it; the client can correct and resend
// With an official Lynk API or webhook, a Cloud Function could set 'confirmed'.
const PLAN_NAMES = { workout: 'Workout Plan', meal: 'Meal Plan', bundle: 'Full Bundle' };
window._paymentUnsub = null;
let _myPayment = null; // /payments/{uid}
let _myStamps  = [];   // /payments/{uid}/stamps, newest first
let _pay       = null; // payment open in the pop-up

function bindPaymentListener(uid) {
  if (window._paymentUnsub) window._paymentUnsub();
  _payLoaded = _stampsLoaded = false;
  const unsubs = [onSnapshot(doc(db, 'payments', uid), snap => {
    _myPayment = snap.exists() ? snap.data() : null;
    _payLoaded = true;
    refreshPaidContent();
    askForProfileIfPaid(uid);
  }, err => { console.warn('Payment status error:', err); _payLoaded = true; refreshPaidContent(); })];
  if (document.querySelector('.lynk-btn, #splits-grid')) {
    unsubs.push(onSnapshot(collection(db, 'payments', uid, 'stamps'), snap => {
      const time = s => s.createdAt?.toDate?.().getTime() ?? Infinity; // no time yet = just created
      _myStamps = snap.docs.map(d => d.data()).sort((a, b) => time(b) - time(a));
      _stampsLoaded = true;
      refreshPaidContent();
    }, err => { console.warn('Payment list error:', err); _stampsLoaded = true; refreshPaidContent(); }));
  }
  window._paymentUnsub = () => unsubs.forEach(fn => fn());
}

// When the paid time for a plan ends (ms). Infinity = marked paid by hand, 0 = not paid.
// Same check as hasPaid() in the database rules.
function planPaidUntil(plan, record = _myPayment) {
  if (record?.status !== 'paid') return 0;
  const byHand = record.paidUntil ? record.basePlan : record.plan;
  return Math.min(...window.PLAN_PARTS[plan].map(part =>
    window.PLAN_PARTS[byHand]?.includes(part) ? Infinity : (record.paidUntil?.[part]?.toMillis() ?? 0)));
}
window._planPaidUntil = planPaidUntil; // admin.js
const isPlanPaid = plan => planPaidUntil(plan) > Date.now();
const formatDay  = ms => new Date(ms).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

function renderPayButtons() {
  const isAdmin = !!window._adminProfile;
  Object.keys(PLAN_NAMES).forEach(plan => {
    const btn = document.querySelector(`.lynk-btn[onclick*="'${plan}'"]`);
    if (!btn) return;
    const note = btn.nextElementSibling;
    btn.dataset.label ??= btn.textContent;
    const last = _myStamps.find(s => s.plan === plan);
    let label = btn.dataset.label, text = 'Pay in the Lynk app';
    if (isAdmin) {
      label = '✓ Included';
      text = 'Admins have every plan without paying.';
    } else if (isPlanPaid(plan)) {
      const end = planPaidUntil(plan);
      label = end === Infinity ? '✓ Active' : '✓ Paid';
      text = end === Infinity ? 'You have this plan, with no end date.' : 'Paid until ' + formatDay(end) + '. You can renew after that.';
    } else if (last?.status === 'submitted') {
      label = 'Waiting for confirmation';
      text = 'We are checking your payment. You sent: ' + last.reference;
    } else if (last?.status === 'not_received') {
      label = 'Check your payment';
      text = 'We could not find this payment in Lynk. Check your details and send them again.';
    } else if (last?.status === 'confirmed' && last.paidUntil) {
      label = label.replace('Buy', 'Renew');
      text = 'Your last month ended ' + formatDay(last.paidUntil.toMillis()) + '. Pay in the Lynk app to renew.';
    }
    btn.textContent = label;
    btn.disabled = isAdmin || isPlanPaid(plan);
    note.textContent = text;
    note.classList.toggle('payment-badge', btn.disabled);
  });
}

// ── What a client's plan unlocks: checklist and own meal plan ─────
// The database rules are the real lock: it only sends exercises and personal
// meal plans to clients whose payment is confirmed. This shows the right message.
let _payLoaded = false, _stampsLoaded = false;
let _checklistFor = null; // whose checklist is open (null = locked)
let _historyCount = 0;

function refreshPaidContent() {
  renderPayButtons();
  refreshChecklist();
  refreshMealPlan();
}

function showChecklist(open) {
  document.getElementById('splits-gate').classList.toggle('ic-hidden', open);
  document.querySelectorAll('.ic-paid-only').forEach(el => el.classList.toggle('ic-hidden', !open));
  if (!open) {
    document.getElementById('splits-grid').replaceChildren();
    document.getElementById('history-log-form-wrap').style.display = 'none';
  }
  updateHistoryPanel();
}

// Past workouts stay visible after a month ends
function updateHistoryPanel() {
  const wrap = document.getElementById('history-tab-wrap');
  if (wrap) wrap.style.display = auth.currentUser && (_checklistFor || _historyCount) ? 'block' : 'none';
}

// buttons: [label, link or function]; the first one is the main button
function showChecklistGate(title, text, ...buttons) {
  const gate = document.getElementById('splits-gate');
  gate.querySelector('h3').textContent = title;
  gate.querySelector('p').textContent = text;
  gate.querySelector('.ic-gate-actions').replaceChildren(...buttons.map(([label, action], i) => {
    const btn = document.createElement(typeof action === 'string' ? 'a' : 'button');
    if (typeof action === 'string') btn.href = action; else btn.onclick = action;
    btn.className = i ? 'btn btn-dark-line' : 'btn';
    btn.textContent = label;
    return btn;
  }));
  showChecklist(false);
}

function explainLockedChecklist() {
  const pricing = 'programs.html#pricing';
  const mealPlan = isPlanPaid('meal') ? [['See my meal plan', 'health.html']] : [];
  const last = _myStamps.find(s => ['workout', 'bundle'].includes(s.plan) && s.status !== 'initiated');
  const ended = Math.max(0, _myPayment?.paidUntil?.workout?.toMillis() ?? 0);
  if (last?.status === 'submitted') {
    showChecklistGate("We're checking your payment",
      `Your checklist opens here as soon as we confirm your ${PLAN_NAMES[last.plan]} payment. You sent: ${last.reference}`,
      ['See my payment', pricing], ...mealPlan);
  } else if (last?.status === 'not_received') {
    showChecklistGate("We couldn't find your payment",
      `Check the details you sent for your ${PLAN_NAMES[last.plan]}, then send them again.`,
      ['Check my payment', pricing], ...mealPlan);
  } else if (ended) {
    showChecklistGate('Your month has ended',
      `Your last month ended ${formatDay(ended)}. Renew to open your checklist again.`,
      ['Renew', pricing], ...mealPlan);
  } else {
    showChecklistGate('Your checklist is locked',
      'It comes with the Workout Plan and the Full Bundle, and opens here once your payment is confirmed.',
      ['See plans', pricing], ...mealPlan);
  }
}

async function refreshChecklist() {
  if (!document.getElementById('splits-grid')) return;
  const uid = auth.currentUser?.uid;
  const open = uid && (window._adminProfile || isPlanPaid('workout'));
  if (open && _checklistFor === uid) return;
  _checklistFor = open ? uid : null;
  if (!uid) {
    showChecklistGate('Log in to see your checklist',
      'Clients get five training days each week, Monday to Friday, with every exercise, set and rep listed. Mark each day complete and watch your progress.',
      ['Login', () => openAuthModal('login')], ['Join now', () => openAuthModal('signup')]);
    return;
  }
  if (!open) {
    if (_payLoaded && _stampsLoaded) explainLockedChecklist();
    else showChecklistGate('Checking your plan…', '');
    return;
  }
  showChecklistGate('Loading your checklist…', '');
  try {
    const [own, general] = await Promise.all([uid, 'everyone'].map(id => getDoc(doc(db, 'workoutPlans', id))));
    if (_checklistFor !== uid) return; // logged out or locked meanwhile
    const days = (own.exists() ? own : general).data()?.days;
    if (!days && window._adminProfile) {
      showChecklistGate('No checklist is saved yet', 'Add it in the admin page. Clients who have paid will then see it here.', ['Open admin', 'admin.html']);
      return;
    }
    if (!days) {
      showChecklistGate('Your checklist is on its way', 'Nicholas is still setting it up. Check back soon.', ['Contact', 'contact.html']);
      return;
    }
    renderChecklist(days);
    showChecklist(true);
    await window.loadWeekTracking(uid);
  } catch (err) {
    console.error('Checklist load error:', err);
    if (_checklistFor !== uid) return;
    _checklistFor = null;
    showChecklistGate('Could not load your checklist', 'Check your connection, then refresh the page.', ['Refresh', () => location.reload()]);
  }
}

function renderChecklist(days) {
  document.getElementById('splits-grid').innerHTML = DAYS.map(day => {
    const name = day[0].toUpperCase() + day.slice(1);
    const { title = '', focus = '', exercises = [] } = days[day] || {};
    const rest = !exercises.length;
    // Ticks are saved by name. If a name is listed twice, the second one gets a number.
    const names = exercises.map((x, i) => {
      const before = exercises.slice(0, i).filter(y => y.name === x.name).length;
      return before ? `${x.name} (${before + 1})` : x.name;
    });
    return `
      <div class="ic-day${rest ? ' is-rest' : ''}" id="wcard-${day}" data-label="${escapeHTML(rest ? name : name + ' – ' + title)}">
        <div class="workout-status-bar" id="wbar-${day}"></div>
        <span class="ic-level">${rest ? 'Rest day' : escapeHTML(title)}</span>
        <h3>${name}</h3>
        <p class="ic-focus">${rest ? 'No training today. Recover and eat well.' : escapeHTML(focus)}</p>
        <ul>${exercises.map((x, i) => `<li><label><input type="checkbox" value="${escapeHTML(names[i])}" disabled><span>${escapeHTML(x.name)}</span><b>${escapeHTML(x.sets)}</b></label></li>`).join('')}</ul>
        <p class="ic-day-note" id="wnote-${day}" role="status"></p>
        <div class="workout-actions" id="wactions-${day}"></div>
      </div>`;
  }).join('');
}

async function askForProfileIfPaid(uid) {
  if (!Object.keys(PLAN_NAMES).some(isPlanPaid) || _myPayment.onboardingComplete || sessionStorage.getItem(profileLaterKey(uid))) return;
  const profile = await getClientProfile(uid);
  if (profile?.onboardingComplete) return; // already filled in
  const planSel = document.getElementById('ob-planType');
  if (planSel && _myPayment.plan) planSel.value = _myPayment.plan;
  window.openOnboardingModal(uid);
}

window.initLynkPayment = (plan) => {
  const user = auth.currentUser;
  if (!user) { openAuthModal('signup'); return; }
  // Continue this plan's unfinished payment, unless they switched currency before sending it
  const last = _myStamps.find(s => s.plan === plan);
  const resume = last && (['submitted', 'not_received'].includes(last.status)
    || (last.status === 'initiated' && last.currency === window.activeCurrency));
  _pay = resume
    ? { plan, uid: user.uid, currency: last.currency, stampId: last.stampId, saved: Promise.resolve() }
    : { plan, uid: user.uid, currency: window.activeCurrency, saved: null,
        stampId: crypto.randomUUID().replace(/-/g, '').slice(0, 16) + '-' + user.uid.slice(0, 4) };
  const price = window.PRICES[_pay.currency][plan] + ' ' + _pay.currency.toUpperCase();
  document.getElementById('pay-plan').textContent = PLAN_NAMES[plan];
  document.querySelectorAll('.pay-price').forEach(el => { el.textContent = price; });
  document.getElementById('pay-open').href = window.LYNK_LINKS[plan][_pay.currency];
  document.getElementById('pay-ref').value = (resume && last.reference) || '';
  const msg = document.getElementById('pay-msg');
  msg.textContent = '';
  msg.className = 'auth-msg';
  document.getElementById('pay-dialog').showModal();
};

// Records the payment once, however many times this is called
function savePaymentStart(pay) {
  pay.saved ??= setDoc(doc(db, 'payments', pay.uid, 'stamps', pay.stampId), {
    stampId:   pay.stampId,
    plan:      pay.plan,
    currency:  pay.currency,
    createdAt: serverTimestamp(),
    status:    'initiated',
    uid:       pay.uid,
  }).catch(err => { pay.saved = null; throw err; });
  return pay.saved;
}

document.getElementById('pay-open')?.addEventListener('click', () => {
  savePaymentStart(_pay).catch(err => console.warn('Payment start not saved yet:', err)); // tried again on "I've sent"
});

document.getElementById('pay-form')?.addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = document.getElementById('pay-sent');
  const msg = document.getElementById('pay-msg');
  const reference = document.getElementById('pay-ref').value.trim();
  if (reference.length < 2) { showMsg(msg, 'Enter your Lynk name or the transaction number.', 'error'); return; }
  btn.disabled = true;
  try {
    await savePaymentStart(_pay);
    await updateDoc(doc(db, 'payments', _pay.uid, 'stamps', _pay.stampId), {
      status: 'submitted', reference, submittedAt: serverTimestamp(),
    });
    showMsg(msg, 'Thank you. We will check for it in Lynk and confirm it on this page.', 'success');
  } catch (err) {
    console.error('Payment submit error:', err);
    showMsg(msg, 'Could not save that. Check your connection and try again.', 'error');
  } finally {
    btn.disabled = false;
  }
});

// ── Meal plan (health page) ───────────────────────────────────
// Everyone sees the general plan. A client with a paid Meal Plan sees their own
// one instead, if Nicholas has written it in admin.
const mealSections = document.querySelectorAll('.meal-day');
let _mealsFor = null;      // whose plan is on screen ('' = the general one)
let _generalMeals = null;

// Reads the plan written in health.html (also used by admin.js)
window.readMealDays = (page) => Object.fromEntries([...page.querySelectorAll('.meal-day')].map(section => [section.dataset.day, {
  meals: [...section.querySelectorAll('dl > div')].map(m => ({
    name: m.querySelector('dt').textContent.trim(), text: m.querySelector('dd').textContent.trim()
  })),
  subs: [...section.querySelectorAll('.meal-subs li')].map(li => li.textContent.trim())
}]));

// The plan saved in admin. Until one is saved, or if it can't be loaded, the one in health.html.
async function loadGeneralMeals() {
  const builtIn = window.readMealDays(document);
  try {
    const snap = await getDoc(doc(db, 'siteContent', 'mealPlan'));
    return { ...builtIn, ...(snap.exists() ? snap.data().days : {}) };
  } catch (err) {
    console.warn('Meal plan not loaded, showing the built-in one:', err);
    return builtIn;
  }
}

async function refreshMealPlan() {
  if (!mealSections.length) return;
  const uid = auth.currentUser?.uid;
  const mine = uid && !window._adminProfile && isPlanPaid('meal') ? uid : '';
  if (_mealsFor === mine) return;
  _mealsFor = mine;
  const general = await (_generalMeals ??= loadGeneralMeals());
  let own = null;
  if (mine) {
    try {
      const snap = await getDoc(doc(db, 'mealPlans', mine));
      own = snap.exists() ? snap.data().days : null;
    } catch (err) {
      console.warn('Own meal plan not loaded, showing the general one:', err);
    }
  }
  if (_mealsFor !== mine) return; // logged in or out meanwhile
  const days = { ...general, ...own };
  mealSections.forEach(section => {
    const day = days[section.dataset.day];
    section.querySelector('dl').innerHTML = day.meals.map(m =>
      `<div><dt>${escapeHTML(m.name)}</dt><dd>${escapeHTML(m.text)}</dd></div>`).join('');
    const subs = section.querySelector('.meal-subs');
    subs.classList.toggle('ic-hidden', !day.subs.length);
    subs.querySelector('ul').innerHTML = day.subs.map(s => `<li>${escapeHTML(s)}</li>`).join('');
  });
  document.getElementById('own-meal-note').classList.toggle('ic-hidden', !own);
  document.getElementById('own-meal-side').classList.toggle('ic-hidden', !own);
  document.getElementById('general-meal-side').classList.toggle('ic-hidden', !!own);
}
refreshMealPlan();

// ── Push notifications (FCM) ──────────────────────────────────
// Register the service worker once at startup (not inside the button click)
let _swReg = null;
if ('serviceWorker' in navigator && messaging) {
  navigator.serviceWorker.register('/firebase-messaging-sw.js')
    .then(reg => { _swReg = reg; })
    .catch(err => console.warn('SW registration failed:', err));
}

window.requestNotificationPermission = async () => {
  // Not supported in this browser
  if (!('Notification' in window)) {
    updateNotifBtn('error');
    alert('Push notifications are not supported in this browser.');
    return;
  }
  // FCM failed to initialise (likely SW missing or HTTP)
  if (!messaging) {
    updateNotifBtn('error');
    alert('Notifications unavailable — make sure the site is served over HTTPS and firebase-messaging-sw.js is deployed.');
    return;
  }
  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') { updateNotifBtn('denied'); return; }

    // Use the pre-registered SW if available, otherwise register now
    const swReg = _swReg || await navigator.serviceWorker.register('/firebase-messaging-sw.js');
    const token = await getToken(messaging, { vapidKey: VAPID_KEY, serviceWorkerRegistration: swReg });

    if (token && auth.currentUser) {
      await updateDoc(doc(db, 'users', auth.currentUser.uid), {
        fcmToken: token, notifEnabled: true, tokenUpdatedAt: serverTimestamp()
      });
      updateNotifBtn('enabled');
    } else {
      console.warn('FCM: no token returned');
      updateNotifBtn('error');
    }
  } catch (err) {
    console.error('FCM error:', err);
    updateNotifBtn('error');
    // Surface the error so it's not silent
    if (err.code === 'messaging/permission-blocked') {
      alert('Notifications are blocked. Please allow them in your browser settings and try again.');
    } else {
      alert('Could not enable notifications: ' + (err.message || err));
    }
  }
};

window.disableNotifications = async () => {
  if (!auth.currentUser) return;
  await updateDoc(doc(db, 'users', auth.currentUser.uid), { fcmToken: null, notifEnabled: false });
  updateNotifBtn('disabled');
};

if (messaging) {
  onMessage(messaging, (payload) => {
    const { title, body } = payload.notification || {};
    showInAppNotif(title || 'IronClad Fitness', body || '');
  });
}

window.showInAppNotif = (title, body) => {
  const toast = document.getElementById('fcm-toast');
  if (!toast) return;
  toast.innerHTML = `
    <div class="fcm-toast-inner">
      <strong>${escapeHTML(title)}</strong>
      <p>${escapeHTML(body)}</p>
      <button onclick="document.getElementById('fcm-toast').classList.remove('show')">&times;</button>
    </div>`;
  toast.classList.add('show');
  setTimeout(() => toast.classList.remove('show'), 6000);
};

async function checkNotifStatus(uid) {
  const profile = await getDoc(doc(db, 'users', uid));
  updateNotifBtn(profile.data()?.notifEnabled ? 'enabled' : 'disabled');
}

function updateNotifBtn(state) {
  const btn = document.getElementById('notif-toggle-btn');
  if (!btn) return;
  const states = {
    enabled:  { text: '🔔 Notifications On',    cls: 'notif-on'  },
    disabled: { text: '🔕 Enable Notifications', cls: 'notif-off' },
    denied:   { text: '🚫 Permission Denied',    cls: 'notif-off' },
    error:    { text: '⚠ Retry Notifications',  cls: 'notif-off' },
  };
  const s = states[state] || states.disabled;
  btn.textContent = s.text;
  btn.className   = `notif-btn ${s.cls}`;
  btn.onclick     = state === 'enabled'
    ? () => window.disableNotifications()
    : () => window.requestNotificationPermission();
}

window.sendPushToClient = async (targetUid, title, body) => {
  if (!auth.currentUser) return;
  await addDoc(collection(db, 'notificationQueue'), {
    targetUid, senderUid: auth.currentUser.uid, title, body,
    sentAt: serverTimestamp(), status: 'pending'
  });
};

// ── Dashboard detail panels ───────────────────────────────────
function renderDetailPanel(html) {
  const panel = document.getElementById('dashboard-detail');
  if (!panel) return;
  panel.innerHTML = html;
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// Delegated listener for dashboard action buttons — data-* attrs mean
// escapeHTML entity-encoding never corrupts JS function arguments.
document.addEventListener('click', (e) => {
  const btn = e.target.closest('[data-action="view-client-history"],[data-action="view-client-details"],[data-action="clear-workout-history"]');
  if (!btn) return;
  const { action, uid, name } = btn.dataset;
  if (action === 'view-client-history')   window.viewClientHistory(uid, name);
  if (action === 'view-client-details')   window.viewClientDetails(uid, name);
  if (action === 'clear-workout-history') window.clearWorkoutHistory(uid, name);
});

window.showClientList = (e) => {
  e.preventDefault();
  const clients = window._clientCache || [];
  if (!clients.length) { renderDetailPanel('<div class="detail-panel"><div class="empty">No clients yet.</div></div>'); return; }
  const rows = clients.map(c => {
    const safeName  = escapeHTML(c.name  || c.email?.split('@')[0] || 'No name yet');
    const safeEmail = escapeHTML(c.email || '—');
    const safePlan  = escapeHTML(c.planType || '—');
    const safeGoals = c.goals ? escapeHTML(c.goals.length > 50 ? c.goals.substring(0,50)+'…' : c.goals) : '—';
    const safeWeight = c.weight ? escapeHTML(String(c.weight)) + ' kg' : '—';
    // raw uid used in data-* (Firebase UIDs are alphanumeric — safe as attr values)
    return `
    <tr>
      <td><a href="#" data-action="view-client-history" data-uid="${c.uid}" data-name="${safeName}" style="color:var(--yellow);text-decoration:underline;cursor:pointer;">${safeName}</a></td>
      <td>${safeEmail}</td>
      <td>${safePlan}</td>
      <td>${safeGoals}</td>
      <td>${safeWeight}</td>
      <td><button data-action="view-client-details" data-uid="${c.uid}" data-name="${safeName}" style="background:rgba(212,175,55,0.15);color:var(--gold);border:1px solid rgba(212,175,55,0.35);border-radius:6px;padding:0.25rem 0.6rem;font-size:0.75rem;cursor:pointer;">Profile</button>
      <button data-action="clear-workout-history" data-uid="${c.uid}" data-name="${safeName}" style="background:rgba(255,107,107,0.15);color:#ff8a80;border:1px solid rgba(255,107,107,0.35);border-radius:6px;padding:0.25rem 0.6rem;font-size:0.75rem;cursor:pointer;letter-spacing:1px;">Clear</button></td>
    </tr>`;
  }).join('');
  renderDetailPanel(`
    <div class="detail-panel">
      <h4>All Active Clients — click a name to view their workout history</h4>
      <table>
        <thead><tr><th>Name</th><th>Email</th><th>Plan</th><th>Goals</th><th>Weight</th><th></th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`);
};

window.showCompletedList = async (e) => {
  e.preventDefault();
  const items   = window._completedCache || [];
  const clients = window._clientCache    || [];
  if (!items.length) { renderDetailPanel('<div class="detail-panel"><div class="empty">No completions logged today.</div></div>'); return; }
  const getName = async uid => {
    const c = clients.find(c => c.uid === uid);
    if (c) return c.name || c.email || uid;
    try {
      const snap = await getDoc(doc(db, 'users', uid));
      if (snap.exists()) return snap.data().name || snap.data().email || uid;
    } catch (_) {}
    return uid;
  };
  const rows = (await Promise.all(items.map(async w => `
    <tr>
      <td>${escapeHTML(await getName(w.uid))}</td>
      <td>${escapeHTML(w.dayLabel || '—')}</td>
      <td><span class="status-pill status-completed">Completed</span></td>
      <td>${escapeHTML(w.date || '—')}</td>
    </tr>`))).join('');
  renderDetailPanel(`
    <div class="detail-panel">
      <h4>Completed Workouts Today</h4>
      <table>
        <thead><tr><th>Client</th><th>Session</th><th>Status</th><th>Date</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`);
};

window.showMissedList = async (e) => {
  e.preventDefault();
  const items   = window._missedCache || [];
  const clients = window._clientCache || [];
  if (!items.length) { renderDetailPanel('<div class="detail-panel"><div class="empty">No missed workouts today.</div></div>'); return; }
  const getName = async uid => {
    const c = clients.find(c => c.uid === uid);
    if (c) return c.name || c.email || uid;
    try {
      const snap = await getDoc(doc(db, 'users', uid));
      if (snap.exists()) return snap.data().name || snap.data().email || uid;
    } catch (_) {}
    return uid;
  };
  const rows = (await Promise.all(items.map(async w => `
    <tr>
      <td>${escapeHTML(await getName(w.uid))}</td>
      <td>${escapeHTML(w.dayLabel || '—')}</td>
      <td><span class="status-pill status-missed">Missed</span></td>
      <td>${escapeHTML(w.date || '—')}</td>
    </tr>`))).join('');
  renderDetailPanel(`
    <div class="detail-panel">
      <h4>Missed Workouts Today</h4>
      <table>
        <thead><tr><th>Client</th><th>Session</th><th>Status</th><th>Date</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`);
};

window.showFeedbackList = (e) => {
  e.preventDefault();
  window.showReviewsList();
};

window.showReviewsList = async () => {
  const stars = n => '★'.repeat(n) + '☆'.repeat(5 - n);
  try {
    const snap = await getDocs(collection(db, 'reviews'));
    const reviewRows = snap.empty
      ? '<tr><td colspan="5" style="opacity:0.5;text-align:center;padding:1.5rem;">No reviews submitted yet.</td></tr>'
      : snap.docs.map(d => {
          const r = d.data();
          const statusColor = r.status === 'approved' ? '#6bffb8' : 'var(--yellow)';
          const date = r.submittedAt?.toDate?.()?.toLocaleDateString('en-US', {
            year: 'numeric', month: 'short', day: 'numeric'
          }) || '—';
          return `<tr>
            <td>${escapeHTML(r.name || '—')}</td>
            <td style="color:var(--yellow)">${stars(Math.min(5, Math.max(0, r.rating || 0)))}</td>
            <td>${escapeHTML(r.text || '—')}</td>
            <td>${escapeHTML(date)}</td>
            <td><span class="status-pill" style="background:${r.status === 'approved' ? 'rgba(107,255,184,0.15)' : 'rgba(212,175,55,0.15)'}; color:${statusColor};">${escapeHTML(r.status || 'pending')}</span></td>
          </tr>`;
        }).join('');

    renderDetailPanel(`
      <div class="detail-panel">
        <h4>All Reviews — approve or delete via Firebase console</h4>
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Rating</th>
              <th>Review</th>
              <th>Date</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>${reviewRows}</tbody>
        </table>
      </div>`);
  } catch(err) {
    console.error('Reviews load error:', err);
    renderDetailPanel('<div class="detail-panel"><div class="empty">Could not load reviews.</div></div>');
  }
};
