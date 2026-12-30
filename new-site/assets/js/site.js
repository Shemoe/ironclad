/* IronClad Fitness — page behaviour (menu, sliders, pop-ups, prices, contact form).
   Login, checklist, reviews and the admin page live in app.js. */

// ── Login and profile pop-ups (added to every page) ──────────────
document.body.insertAdjacentHTML('beforeend', `
<div class="onboarding-overlay" id="onboardingOverlay">
  <div class="onboarding-modal" role="dialog" aria-modal="true" aria-label="Your Profile">
    <button class="onboarding-close" onclick="closeOnboardingModal()" aria-label="Close">&times;</button>
    <h2>Your Profile</h2>
    <p class="sub">Tell us about yourself so we can tailor your plan.</p>
    <form id="onboardingForm">
      <div class="form-row">
        <div>
          <label for="ob-name">Full Name</label>
          <input id="ob-name" type="text" placeholder="Your name" autocomplete="name" maxlength="100">
        </div>
        <div>
          <label for="ob-planType">Plan Type</label>
          <select id="ob-planType">
            <option value="">Select plan</option>
            <option value="workout">Workout Plan</option>
            <option value="meal">Meal Plan</option>
            <option value="bundle">Full Bundle</option>
          </select>
        </div>
      </div>
      <div class="form-row">
        <div>
          <label for="ob-bodyType">Body Type</label>
          <input id="ob-bodyType" type="text" placeholder="Ectomorph, mesomorph, endomorph" maxlength="80">
        </div>
        <div>
          <label for="ob-weight">Weight (kg)</label>
          <input id="ob-weight" type="number" placeholder="e.g. 75">
        </div>
      </div>
      <label for="ob-injuries">Injuries (if any)</label>
      <input id="ob-injuries" type="text" placeholder="List any injuries or none" maxlength="300">
      <label for="ob-healthProblems">Health History</label>
      <textarea id="ob-healthProblems" placeholder="Any health conditions we should know about?" maxlength="1000"></textarea>
      <label for="ob-lastTraining">Last Time You Trained</label>
      <input id="ob-lastTraining" type="text" placeholder="e.g. last week, 3 months ago" maxlength="100">
      <label for="ob-badExperience">Past Gym Experience</label>
      <textarea id="ob-badExperience" placeholder="Any bad experiences at the gym?" maxlength="1000"></textarea>
      <label for="ob-goals">Your Goals</label>
      <textarea id="ob-goals" placeholder="Fat loss, muscle gain, strength, conditioning, etc." maxlength="1000"></textarea>
      <button type="button" class="auth-submit" style="margin-top:1.25rem;" onclick="saveOnboardingProfile()">Save profile</button>
      <p class="onboarding-msg" id="onboardingMsg"></p>
    </form>
  </div>
</div>


<div class="auth-overlay" id="authOverlay">
  <div class="auth-modal" role="dialog" aria-modal="true" aria-labelledby="authModalTitle">
    <button class="auth-close" onclick="closeAuthModal()" aria-label="Close">&times;</button>
    <h2 id="authModalTitle">Welcome Back</h2>

    <div class="auth-tabs">
      <button class="auth-tab active" id="tabLogin" onclick="switchTab('login')">Login</button>
      <button class="auth-tab" id="tabSignup" onclick="switchTab('signup')">Sign Up</button>
    </div>

    <!-- Login form -->
    <div id="loginForm">
      <div class="auth-field">
        <label for="loginEmail">Email Address</label>
        <input type="email" id="loginEmail" placeholder="you@example.com" autocomplete="email">
      </div>
      <div class="auth-field">
        <label for="loginPassword">Password</label>
        <input type="password" id="loginPassword" placeholder="Your password" autocomplete="current-password">
      </div>
      <button class="auth-submit" onclick="handleEmailLogin()">Login</button>
      <div class="auth-divider">or</div>
      <button class="google-btn" onclick="handleGoogleLogin()">
        <svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg">
          <path fill="#FFC107" d="M43.6 20H24v8h11.3C33.6 32.6 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.8 1.1 7.9 3l5.7-5.7C34.1 6.5 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20c11 0 19.7-8 19.7-20 0-1.3-.1-2.7-.1-4z"/>
          <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.5 16 19 12 24 12c3 0 5.8 1.1 7.9 3l5.7-5.7C34.1 6.5 29.3 4 24 4 16.1 4 9.3 8.3 6.3 14.7z"/>
          <path fill="#4CAF50" d="M24 44c5.2 0 9.9-1.8 13.6-4.7l-6.3-5.2C29.4 35.7 26.8 36 24 36c-5.2 0-9.7-3.3-11.4-8l-6.5 5C9.5 39.8 16.3 44 24 44z"/>
          <path fill="#1976D2" d="M43.6 20H24v8h11.3c-.9 2.4-2.5 4.4-4.7 5.8l6.3 5.2C40.8 35.5 44 30.2 44 24c0-1.3-.1-2.7-.4-4z"/>
        </svg>
        Continue with Google
      </button>
      <p class="auth-msg" id="loginMsg"></p>
    </div>

    <!-- Sign Up form -->
    <div id="signupForm" style="display:none">
      <div class="auth-field">
        <label for="signupEmail">Email Address</label>
        <input type="email" id="signupEmail" placeholder="you@example.com" autocomplete="email">
      </div>
      <div class="auth-field">
        <label for="signupPassword">Create Password</label>
        <input type="password" id="signupPassword" placeholder="Min. 8 characters" autocomplete="new-password">
      </div>
      <button class="auth-submit" onclick="handleEmailSignup()">Create Account</button>
      <div class="auth-divider">or</div>
      <button class="google-btn" onclick="handleGoogleLogin()">
        <svg viewBox="0 0 48 48" xmlns="http://www.w3.org/2000/svg">
          <path fill="#FFC107" d="M43.6 20H24v8h11.3C33.6 32.6 29.3 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.8 1.1 7.9 3l5.7-5.7C34.1 6.5 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20c11 0 19.7-8 19.7-20 0-1.3-.1-2.7-.1-4z"/>
          <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.5 16 19 12 24 12c3 0 5.8 1.1 7.9 3l5.7-5.7C34.1 6.5 29.3 4 24 4 16.1 4 9.3 8.3 6.3 14.7z"/>
          <path fill="#4CAF50" d="M24 44c5.2 0 9.9-1.8 13.6-4.7l-6.3-5.2C29.4 35.7 26.8 36 24 36c-5.2 0-9.7-3.3-11.4-8l-6.5 5C9.5 39.8 16.3 44 24 44z"/>
          <path fill="#1976D2" d="M43.6 20H24v8h11.3c-.9 2.4-2.5 4.4-4.7 5.8l6.3 5.2C40.8 35.5 44 30.2 44 24c0-1.3-.1-2.7-.4-4z"/>
        </svg>
        Continue with Google
      </button>
      <p class="auth-msg" id="signupMsg"></p>
    </div>
  </div>
</div>
<div id="fcm-toast" role="status" aria-live="polite"></div>
`);

(function () {
  var $ = function (id) { return document.getElementById(id); };

  // ── Header and back-to-top button ──────────────────────────────
  var header = document.querySelector('.header-sticky');
  var backTop = $('back-top');
  function onScroll() {
    header.classList.toggle('sticky-bar', window.scrollY > 400);
    backTop.classList.toggle('show', window.scrollY > 400);
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  // ── Mobile menu ────────────────────────────────────────────────
  var menu = $('mobile-nav');
  var burger = $('hamburger-btn');
  function lockPage() {
    var open = menu.classList.contains('open') || document.querySelector('.auth-overlay.open, .onboarding-overlay.open');
    document.body.classList.toggle('ic-locked', !!open);
  }
  function setMenu(open) {
    menu.classList.toggle('open', open);
    burger.setAttribute('aria-expanded', String(open));
    lockPage();
    (open ? menu.querySelector('.ic-close') : burger).focus();
  }
  window.toggleMobileNav = function () { setMenu(!menu.classList.contains('open')); };
  window.closeMobileNav = function () { if (menu.classList.contains('open')) setMenu(false); };
  menu.addEventListener('click', function (e) { if (e.target.closest('a')) window.closeMobileNav(); });
  window.matchMedia('(min-width: 992px)').addEventListener('change', function (m) { if (m.matches) window.closeMobileNav(); });

  // Keep the page still behind any open pop-up
  new MutationObserver(lockPage).observe($('authOverlay'), { attributes: true, attributeFilter: ['class'] });
  new MutationObserver(lockPage).observe($('onboardingOverlay'), { attributes: true, attributeFilter: ['class'] });

  // ── Login pop-up ───────────────────────────────────────────────
  function clearAuthMsgs() {
    ['loginMsg', 'signupMsg'].forEach(function (id) { $(id).textContent = ''; $(id).className = 'auth-msg'; });
  }
  window.switchTab = function (tab) {
    var isLogin = tab === 'login';
    $('loginForm').style.display = isLogin ? 'block' : 'none';
    $('signupForm').style.display = isLogin ? 'none' : 'block';
    $('tabLogin').classList.toggle('active', isLogin);
    $('tabSignup').classList.toggle('active', !isLogin);
    $('authModalTitle').textContent = isLogin ? 'Welcome Back' : 'Create Account';
    clearAuthMsgs();
  };
  window.openAuthModal = function (tab) {
    tab = tab || 'login';
    window.closeMobileNav();
    $('authOverlay').classList.add('open');
    window.switchTab(tab);
    setTimeout(function () { $(tab === 'login' ? 'loginEmail' : 'signupEmail').focus(); }, 50);
  };
  window.closeAuthModal = function () {
    $('authOverlay').classList.remove('open');
    clearAuthMsgs();
  };
  $('authOverlay').addEventListener('click', function (e) { if (e.target === this) window.closeAuthModal(); });
  $('onboardingOverlay').addEventListener('click', function (e) {
    if (e.target === this && window.closeOnboardingModal) window.closeOnboardingModal();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    window.closeMobileNav();
    if ($('authOverlay').classList.contains('open')) window.closeAuthModal();
    if ($('onboardingOverlay').classList.contains('open') && window.closeOnboardingModal) window.closeOnboardingModal();
  });

  // ── Banner text on the home page ───────────────────────────────
  var slides = document.querySelectorAll('.ic-slides > .single-slider');
  if (slides.length > 1 && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    var current = 0;
    setInterval(function () {
      slides[current].classList.remove('is-active');
      current = (current + 1) % slides.length;
      slides[current].classList.add('is-active');
    }, 6000);
  }

  // ── Reviews: previous / next ───────────────────────────────────
  var reviews = $('reviews-grid');
  document.querySelectorAll('[data-review-step]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var width = reviews.clientWidth;
      var last = reviews.children.length - 1;
      var next = Math.round(reviews.scrollLeft / width) + Number(btn.dataset.reviewStep);
      if (next < 0) next = last;
      if (next > last) next = 0;
      reviews.scrollTo({ left: next * width, behavior: 'smooth' });
    });
  });

  // ── Gallery: tap a photo to enlarge it ─────────────────────────
  var photos = document.querySelectorAll('[data-photo]');
  if (photos.length) {
    var box = document.createElement('dialog');
    box.className = 'ic-lightbox';
    box.innerHTML = '<button class="ic-close" aria-label="Close photo">&times;</button><img alt="">';
    document.body.appendChild(box);
    box.addEventListener('click', function () { box.close(); });
    photos.forEach(function (p) {
      p.addEventListener('click', function () {
        box.querySelector('img').src = p.dataset.photo;
        box.querySelector('img').alt = p.getAttribute('aria-label') || '';
        box.showModal();
      });
    });
  }

  // ── Health page: open today's meals ────────────────────────────
  var today = document.querySelector('.meal-day[data-day="' + new Date().getDay() + '"]');
  if (today) {
    today.open = true;
    today.querySelector('summary').insertAdjacentHTML('beforeend', '<span class="today-tag">Today</span>');
  }

  // ── Contact forms: open the visitor's email app ────────────────
  var CONTACT_EMAIL = 'collashan@gmail.com';
  document.querySelectorAll('form[data-contact]').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = new FormData(form);
      var lines = [f.get('message'), '', 'Name: ' + f.get('name'), 'Email: ' + f.get('email')];
      if (f.get('phone')) lines.push('Phone: ' + f.get('phone'));
      if (f.get('program')) lines.push('Interested in: ' + f.get('program'));
      window.location.href = 'mailto:' + CONTACT_EMAIL
        + '?subject=' + encodeURIComponent(f.get('subject') || 'IronClad Fitness enquiry')
        + '&body=' + encodeURIComponent(lines.join('\r\n'));
      form.querySelector('.ic-form-note').textContent =
        'Your email app should now be open with the message ready to send. If nothing opened, write to ' + CONTACT_EMAIL + '.';
    });
  });
})();

// ── Prices and Lynk links (the checkout itself is in app.js) ─────────────────────────────────────
var PRICES = {
  usd: { workout: '$250',     meal: '$150',     bundle: '$350',     savings: 'Save $50 USD'  },
  jmd: { workout: 'J$38,500', meal: 'J$23,100', bundle: 'J$53,900', savings: 'Save J$7,700' }
};

// Plans are monthly. The bundle pays for both parts.
var PLAN_PARTS = { workout: ['workout'], meal: ['meal'], bundle: ['workout', 'meal'] };

var LYNK_LINKS = {
  workout: { usd: 'https://abr.ge/yoeyzz', jmd: 'https://abr.ge/yoeyzz' },
  meal:    { usd: 'https://abr.ge/yoeyzz', jmd: 'https://abr.ge/yoeyzz' },
  bundle:  { usd: 'https://abr.ge/yoeyzz', jmd: 'https://abr.ge/yoeyzz' }
};

var activeCurrency = 'usd'; // matches the prices shown when the page loads

window.setCurrency = function (currency) {
  activeCurrency = currency;
  ['usd', 'jmd'].forEach(function (c) {
    var btn = document.getElementById('btn-' + c);
    btn.classList.toggle('active', c === currency);
    btn.setAttribute('aria-pressed', String(c === currency));
  });
  ['workout', 'meal', 'bundle'].forEach(function (plan) {
    document.getElementById('price-' + plan).textContent = PRICES[currency][plan];
    document.getElementById('price-' + plan + '-label').textContent = currency.toUpperCase() + ' / month';
  });
  document.getElementById('price-savings').textContent = PRICES[currency].savings;
};

