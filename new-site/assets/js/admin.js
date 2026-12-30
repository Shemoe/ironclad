/* IronClad Fitness — admin page: payments, meal plans and checklists.
   Loaded only by admin.html, after app.js (which handles login and the overview).
   The database rules decide who can read or change this data, not this file. */
import {
  collection, collectionGroup, deleteDoc, doc, getDoc, onSnapshot, runTransaction, serverTimestamp, setDoc
} from "https://www.gstatic.com/firebasejs/12.14.0/firebase-firestore.js";

const db = window._db;
const $ = id => document.getElementById(id);

// Builds an element. Text is always set as text, never as HTML.
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.startsWith('aria-') || key === 'for') node.setAttribute(key, value);
    else node[key] = value;
  }
  node.append(...children.filter(c => c != null));
  return node;
}

// ── Tabs ─────────────────────────────────────────────────────────
const tabs = [...document.querySelectorAll('.ic-tabs [role="tab"]')];
function showTab(tab) {
  tabs.forEach(t => {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    $(t.getAttribute('aria-controls')).classList.toggle('ic-hidden', !on);
  });
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => showTab(tab));
  tab.addEventListener('keydown', e => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    const next = tabs[(i + step + tabs.length) % tabs.length];
    showTab(next);
    next.focus();
  });
});

// ── Payments ─────────────────────────────────────────────────────
const PLANS = { workout: 'Workout Plan', meal: 'Meal Plan', bundle: 'Full Bundle' };
const STATUS = { initiated: 'Started, not sent', submitted: 'To check', confirmed: 'Confirmed', not_received: 'Not received' };
let stamps = null;      // every payment, newest first (null = still loading)
let paidRecords = [];   // /payments/{uid} documents
let filter = 'submitted';

const toTime = t => (t?.toDate?.() ?? t)?.getTime?.() ?? 0; // Firestore time or Date -> ms
const lastChange = s => Math.max(toTime(s.createdAt), toTime(s.submittedAt), toTime(s.confirmedAt));
const priceOf = s => window.PRICES[s.currency]?.[s.plan] ?? 'Unknown amount';
const formatDate = ms => ms
  ? new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  : 'Date not recorded';

function clientOf(uid) {
  const c = (window._clientCache || []).find(x => x.uid === uid);
  return { name: c?.name || c?.email || 'Client ' + uid.slice(0, 6), email: c?.email || '' };
}

const formatDay = ms => new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

// One payment covers one month: Jan 15 -> Feb 15, Jan 31 -> Feb 28
function monthAfter(ms) {
  const d = new Date(ms), dayOfMonth = d.getDate();
  d.setMonth(d.getMonth() + 1);
  if (d.getDate() !== dayOfMonth) d.setDate(0);
  return d;
}

// A plan given by an admin without a payment on the site. No end date.
const handMarkedPlan = p => (p.status === 'paid' && !p.paidUntil ? p.plan : p.basePlan) || null;

// The client's paid status, worked out from their confirmed payments
function paidRecord(basePlan, confirmed) {
  const paidUntil = { workout: null, meal: null };
  confirmed.forEach(({ plan, end }) => window.PLAN_PARTS[plan].forEach(part => {
    if (toTime(end) > toTime(paidUntil[part])) paidUntil[part] = end;
  }));
  const parts = Object.keys(paidUntil).filter(part =>
    toTime(paidUntil[part]) > Date.now() || window.PLAN_PARTS[basePlan]?.includes(part));
  const plan = parts.length === 2 ? 'bundle' : parts[0] || null;
  return { status: plan ? 'paid' : 'unpaid', plan, basePlan, paidUntil, updatedAt: serverTimestamp() };
}

const confirmedPayments = (uid, exceptId) => stamps
  .filter(s => s.uid === uid && s.id !== exceptId && s.status === 'confirmed' && s.paidUntil)
  .map(s => ({ plan: s.plan, end: s.paidUntil }));

// Changes one payment and the client's paid status together, so they can't disagree
async function setPaymentStatus(stamp, status) {
  const payRef = doc(db, 'payments', stamp.uid);
  const stampRef = doc(db, 'payments', stamp.uid, 'stamps', stamp.id);
  await runTransaction(db, async tx => {
    const confirmed = confirmedPayments(stamp.uid, stamp.id);
    const paySnap = await tx.get(payRef);
    const now = (await tx.get(stampRef)).data();
    if (now.status !== stamp.status) throw new Error('changed');

    if (status === 'confirmed') {
      const paidUntil = monthAfter(Date.now());
      confirmed.push({ plan: now.plan, end: paidUntil });
      tx.update(stampRef, { status, amount: priceOf(now), confirmedAt: serverTimestamp(), confirmedBy: window._adminProfile.uid, paidUntil });
    } else {
      tx.update(stampRef, { status, amount: null, confirmedAt: null, confirmedBy: null, paidUntil: null });
      if (now.status !== 'confirmed') return; // paid status not affected
    }
    tx.set(payRef, paidRecord(handMarkedPlan(paySnap.data() || {}), confirmed), { merge: true });
  });
}

// Opens a plan without a payment. Adds to what they already have, never takes anything away.
const giveAccess = (uid, plan) => runTransaction(db, async tx => {
  const ref = doc(db, 'payments', uid);
  const given = handMarkedPlan((await tx.get(ref)).data() || {});
  const parts = new Set([given, plan].flatMap(p => window.PLAN_PARTS[p] || []));
  tx.set(ref, paidRecord(parts.size === 2 ? 'bundle' : plan, confirmedPayments(uid)), { merge: true });
});

// Ends a plan given without a payment. Months they paid for on the site stay.
const endHandMarked = uid => setDoc(doc(db, 'payments', uid), paidRecord(null, confirmedPayments(uid)), { merge: true });

async function changePayment(question, save) {
  if (!confirm(question)) return;
  $('pay-error').textContent = '';
  $('pay-list').querySelectorAll('button').forEach(b => { b.disabled = true; });
  try {
    await save();
  } catch (err) {
    console.error('Payment update error:', err);
    $('pay-error').textContent = err.message === 'changed'
      ? 'This payment was just changed somewhere else. Check it again below.'
      : 'Could not save that change. Check your connection and try again.';
  }
  renderPayments();
}

function paymentRow(s) {
  const client = clientOf(s.uid);
  const amount = s.amount || priceOf(s);
  const button = (text, cls, status, question) => el('button', {
    className: 'ic-small-btn ' + cls, textContent: text, onclick: () => changePayment(question, () => setPaymentStatus(s, status))
  });
  const actions = el('div', { className: 'pay-actions' });
  if (s.legacy) {
    actions.append(el('button', { className: 'ic-small-btn', textContent: 'End access', onclick: () => changePayment(
      `End the ${PLANS[s.plan]} you gave ${client.name}? It closes for them right away, unless they also paid for this month on the site.`,
      () => endHandMarked(s.uid)) }));
  } else if (s.status === 'confirmed') {
    actions.append(button('Undo', '', s.reference ? 'submitted' : 'initiated',
      `Undo this confirmation? ${client.name}'s ${PLANS[s.plan]} will no longer show as paid.`));
  } else {
    actions.append(button('Confirm payment', 'btn-complete', 'confirmed',
      `Can you see ${amount} from ${client.name} in your Lynk app?\n\nPress OK only if the money has arrived. It pays for one month, until ${formatDay(monthAfter(Date.now()))}.`));
    if (s.status === 'submitted') {
      actions.append(button('Not received', 'btn-missed', 'not_received',
        `Tell ${client.name} you could not find this payment? They can correct their details and send them again.`));
    }
  }
  return el('article', { className: 'pay-row' },
    el('div', {}, el('strong', { textContent: client.name }), el('span', { textContent: client.email })),
    el('div', {}, el('strong', { textContent: s.legacy ? '' : amount }), el('span', { textContent: PLANS[s.plan] || s.plan })),
    el('div', {}, el('span', { textContent: s.legacy ? 'Given without a payment' : 'Lynk name or number' }),
      el('strong', { textContent: s.legacy ? '' : s.reference || 'Not given' })),
    el('div', {}, el('span', { className: 'pay-status is-' + s.status, textContent: STATUS[s.status] || s.status }),
      s.paidUntil ? el('strong', { textContent: (toTime(s.paidUntil) > Date.now() ? 'Paid until ' : 'Ended ') + formatDay(toTime(s.paidUntil)) }) : null,
      el('span', { textContent: s.legacy ? 'No end date' : formatDate(lastChange(s)) })),
    actions);
}

function renderPayments() {
  if (!stamps) return;
  const waiting = stamps.filter(s => s.status === 'submitted').length;
  $('pay-count').textContent = waiting;
  $('pay-count').setAttribute('aria-label', waiting + ' to check');
  $('pay-count').classList.toggle('ic-hidden', !waiting);

  // Access given without a payment has no payment entry of its own
  const legacy = paidRecords.filter(handMarkedPlan)
    .map(p => ({ uid: p.uid, plan: handMarkedPlan(p), status: 'confirmed', legacy: true }));
  const rows = [...stamps, ...legacy].filter(s => filter === 'all' || s.status === filter);
  const empty = {
    submitted: 'No payments to check right now.',
    confirmed: 'No confirmed payments yet.',
    all: 'No payments yet.'
  };
  $('pay-list').replaceChildren(...(rows.length
    ? rows.map(paymentRow)
    : [el('p', { className: 'pay-empty', textContent: empty[filter] })]));
}

function showPayments(which) {
  filter = which;
  document.querySelectorAll('[data-filter]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.filter === which)));
  renderPayments();
}
document.querySelectorAll('[data-filter]').forEach(btn => btn.addEventListener('click', () => showPayments(btn.dataset.filter)));

// Fills a client menu, keeping the current choice. first: the option above the clients
function fillClients(select, first, chosen = select.value) {
  const clients = (window._clientCache || []).map(c => ({ uid: c.uid, ...clientOf(c.uid) })).sort((a, b) => a.name.localeCompare(b.name));
  select.replaceChildren(el('option', { value: '', textContent: first }), el('optgroup', { label: 'Clients' }, ...clients.map(c =>
    el('option', { value: c.uid, textContent: c.email && c.email !== c.name ? `${c.name} (${c.email})` : c.name }))));
  select.value = clients.some(c => c.uid === chosen) ? chosen : '';
}

function giveMessage(text, type = '') {
  $('give-status').className = type;
  $('give-status').textContent = text;
}

$('give-form').addEventListener('submit', async e => {
  e.preventDefault();
  const uid = $('give-who').value;
  const plan = $('give-plan').value;
  const { name } = clientOf(uid);
  const given = handMarkedPlan(paidRecords.find(p => p.uid === uid) || {});
  if (window.PLAN_PARTS[plan].every(part => window.PLAN_PARTS[given]?.includes(part))) {
    giveMessage(`${name} already has the ${PLANS[given]} with no end date.`);
    return;
  }
  if (!confirm(`Give ${name} the ${PLANS[plan]} without a payment? It opens for them right away and has no end date.`)) return;
  $('give-save').disabled = true;
  giveMessage('Saving…');
  try {
    await giveAccess(uid, plan);
    $('give-who').value = '';
    giveMessage(`Done. ${name} now has the ${PLANS[plan]}.`, 'is-saved');
    showPayments('confirmed');
  } catch (err) {
    console.error('Give access error:', err);
    giveMessage('Could not save that. Check your connection and try again.', 'is-error');
  }
  $('give-save').disabled = false;
});

function watchPayments() {
  const failed = err => {
    console.error('Payments load error:', err);
    $('pay-list').replaceChildren(el('p', { className: 'pay-empty', textContent: err.code === 'permission-denied'
      ? 'The database is not letting this page read payments yet. The updated database rules need to be published first.'
      : 'Could not load payments. Refresh the page to try again.' }));
  };
  return [
    onSnapshot(collectionGroup(db, 'stamps'), snap => {
      stamps = snap.docs.map(d => ({ ...d.data(), id: d.id, uid: d.ref.parent.parent.id }))
        .sort((a, b) => lastChange(b) - lastChange(a));
      renderPayments();
    }, failed),
    onSnapshot(collection(db, 'payments'), snap => {
      paidRecords = snap.docs.map(d => ({ ...d.data(), uid: d.id }));
      renderPayments();
      editors.forEach(e => e.refresh());
    }, failed)
  ];
}

// ── Plan editors: meal plans and checklists ──────────────────────
// Each has one general plan and, for clients who need it, their own one.
// cfg.days: [key, name] of each day   cfg.general / cfg.clients: where they are saved
// cfg.loadGeneral(): { days, draft, missing }  (missing = nothing saved yet, draft = a starting point for it)
const copy = value => JSON.parse(JSON.stringify(value));

function planEditor(cfg) {
  const ui = name => $(`${cfg.id}-${name}`);
  let who = '';        // '' = the general plan, otherwise a client's uid
  let hasOwn = false;  // this client already has their own plan
  let general = null;  // { days, draft, missing }
  let saved = null;    // what is in use now
  let plan = null;     // what is being edited
  let day = cfg.firstDay;
  let turn = 0;        // ignores answers that arrive after switching client
  let busy = false;

  const isChanged = ([key]) => JSON.stringify(plan[key]) !== JSON.stringify(saved[key]);
  const changedDays = () => (plan ? cfg.days.filter(isChanged) : []);
  const place = () => (who ? doc(db, cfg.clients, who) : doc(db, ...cfg.general));
  const isPaid = () => window._planPaidUntil(cfg.part, paidRecords.find(p => p.uid === who) ?? null) > Date.now();

  function note() {
    if (!plan) return '';
    if (!who && general.missing) return general.draft
      ? `This ${cfg.what} isn't saved yet. Check it, then press Save changes.`
      : `No ${cfg.what} is saved yet. Fill it in, then press Save changes.`;
    if (!who) return cfg.generalNote;
    const { name } = clientOf(who);
    return (hasOwn
      ? `${name} has their own ${cfg.what}.`
      : `${name} uses the general ${cfg.what}. Change it here and save to give them their own. The general one stays the same.`)
      + (isPaid() ? '' : ' ' + cfg.unpaidNote);
  }

  // Save bar, notes and the dots on changed days
  function refresh(message = '', type = '') {
    const changed = changedDays();
    ui('save').disabled = ui('discard').disabled = busy || !changed.length;
    ui('who').disabled = busy;
    ui('reset').classList.toggle('ic-hidden', !hasOwn);
    ui('reset').disabled = busy;
    ui('note').textContent = note();
    ui('missing')?.classList.toggle('ic-hidden', !general?.missing); // warning above the tabs
    if (busy) return;
    ui('status').className = type;
    ui('status').textContent = message || (changed.length ? 'Not saved yet: ' + changed.map(([, name]) => name).join(', ') : '');
    ui('days').querySelectorAll('button').forEach((b, i) => b.classList.toggle('has-changes', !!plan && isChanged(cfg.days[i])));
  }

  function show(text) {
    ui('days').replaceChildren();
    ui('editor').replaceChildren(el('p', { className: 'pay-empty', textContent: text }));
  }

  async function open(uid) {
    const mine = ++turn;
    who = uid;
    hasOwn = false;
    saved = plan = null;
    show('Loading…');
    refresh();
    try {
      const loaded = uid && general ? general : await cfg.loadGeneral();
      const own = uid ? await getDoc(doc(db, cfg.clients, uid)) : null;
      if (mine !== turn) return;
      general = loaded;
      hasOwn = !!own?.exists();
      saved = copy(hasOwn ? { ...general.days, ...own.data().days } : general.days);
      plan = copy(hasOwn ? saved : general.draft || saved);
      render();
    } catch (err) {
      console.error(cfg.what + ' load error:', err);
      if (mine === turn) show(err.code === 'permission-denied'
        ? `The database is not letting this page read the ${cfg.what} yet. The updated database rules need to be published first.`
        : `Could not load the ${cfg.what}. Refresh the page to try again.`);
    }
  }

  // One list of rows (meals, substitutions or exercises) with its add button
  function rows(list, { what, blank, className = '', fields }) {
    const change = (i, label, text, disabled, action) => el('button', {
      type: 'button', textContent: text, disabled, title: label, 'aria-label': `${label}: ${what} ${i + 1}`,
      onclick: () => { action(); render(); }
    });
    const move = (from, to) => list.splice(to, 0, list.splice(from, 1)[0]);
    const nodes = list.map((item, i) => el('div', { className: 'edit-row ' + className },
      ...fields(item, value => { list[i] = value; }, i),
      el('div', { className: 'edit-buttons' },
        change(i, 'Move up', '↑', i === 0, () => move(i, i - 1)),
        change(i, 'Move down', '↓', i === list.length - 1, () => move(i, i + 1)),
        change(i, 'Remove', '×', false, () => list.splice(i, 1)))));
    return [...nodes, el('button', {
      type: 'button', className: 'ic-small-btn', textContent: '+ Add ' + what,
      onclick: e => {
        const position = [...ui('editor').querySelectorAll('.ic-small-btn')].indexOf(e.target);
        list.push(copy(blank));
        render();
        ui('editor').querySelectorAll('.ic-small-btn')[position].previousElementSibling.querySelector('input').focus();
      }
    })];
  }

  // A text box that writes straight into the plan being edited
  const box = (tag, props, write) => el(tag, { ...props, className: 'ic-field ' + props.className, oninput: e => { write(e.target.value); refresh(); } });

  function render() {
    ui('days').replaceChildren(...cfg.days.map(([key, name]) => el('button', {
      type: 'button', textContent: name, 'aria-pressed': String(key === day), onclick: () => { day = key; render(); }
    })));
    ui('editor').replaceChildren(...cfg.renderDay(plan[day], cfg.days.find(([key]) => key === day)[1], rows, box));
    refresh();
  }

  async function run(message, action, failed) {
    busy = true;
    refresh();
    ui('status').className = '';
    ui('status').textContent = message;
    try {
      const done = await action();
      busy = false;
      await done();
    } catch (err) {
      console.error(cfg.what + ' save error:', err);
      busy = false;
      refresh(failed + (err.code === 'permission-denied'
        ? ' The updated database rules need to be published first.'
        : ' Check your connection and try again.'), 'is-error');
    }
  }

  ui('save').addEventListener('click', () => {
    const { clean, problem, day: badDay } = cfg.tidy(plan);
    if (problem) {
      day = badDay;
      render();
      refresh(problem, 'is-error');
      return;
    }
    run('Saving…', async () => {
      await setDoc(place(), { days: clean, updatedAt: serverTimestamp(), updatedBy: window._adminProfile.uid });
      return () => {
        if (who) hasOwn = true;
        else general = { days: copy(clean) };
        saved = clean;
        plan = copy(clean);
        render();
        refresh(!who ? cfg.generalSaved
          : isPaid() ? `Saved. ${clientOf(who).name} now sees this ${cfg.what}.`
          : `Saved. ${clientOf(who).name} will see it once their payment is confirmed.`, 'is-saved');
      };
    }, 'Not saved.');
  });

  ui('discard').addEventListener('click', () => {
    if (!confirm('Discard all changes you have not saved?')) return;
    plan = copy(saved);
    render();
  });

  ui('reset').addEventListener('click', () => {
    const { name } = clientOf(who);
    if (!confirm(`Delete ${name}'s own ${cfg.what} and go back to the general one? This can't be undone.`)) return;
    run('Deleting…', async () => {
      await deleteDoc(place());
      return async () => { await open(who); refresh(`${name} is back on the general ${cfg.what}.`, 'is-saved'); };
    }, 'Not deleted.');
  });

  ui('who').addEventListener('change', () => {
    if (changedDays().length && !confirm('Discard the changes you have not saved?')) { ui('who').value = who; return; }
    open(ui('who').value);
  });

  return {
    refresh: () => refresh(ui('status').textContent, ui('status').className),
    hasChanges: () => changedDays().length > 0,
    open: () => open(''),
    listClients() {
      fillClients(ui('who'), cfg.generalLabel, who);
    },
    close() {
      turn++;
      who = '';
      general = saved = plan = null;
      hasOwn = busy = false;
      ui('who').replaceChildren(el('option', { value: '', textContent: cfg.generalLabel }));
      show('Loading…');
      refresh();
    }
  };
}

const mealEditor = planEditor({
  id: 'meal', what: 'meal plan', part: 'meal', general: ['siteContent', 'mealPlan'], clients: 'mealPlans',
  days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((name, i) => [String(i), name]),
  firstDay: String(new Date().getDay()),
  generalLabel: 'Everyone (Health page)',
  generalNote: 'Everyone sees this plan on the Health page, unless they have their own.',
  generalSaved: 'Saved. The Health page now shows this plan.',
  unpaidNote: "Their Meal Plan isn't paid right now, so they'll only see their own plan once a payment is confirmed.",
  // The plan written in health.html is the starting point until one is saved
  async loadGeneral() {
    const res = await fetch('health.html');
    if (!res.ok) throw new Error('health.html: ' + res.status);
    const builtIn = window.readMealDays(new DOMParser().parseFromString(await res.text(), 'text/html'));
    const snap = await getDoc(doc(db, 'siteContent', 'mealPlan'));
    return { days: { ...builtIn, ...(snap.exists() ? snap.data().days : {}) } };
  },
  renderDay: ({ meals, subs }, name, rows, box) => [
    el('h3', { textContent: name + ' meals' }),
    ...rows(meals, { what: 'meal', blank: { name: '', text: '' }, fields: (meal, set, i) => [
      box('input', { className: 'edit-name', value: meal.name, maxLength: 40, placeholder: 'Meal', 'aria-label': `Meal ${i + 1} name` }, v => { meal.name = v; }),
      box('textarea', { className: 'edit-text', value: meal.text, maxLength: 300, rows: 2, placeholder: 'What to eat', 'aria-label': `Meal ${i + 1} food` }, v => { meal.text = v; })
    ] }),
    el('h3', { textContent: 'Substitutions' }),
    ...rows(subs, { what: 'substitution', blank: '', className: 'is-sub', fields: (sub, set, i) => [
      box('input', { className: 'edit-text', value: sub, maxLength: 200, placeholder: 'e.g. Rice may be replaced with potatoes', 'aria-label': `Substitution ${i + 1}` }, set)
    ] })
  ],
  // Trims text and drops blank rows. Returns the first problem found, if any.
  tidy(plan) {
    const clean = {};
    for (const [key, name] of this.days) {
      const meals = plan[key].meals.map(m => ({ name: m.name.trim(), text: m.text.trim() })).filter(m => m.name || m.text);
      if (!meals.length) return { day: key, problem: `${name} needs at least one meal.` };
      if (meals.some(m => !m.name || !m.text)) return { day: key, problem: `Every ${name} meal needs a name and what to eat.` };
      clean[key] = { meals, subs: plan[key].subs.map(s => s.trim()).filter(Boolean) };
    }
    return { clean };
  }
});

const checkEditor = planEditor({
  id: 'check', what: 'checklist', part: 'workout', general: ['workoutPlans', 'everyone'], clients: 'workoutPlans',
  days: ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday'].map(name => [name.toLowerCase(), name]),
  firstDay: ['monday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'monday'][new Date().getDay()],
  generalLabel: 'Everyone with a paid Workout Plan',
  generalNote: 'Clients with a paid Workout Plan or Full Bundle see this checklist, unless they have their own.',
  generalSaved: 'Saved. Clients with a paid Workout Plan or Full Bundle now see this checklist.',
  unpaidNote: "Their Workout Plan isn't paid right now, so the checklist is locked for them until a payment is confirmed.",
  async loadGeneral() {
    const snap = await getDoc(doc(db, 'workoutPlans', 'everyone'));
    const blank = Object.fromEntries(this.days.map(([key]) => [key, { exercises: [], focus: '', title: '' }]));
    if (snap.exists()) return { days: { ...blank, ...snap.data().days } };
    return { days: blank, missing: true, draft: await starterChecklist() };
  },
  renderDay: (d, name, rows, box) => [
    el('h3', { textContent: name }),
    el('div', { className: 'edit-row is-head' },
      box('input', { className: 'edit-name', value: d.title, maxLength: 40, placeholder: 'e.g. Upper Body', 'aria-label': name + ' title' }, v => { d.title = v; }),
      box('input', { className: 'edit-text', value: d.focus, maxLength: 120, placeholder: 'e.g. 3 chest · 1 shoulder · 2 triceps', 'aria-label': name + ' focus' }, v => { d.focus = v; })),
    el('h3', { textContent: 'Exercises' }),
    d.exercises.length ? null : el('p', { textContent: 'No exercises: this shows as a rest day.' }),
    ...rows(d.exercises, { what: 'exercise', blank: { name: '', sets: '' }, className: 'is-exercise', fields: (x, set, i) => [
      box('input', { className: 'edit-text', value: x.name, maxLength: 80, placeholder: 'Exercise', 'aria-label': `Exercise ${i + 1} name` }, v => { x.name = v; }),
      box('input', { className: 'edit-name', value: x.sets, maxLength: 30, placeholder: 'e.g. 3×10', 'aria-label': `Exercise ${i + 1} sets and reps` }, v => { x.sets = v; })
    ] })
  ].filter(Boolean),
  tidy(plan) {
    const clean = {};
    for (const [key, name] of this.days) {
      const exercises = plan[key].exercises.map(x => ({ name: x.name.trim(), sets: x.sets.trim() })).filter(x => x.name || x.sets);
      const title = plan[key].title.trim();
      if (exercises.some(x => !x.name || !x.sets)) return { day: key, problem: `Every ${name} exercise needs a name and its sets and reps.` };
      if (exercises.length && !title) return { day: key, problem: `Give ${name} a title, like Upper Body.` };
      clean[key] = { exercises, focus: plan[key].focus.trim(), title };
    }
    if (!this.days.some(([key]) => clean[key].exercises.length)) return { day: 'monday', problem: 'Add at least one exercise first.' };
    return { clean };
  }
});

// First-time setup, only on the preview on Nicholas's computer: the exercises that
// used to be in index.html. The live site never has this file, because anyone could read it.
async function starterChecklist() {
  if (!['localhost', '127.0.0.1'].includes(location.hostname)) return null;
  const res = await fetch('checklist-starter.json');
  return res.ok ? (await res.json()).days : null;
}

const editors = [mealEditor, checkEditor];
$('check-missing-open').addEventListener('click', () => $('tab-checks').click());
window.addEventListener('beforeunload', e => { if (editors.some(x => x.hasChanges())) e.preventDefault(); });

// ── Start on admin login, clear everything on logout ─────────────
let stopWatching = null;
function start() {
  if (stopWatching || !window._adminProfile) return;
  const unsubs = watchPayments();
  fillClients($('give-who'), 'Choose a client');
  stopWatching = () => unsubs.forEach(fn => fn());
  editors.forEach(e => { e.listClients(); e.open(); });
}
window.addEventListener('ic:admin-login', start);
window.addEventListener('ic:clients-loaded', () => {
  renderPayments();
  fillClients($('give-who'), 'Choose a client');
  editors.forEach(e => { e.listClients(); e.refresh(); });
});
window.addEventListener('ic:admin-logout', () => {
  if (stopWatching) stopWatching();
  stopWatching = null;
  stamps = null;
  paidRecords = [];
  $('pay-list').replaceChildren(el('p', { textContent: 'Loading payments…' }));
  editors.forEach(e => e.close());
  $('pay-count').classList.add('ic-hidden');
  $('give-who').replaceChildren();
  $('give-access').open = false;
  giveMessage('');
});
start();
