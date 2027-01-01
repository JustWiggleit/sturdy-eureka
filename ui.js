/* ============================================================================
 * MYTHOS — browser UI (v1). Classic script. Renders engine state, handles
 * hotseat + vs-AI interaction. No game logic lives here — all rules calls
 * go through window.MYTHOS.
 * ========================================================================== */
(function () {
'use strict';
var E = window.MYTHOS, AI = window.MYTHOS_AI, DATA = window.MYTHOS_DATA;

var S = null;                 // engine state
var mode = 'hotseat';         // 'hotseat' | 'ai'
var aiIdx = 1;                // in ai mode, the AI's seat
var deckChoice = ['cult', 'board'];
var selHand = null;           // selected hand card uid
var targeting = null;         // {kind, uid, spec, extra}
var legalTargetSet = null;   // uids highlighted while targeting is live (round 5, bug 4)
var blockSel = null;          // blocker uid picked, awaiting attacker click
var discardMode = false;
var logOpen = false;
var flipped = {};             // uid -> true: card is showing its back (persists across re-renders)
var detailZone = 'hand';      // zone the detail modal was opened with (round 7, bug D1: Flip re-opens the modal, and the action buttons depend on the zone)

/* v2 pre-game config */
var REPORT_EMAIL = 'trollsquadproductions+technicalissues@gmail.com';
// Membership checkout is Gumroad (decided Dec 9, 2026 — Wix Pricing Plans
// are not used), so "Get membership" in the login window goes to the
// Gumroad store, where the three membership products live.
var MEMBERSHIP_URL = 'https://trollsquad.gumroad.com/';
var isGuest = false;
var matchRecorded = false; // set when the finished match is sent to the member API (once per match)
var gameoverDismissed = false; // round 15: the end screen is an overlay — set when the player taps "View final board" so refresh() does not re-show it

/* Report an issue: opens a visible in-app modal with diagnostics, instead
   of navigating straight to mailto: — on devices with no mail app that
   navigation silently does nothing, so the menu's Report button looked
   dead. The modal offers "Open email app" (mailto:) and "Copy diagnostics". */
var reportMailto = '';
function reportIssue(context) {
  var errs = (window.__mythosErrors || []).join(' | ') || 'none captured';
  var body = 'What happened:\n\n\n--- diagnostics ---\n' +
    'context: ' + (context || 'manual report') + '\n' +
    'errors: ' + errs + '\n' +
    'url: ' + location.href + '\n' +
    'time: ' + new Date().toISOString() + '\n' +
    'browser: ' + navigator.userAgent;
  reportMailto = 'mailto:' + REPORT_EMAIL +
    '?subject=' + encodeURIComponent('MYTHOS issue report') +
    '&body=' + encodeURIComponent(body);
  var b = el('report-body');
  if (b) b.textContent = body;
  var c = el('report-copy');
  if (c) c.textContent = '⧉ Copy diagnostics';
  var r = el('report-modal');
  if (r) { r.style.display = 'flex'; return; }
  // Defensive fallback: if the modal markup is missing (e.g. a stale
  // cached page served with this script), fall back to the mail app
  // rather than silently doing nothing.
  if (reportMailto) location.href = reportMailto;
}
function closeReportModal() { var r = el('report-modal'); if (r) r.style.display = 'none'; }
function hideLoader() {
  var l = el('loader'); if (l) l.style.display = 'none';
  var s = el('start-screen'); if (s) s.style.display = 'block';
}

/* ---------------- opening sequence ----------------
 * Four beats: MYTHOS presents → loading → Troll Squad → menu.
 * Every beat is skippable with a tap / click / keypress. The loader's
 * error trap is untouched: if boot never runs, the opening never starts. */
var OPENING_TIPS = [
  'Each player starts at 40 sanity — it is your life and your currency.',
  'Win by breaking the enemy to 0 sanity, completing 3 rituals, or decking them out.',
  'Upkeep: pay each abomination or it goes feral and eats your sanity.',
  'Double-click any card image to zoom it.',
  'Characters never attack but can block. At 0 personal sanity they burn out.',
  'Rituals need a ritual site plus a burned-out character sacrificed.'
];
var openingBeat = null;        // 'presents' | 'loading' | 'troll' | null
var openingTimers = [];
var openingLoadDone = false;

function openingLater(fn, ms) { openingTimers.push(setTimeout(fn, ms)); }
function openingClearTimers() { openingTimers.forEach(clearTimeout); openingTimers = []; }
function reduceMotionOn() {
  try { return localStorage.getItem('mythos_reduce_motion') === '1'; } catch (e) { return false; }
}

function runOpening() {
  openingClearTimers();
  openingLoadDone = false;
  var o = el('opening');
  o.classList.remove('opening-fade');
  o.style.display = 'flex';
  el('start-screen').style.display = 'none';
  el('game-screen').style.display = 'none';
  showMenuPanel('menu-main');
  showOpeningBeat('presents');
  openingLater(function () { if (openingBeat === 'presents') showOpeningBeat('loading'); },
    reduceMotionOn() ? 600 : 3200);
  // Watchdog: the opening must never strand the user. If any beat is still
  // showing 12s after the opening started (slow checks, throttled timers,
  // a timer cleared by a stray event), finish to the menu. Normal flow
  // reaches the menu in ~10s, so this only fires on a genuine stall.
  openingLater(function () { if (openingBeat) finishOpening(); }, 12000);
}

function showOpeningBeat(beat) {
  openingBeat = beat;
  ['beat-presents', 'beat-loading', 'beat-troll'].forEach(function (id) {
    el(id).style.display = id === 'beat-' + beat ? 'flex' : 'none';
  });
  if (beat === 'loading') runLoadingBeat();
  // Troll beat: auto-advance like the presents beat, so a user who never
  // taps/clicks/presses a key can't get stranded on the Troll Squad card.
  // The "Press to continue" hint on the beat is the visible cue.
  if (beat === 'troll') openingLater(function () { if (openingBeat === 'troll') finishOpening(); },
    reduceMotionOn() ? 600 : 3000);
}

function advanceOpening() {
  if (!openingBeat) return;
  if (openingBeat === 'presents') {
    openingClearTimers();
    showOpeningBeat('loading');
  } else if (openingBeat === 'loading') {
    // A tap means "skip" even before the checks finish — the checks are
    // cosmetic progress, never a gate on advancing.
    openingClearTimers();
    showOpeningBeat('troll');
  } else if (openingBeat === 'troll') {
    finishOpening();
  }
}

function finishOpening() {
  openingClearTimers();
  openingBeat = null;
  var o = el('opening');
  el('start-screen').style.display = 'block';
  o.classList.add('opening-fade');
  openingLater(function () {
    o.style.display = 'none';
    o.classList.remove('opening-fade');
  }, reduceMotionOn() ? 0 : 500);
  maybeOpenPendingClaim();
}

function runLoadingBeat() {
  var word = el('loading-word');
  var fill = el('loadbar-fill');
  var step = el('load-step');
  var tip = el('load-tip');
  var cont = el('load-continue');
  openingLoadDone = false;
  cont.style.display = 'none';
  fill.style.width = '0%';
  step.textContent = 'Loading…';
  // Backstop: advance out of the loading beat 6s after it starts, whatever
  // the readiness checks are doing. The 2600ms-after-Ready fast path below
  // still fires first on a normal load; this only matters when a check
  // stalls or its timer is lost on a cold load — the loading beat must
  // advance to the troll card either way.
  openingLater(function () { if (openingBeat === 'loading') showOpeningBeat('troll'); }, 6000);
  // Letter-by-letter MYTHOS (instant when reduce motion is on).
  var letters = 'MYTHOS';
  if (reduceMotionOn()) { word.textContent = letters; }
  else {
    (function typeLetter(n) {
      if (openingBeat !== 'loading') return;
      word.textContent = letters.slice(0, n);
      if (n < letters.length) openingLater(function () { typeLetter(n + 1); }, 90);
    })(1);
  }
  // Honest progress: each step is a real readiness check, in order.
  var checks = [
    { label: 'Loading cards…', ok: function () { return !!(window.MYTHOS_DATA && DATA.cards && DATA.cards.length); } },
    { label: 'Loading decks…', ok: function () { return !!(DATA.decks && DATA.decks.cult && DATA.decks.board); } },
    { label: 'Connecting…', ok: function () { return !!window.MYTHOS_FIREBASE; } },
    { label: 'Ready.', ok: function () { return true; } }
  ];
  var ci = 0;
  (function runCheck() {
    if (openingBeat !== 'loading') return;
    var c = checks[ci];
    step.textContent = c.ok() ? c.label : c.label + ' (failed — continuing offline)';
    fill.style.width = Math.round(((ci + 1) / checks.length) * 100) + '%';
    ci++;
    if (ci < checks.length) openingLater(runCheck, 260);
    else {
      openingLoadDone = true;
      cont.style.display = 'block';
      // Linger a little longer on Ready so the loading screen is actually
      // seen, then advance to the Troll Squad card. "Press to continue"
      // still advances early — the tap clears this timer
      // (openingClearTimers in advanceOpening).
      openingLater(function () { if (openingBeat === 'loading') showOpeningBeat('troll'); }, 2600);
    }
  })();
  // Rotating gameplay tips while the bar runs.
  var ti = 0;
  (function rotateTip() {
    if (openingBeat !== 'loading') return;
    tip.textContent = OPENING_TIPS[ti % OPENING_TIPS.length];
    ti++;
    openingLater(rotateTip, 1800);
  })();
}

function el(id) { return document.getElementById(id); }
function esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;'); }
function Dd(uid) { return cardDef(S.inst[uid].def); }
function cardDef(id) {
  for (var i = 0; i < DATA.cards.length; i++) if (DATA.cards[i].id === id) return DATA.cards[i];
  return null;
}
function imgFor(uid) { var it = S.inst[uid]; return DATA.imgDir + '/' + (it.img || cardDef(it.def).img); }
function imgForDef(id) { return DATA.imgDir + '/' + cardDef(id).img; }
function cname(uid) { var d = Dd(uid); return d.name; }

/* ---------------- boot ---------------- */
function boot() {
  renderStart();
  loadSettings();
  // Play flow: mode first, then deck pick (deck buttons start the match).
  el('start-hotseat').onclick = function () { pickDeckFor('hotseat', false); };
  el('start-ai').onclick = function () { pickDeckFor('ai', false); };
  el('start-guest').onclick = function () { pickDeckFor('ai', true); };
  el('start-login').onclick = function () { openAuthModal(); };
  el('start-report').onclick = function () { reportIssue('start screen'); };
  // Traditional menu
  el('menu-play').onclick = function () { showMenuPanel('menu-mode'); };
  el('menu-collection').onclick = function () { showMenuPanel('menu-collection-panel'); refreshCollectionPanel(); };
  el('menu-howto').onclick = function () { showMenuPanel('menu-howto-panel'); };
  el('menu-settings').onclick = function () { showMenuPanel('menu-settings-panel'); };
  el('menu-replay').onclick = function () { runOpening(); };
  var backs = document.querySelectorAll('.menu-back');
  for (var i = 0; i < backs.length; i++) {
    (function (b) { b.onclick = function () { showMenuPanel(b.getAttribute('data-back')); }; })(backs[i]);
  }
  // Deck pick
  wireDeckPick(el('deck-pick-a'), 'cult');
  wireDeckPick(el('deck-pick-b'), 'board');
  // Turn header (round 5, bug 7): the topbar is a static element now, so
  // its buttons are bound ONCE here, not re-bound on every render.
  // Menu/Restart skip the native confirm(): confirm() auto-dismisses as
  // "no" in automated browsers, which made the in-game Menu look dead
  // (round 5, bug 2); the end-screen Menu already skips it (round 3).
  // Restart still asks first — via the in-app #popup modal
  // (confirmRestart, round 14), not native confirm().
  el('btn-log').onclick = function () { logOpen = !logOpen; el('log').style.display = logOpen ? 'block' : 'none'; };
  // Round 15: pile inspection — deck / discard counters open a modal.
  // Delegated on #game-screen: the piles are re-rendered on every refresh,
  // so a direct binding would not survive. The foe's piles are in the foe
  // header, the viewing player's in the hand HUD; both carry the same
  // classes, and the zone decides whose pile it is.
  el('game-screen').addEventListener('click', function (e) {
    if (!S) return;
    var t = e.target && e.target.closest ? e.target.closest('.deckpile, .discardpile') : null;
    if (!t) return;
    var foe = !!t.closest('.pzone.foe');
    var pi = foe ? 1 - meIndex() : meIndex();
    showPile(pi, t.classList.contains('deckpile') ? 'deck' : 'discard');
  });
  el('pile-close').onclick = closePileModal;
  el('pile-modal').addEventListener('click', function (e) {
    if (e.target === el('pile-modal')) closePileModal();
  });
  // Round 15: re-show the end-screen overlay after "View final board"
  // dismissed it (gameoverDismissed is cleared so renderGameOver re-renders).
  el('btn-result').onclick = function () { gameoverDismissed = false; renderGameOver(); };
  el('btn-restart').onclick = function () { confirmRestart(); };
  el('btn-menu').onclick = function () { quitToMenu(true); };
  el('btn-next').onclick = onNextPhase;
  // Settings toggles
  el('setting-sound').onchange = function () { saveSettings(); };
  el('setting-motion').onchange = function () { saveSettings(); applySettings(); };
  // Opening sequence: skip button, tap/click/keypress to advance.
  el('opening-skip').onclick = function (e) { e.stopPropagation(); finishOpening(); };
  el('opening').addEventListener('click', function () { advanceOpening(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Tab' || !openingBeat) return;
    advanceOpening();
  });
  var lr = el('loader-report');
  if (lr) lr.onclick = function () { reportIssue('loader error'); };
  // report modal wiring
  el('report-close').onclick = closeReportModal;
  el('report-mail').onclick = function () { if (reportMailto) location.href = reportMailto; };
  el('report-copy').onclick = function () {
    var t = el('report-body').textContent;
    function done(ok) { el('report-copy').textContent = ok ? 'Copied ✓' : 'Copy failed — select the text above'; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(t).then(function () { done(true); }, function () { done(false); });
    } else done(false);
  };
  // auth modal wiring (email-link only — no password field, no signup toggle)
  el('auth-close').onclick = closeAuthModal;
  el('auth-submit').onclick = submitAuth;
  el('auth-guest').onclick = function (e) { e.preventDefault(); closeAuthModal(); };
  el('auth-close-link').onclick = function (e) { e.preventDefault(); closeAuthModal(); };
  el('auth-email').onkeydown = function (e) { if (e.key === 'Enter') submitAuth(); };
  el('auth-change-email').onclick = function (e) {
    e.preventDefault();
    authState = 'form';
    el('auth-email').value = '';
    authErr('');
    syncAuthModal();
    el('auth-email').focus();
  };
  el('auth-signout').onclick = function (e) { e.preventDefault(); signOutFromModal(); };
  // Nexus ID hub option (additional to email-link, which is untouched):
  // sends the player to mythoshub.org and back with a one-time token.
  var nexusBtn = el('auth-nexus');
  if (nexusBtn) nexusBtn.onclick = function (e) { e.preventDefault(); signInWithNexusId(); };
  // Backdrop click + Escape close the login window (the window itself is
  // the .modal child; a click on the overlay around it dismisses).
  el('auth-modal').addEventListener('click', function (e) {
    if (e.target === el('auth-modal')) closeAuthModal();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && authIsOpen()) closeAuthModal();
  });
  // pop-up wiring
  el('popup-info').onclick = togglePopupInfo;
  captureClaimCodeFromUrl();
  if (window.MYTHOS_FIREBASE) {
    window.MYTHOS_FIREBASE.onReady(function () {
      refreshMemberBadge();
      if (getPendingClaimCode() && !openingBeat && !S) maybeOpenPendingClaim();
    });
  }
  // Email-link sign-in opened in another browser: the email was not
  // stored there, so ask for it to finish signing in.
  if (window.MYTHOS_FIREBASE && window.MYTHOS_FIREBASE.isSignInLink && window.MYTHOS_FIREBASE.isSignInLink() && window.MYTHOS_FIREBASE.needsEmailForLink()) {
    openAuthModal(true);
  }
  // Nexus ID: redeem a returning ?nexus_token= once (the client strips
  // it from the URL and caches the member — no polling, page views after
  // this cost zero network calls). Guarded: if the client script ever
  // fails to load, the email-link flow above still works on its own.
  initNexusId();
  hideLoader();
  runOpening();
}
/* Quit to the main menu without replaying the opening (unlike Restart,
   which reloads the page). Safe mid-match: nulling S stops refresh(),
   maybeAI() and aiStep() via their !S guards, and the draw queue is
   drained so no pending draw/AI timer can act on the abandoned match.
   Starting a new match from the menu rebuilds S fully in newMatch(). */
function quitToMenu(skipConfirm) {
  if (!skipConfirm && !confirm('Quit to menu? The current match will be abandoned.')) return;
  drawQueue.length = 0;
  closePopup();
  hideToast();
  el('pending').style.display = 'none';
  forceClearOverlays();
  // Round 15: the end screen is an overlay, not a #board replacement —
  // forceClearOverlays deliberately does not hide it, so quit here.
  var go = el('gameover'); if (go) go.style.display = 'none';
  gameoverDismissed = false;
  var rb = el('btn-result'); if (rb) rb.style.display = 'none';
  S = null;
  el('game-screen').style.display = 'none';
  el('start-screen').style.display = 'block';
  showMenuPanel('menu-main');
}
/* Restart asks first (checklist §5): the in-game Restart used to reload
   immediately with no prompt. Native confirm() is deliberately avoided
   (round 5, bug 2 — it auto-dismisses as "no" in automated browsers), so
   this reuses the #popup modal: Restart reloads, ✕ cancels. popUp()
   resets the OK label on its next open, so the relabel here never leaks
   into a later popup. */
function confirmRestart() {
  el('popup-msg').innerHTML = '<h3>Restart the match?</h3><p>Your current match will be abandoned and a fresh match will load.</p>';
  el('popup-info').style.display = 'none';
  var ok = el('popup-ok');
  ok.textContent = 'Restart';
  ok.onclick = function () { closePopup(); location.reload(); };
  el('popup-close').onclick = function () { closePopup(); };
  el('popup').style.display = 'flex';
  clearTimeout(popupTimer);
}
function newMatch() {
  setupDone = false; blockSel = null; matchRecorded = false;
  gameoverDismissed = false; // round 15: a rematch re-arms the end screen
  var go0 = el('gameover'); if (go0) go0.style.display = 'none';
  var rb0 = el('btn-result'); if (rb0) rb0.style.display = 'none';
  var tb0 = el('topbar'); if (tb0) tb0.style.display = ''; // never hidden now, but a rematch must not inherit a hidden header
  flipped = {}; // fresh match, fresh uids (engine restarts at c1): never let a flip from the last match land on a different card
  seenPhasePopups = {}; lastPhaseKey = null;
  drawQueue.length = 0; drawAnimating = false;
  closePopup();
  forceClearOverlays();
  var decks = [DATA.decks[deckChoice[0]].cards.slice(), DATA.decks[deckChoice[1]].cards.slice()];
  // Round 15: preload the art for both active decks now, so a newly played
  // AI card never flashes as a blank dark frame while its .webp streams in.
  // (No preload existed before — every <img> was fetched lazily on first
  // render.) The card back is already the placeholder for face-down cards.
  try {
    var seen = {};
    decks[0].concat(decks[1]).forEach(function (id) {
      if (seen[id]) return; seen[id] = true;
      var im = new Image(); im.src = imgForDef(id);
    });
  } catch (e) {}
  S = E.newGame(decks, { mode: mode, names: [DATA.decks[deckChoice[0]].name, DATA.decks[deckChoice[1]].name] });
  if (mode === 'ai' && AI.mulliganDecision(S, 1)) E.mulligan(S, 1);
  el('start-screen').style.display = 'none';
  el('game-screen').style.display = 'block';
  renderSetup();
  showFlipHintOnce();
}

/* ---------------- start / setup screens ---------------- */
function renderStart() {
  el('deck-a-name').textContent = DATA.decks.cult.name;
  el('deck-b-name').textContent = DATA.decks.board.name;
  el('deck-a-desc').textContent = DATA.decks.cult.desc;
  el('deck-b-desc').textContent = DATA.decks.board.desc;
  refreshMemberBadge();
}

/* ---------------- traditional menu ---------------- */
var MENU_PANELS = ['menu-main', 'menu-mode', 'menu-decks', 'menu-collection-panel', 'menu-howto-panel', 'menu-settings-panel'];
function showMenuPanel(id) {
  MENU_PANELS.forEach(function (pid) {
    var n = el(pid); if (n) n.style.display = pid === id ? '' : 'none';
  });
  // Round 15: "Play as guest" is meaningless once you ARE a guest — hide
  // it on the mode panel when the Firebase session is anonymous.
  if (id === 'menu-mode') refreshGuestButton();
}
function refreshGuestButton() {
  var g = el('start-guest'); if (!g) return;
  var FB = window.MYTHOS_FIREBASE;
  // A Nexus ID member is not a guest even though their Firebase session
  // is anonymous — like an email-link member, they keep the guest option.
  g.style.display = (FB && FB.isAnonymous && FB.isAnonymous() && !nexusMember()) ? 'none' : '';
}
var pendingMode = 'ai';
var pendingGuest = false;
function pickDeckFor(m, guest) {
  pendingMode = m; pendingGuest = !!guest;
  updateDeckNote();
  showMenuPanel('menu-decks');
}
function updateDeckNote() {
  var who = pendingMode === 'hotseat' ? 'Player 1' : 'You';
  el('deck-note').textContent = who + ' pick a deck — the other side gets the other one.';
}
function wireDeckPick(node, key) {
  if (!node) return;
  node.onclick = function () { startPickedDeck(key); };
  node.onkeydown = function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); startPickedDeck(key); }
  };
}
function startPickedDeck(key) {
  var other = key === 'cult' ? 'board' : 'cult';
  deckChoice = [key, other];
  mode = pendingMode; isGuest = pendingGuest;
  newMatch();
}
var PENDING_CLAIM_KEY = 'mythos_pending_claim_code';
function getPendingClaimCode() {
  try { return (sessionStorage.getItem(PENDING_CLAIM_KEY) || '').trim(); } catch (e) { return ''; }
}
function setPendingClaimCode(code) {
  try {
    var c = String(code || '').trim();
    if (c) sessionStorage.setItem(PENDING_CLAIM_KEY, c);
    else sessionStorage.removeItem(PENDING_CLAIM_KEY);
  } catch (e) {}
}
function clearPendingClaimCode() { setPendingClaimCode(''); }
function captureClaimCodeFromUrl() {
  try {
    var params = new URLSearchParams(window.location.search || '');
    var raw = params.get('claim') || params.get('code');
    if (!raw || !raw.trim()) return '';
    var code = raw.trim();
    setPendingClaimCode(code);
    params.delete('claim');
    params.delete('code');
    var qs = params.toString();
    var cleanUrl = window.location.pathname + (qs ? '?' + qs : '') + (window.location.hash || '');
    if (window.history && window.history.replaceState) {
      window.history.replaceState(null, '', cleanUrl);
    }
    return code;
  } catch (e) { return ''; }
}
function maybeOpenPendingClaim() {
  var code = getPendingClaimCode();
  if (!code || S) return false;
  showMenuPanel('menu-collection-panel');
  refreshCollectionPanel();
  return true;
}
function cardNameForId(cardId) {
  var idNum = Number(cardId);
  var list = (DATA && DATA.cards) ? DATA.cards : [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].id === idNum || list[i].num === String(cardId)) return list[i].name;
  }
  return 'Card #' + cardId;
}
function refreshCollectionPanel() {
  var body = el('collection-body');
  if (!body) return;
  var FB = window.MYTHOS_FIREBASE;
  var pendingCode = getPendingClaimCode();
  if (!FB || FB.isAnonymous()) {
    var guestHtml = '<p>Sign in as a member to see your owned cards. Guest collections are not stored yet.</p>';
    if (pendingCode) {
      guestHtml = '<p><strong>QR / NFC claim code ready:</strong> <code>' + esc(pendingCode) + '</code></p>' +
        '<p>Sign in as a member to redeem this code into your Nexus collection.</p>' +
        '<p><button id="claim-signin-btn">Sign in to redeem</button></p>';
    }
    body.innerHTML = guestHtml;
    var sbtn = el('claim-signin-btn');
    if (sbtn) sbtn.onclick = function () { openAuthModal(); };
    return;
  }
  body.innerHTML = '<p>Loading your collection…</p>';
  FB.getCollection().then(function (cards) {
    var html = '';
    var totalSetCards = (DATA && DATA.cards) ? DATA.cards.length : 60;
    if (!cards || !cards.length) {
      html = '<p>0 / ' + totalSetCards + ' Set 001 cards collected. (If you are a member and this looks wrong, you may be offline.)</p>';
    } else {
      var seenIds = {};
      cards.forEach(function (c) { seenIds[String(c.cardId)] = true; });
      var uniqueCount = Object.keys(seenIds).length;
      html = '<p><strong>' + uniqueCount + ' / ' + totalSetCards + '</strong> unique Set 001 cards collected (' + cards.length + ' entries).</p><ul class="collection-list">' +
        cards.slice(0, 60).map(function (c) {
          return '<li>' + esc(cardNameForId(c.cardId)) + ' (#' + esc(String(c.cardId)) + ') · ' + esc(String(c.edition)) + ' ×' + (c.quantity || 1) + '</li>';
        }).join('') + '</ul>';
    }
    // Claim-code redeem (server-side: the code is verified on Nexus and
    // can only be used once — never redeem from the client alone).
    html += '<div class="claim-row"><label for="claim-code-input">Redeem a claim code</label>' +
      '<input id="claim-code-input" type="text" placeholder="XXXX-XXXX-XXXX-XXXX" autocomplete="off" value="' + esc(pendingCode) + '"> ' +
      '<button id="claim-redeem-btn">Redeem</button>' +
      '<p id="claim-status">' + (pendingCode ? 'QR/NFC claim code loaded — tap Redeem to claim.' : '') + '</p></div>';
    body.innerHTML = html;
    var btn = el('claim-redeem-btn');
    if (pendingCode && btn) {
      try { btn.focus(); } catch (e) {}
    }
    if (btn) btn.onclick = function () {
      var code = el('claim-code-input').value.trim();
      var st = el('claim-status');
      if (!code) { if (st) st.textContent = 'Enter a claim code first.'; return; }
      btn.disabled = true;
      if (st) st.textContent = 'Redeeming with Nexus Hub…';
      FB.redeemClaimCode(code).then(function (res) {
        btn.disabled = false;
        clearPendingClaimCode();
        var g = res && res.granted;
        if (st) st.textContent = g && g.card_id ? 'Granted ' + cardNameForId(g.card_id) + ' (#' + g.card_id + ', ' + (g.edition || 'standard') + ').' : g && g.tier ? 'Granted tier: ' + g.tier + '.' : 'Code redeemed.';
        refreshCollectionPanel();
      }, function (err) {
        btn.disabled = false;
        if (st) st.textContent = (err && err.message) || 'Redeem failed.';
      });
    };
  }, function () {
    body.innerHTML = '<p>Could not load your collection (offline?).</p>';
  });
}

/* ---------------- settings ---------------- */
function loadSettings() {
  try {
    if (el('setting-sound')) el('setting-sound').checked = localStorage.getItem('mythos_sound') !== 'off';
    if (el('setting-motion')) el('setting-motion').checked = localStorage.getItem('mythos_reduce_motion') === '1';
  } catch (e) {}
  applySettings();
}
function saveSettings() {
  try {
    localStorage.setItem('mythos_sound', el('setting-sound').checked ? 'on' : 'off');
    localStorage.setItem('mythos_reduce_motion', el('setting-motion').checked ? '1' : '0');
  } catch (e) {}
}
function applySettings() {
  var reduce = false;
  try { reduce = localStorage.getItem('mythos_reduce_motion') === '1'; } catch (e) {}
  document.body.classList.toggle('reduce-motion', reduce);
}

/* ---------------- member auth modal + badge ---------------- */
// Email-link sign-in (passwordless), per the membership design §1.1:
// enter email -> link sent -> tap link in email -> signed in. No
// passwords anywhere. The modal is a small state machine so every step
// is visible: form (signed out) -> sent (link sent) -> signedin, plus
// completing (a sign-in link opened on a device/browser where the email
// was not stored — the player re-enters it to finish signing in).
//
// CENTERING CONTRACT (do not break): #auth-modal is a fixed full-screen
// flex overlay (see style.css) and the window is centered by that
// container. openAuthModal MUST show it with display:flex — display:block
// kills the flex centering and docks the window top-left (the bug this
// redo fixes). The modal is app-level UI: forceClearOverlays() must NOT
// hide it on phase/turn changes, or a link-sent player loses the modal
// mid-match.
var authState = 'form';       // 'form' | 'sent' | 'completing' | 'signedin'
var authBusy = false;
var authSentEmail = '';

/* Nexus ID hub sign-in (mythoshub.org, Dec 12, 2026): an ADDITIONAL
 * option in this same login window. The email-link flow above/below is
 * untouched — same four states, same isAuthReady guard. The hub client
 * (nexus-id-client.js) redeems the one-time ?nexus_token= on return and
 * caches the member record on the device; reads here are cache-only, so
 * there is no polling and no per-page-view network cost. Every NexusID
 * use is guarded so a failed client load can never break email-link. */
var nexusReturn = /[?&]nexus_token=/.test(window.location.href);
function nexusMember() {
  try {
    return (window.NexusID && window.NexusID.getMember) ? window.NexusID.getMember() : null;
  } catch (e) { return null; }
}
function initNexusId() {
  if (!window.NexusID || !window.NexusID.init) return;
  try {
    if (window.NexusID.onChange) {
      window.NexusID.onChange(function () {
        refreshMemberBadge();
        if (authIsOpen() && authState === 'signedin') syncAuthModal();
      });
    }
    window.NexusID.init().then(function (member) {
      refreshMemberBadge();
      if (!nexusReturn) return;
      nexusReturn = false;
      // Back from the hub: show the result in the login window. An
      // email-link completion in progress keeps priority (its modal is
      // already open in 'completing' state from boot).
      if (authIsOpen() && authState === 'completing') return;
      openAuthModal();
      if (!member) authErr('Nexus ID sign-in did not finish — the link may have expired. Try again.');
    }, function () { /* redeem failures resolve to the cached member; nothing to do */ });
  } catch (e) { /* hub client is optional; email-link stands alone */ }
}
function signInWithNexusId() {
  if (!window.NexusID || !window.NexusID.signIn) {
    authErr('Nexus ID is not available right now. Use the email sign-in link instead.');
    return;
  }
  var btn = el('auth-nexus');
  if (btn) { btn.disabled = true; btn.textContent = 'Redirecting to Nexus ID…'; }
  // No argument: the client builds https://mythoshub.org/?return_to=
  // <this page>, and the hub sends the member back here with a
  // one-time ?nexus_token= that initNexusId() redeems on load.
  window.NexusID.signIn();
}

function authIsOpen() {
  var m = el('auth-modal');
  return !!m && m.style.display !== 'none';
}

function openAuthModal(completeLink) {
  var FB = window.MYTHOS_FIREBASE;
  el('auth-membership').href = MEMBERSHIP_URL;
  authErr('');
  authBusy = false;
  el('auth-submit').disabled = false;
  var nexusBtn = el('auth-nexus');
  if (nexusBtn) { nexusBtn.disabled = false; nexusBtn.textContent = 'Sign in with Nexus ID'; }
  if (FB && FB.isOnline() && !FB.isAnonymous()) {
    // Already signed in: show the account, not the email form.
    authState = 'signedin';
  } else if (completeLink) {
    authState = 'completing';
    el('auth-email').value = '';
  } else if (nexusMember()) {
    // Signed in through the Nexus ID hub: same account view.
    authState = 'signedin';
  } else {
    authState = 'form';
    // Prefill the last email a link was sent to (same browser), so a
    // resend does not make the player retype it.
    var stored = (FB && FB.storedLinkEmail) ? FB.storedLinkEmail() : null;
    el('auth-email').value = stored || '';
  }
  syncAuthModal();
  // display:flex, NOT block: the overlay centers its child with flex
  // (align-items/justify-content: center). Block would top-left it.
  el('auth-modal').style.display = 'flex';
  // If the profile is still loading, re-render when auth is ready.
  if (authState === 'signedin' && FB && FB.onReady) {
    FB.onReady(function () { if (authIsOpen() && authState === 'signedin') syncAuthModal(); });
  }
  setTimeout(function () {
    var input = el('auth-email');
    if (authState !== 'signedin' && input && input.offsetParent !== null) input.focus();
  }, 50);
}
function closeAuthModal() { el('auth-modal').style.display = 'none'; }
function syncAuthModal() {
  var FB = window.MYTHOS_FIREBASE;
  var form = el('auth-form');
  var signed = el('auth-signedin');
  var changeRow = el('auth-change-row');
  var sub = el('auth-sub');
  if (authState === 'signedin') {
    el('auth-title').textContent = '👑 Member account';
    form.style.display = 'none';
    signed.style.display = 'block';
    var p = (FB && FB.isOnline() && !FB.isAnonymous()) ? FB.getProfile() : null;
    if (p) {
      if (sub) sub.textContent = 'You are signed in.';
      el('auth-si-email').textContent = p.email || '—';
      el('auth-si-tier').textContent = String(p.memberTier || 'none').toUpperCase();
      el('auth-si-serial').textContent = '#' + p.serialId;
      el('auth-si-status').textContent = String(p.memberStatus || 'none');
      return;
    }
    var nm = nexusMember();
    if (nm) {
      // Nexus ID session: the cached hub member record, same rows.
      if (sub) sub.textContent = 'You are signed in with Nexus ID.';
      el('auth-si-email').textContent = nm.email || '—';
      el('auth-si-tier').textContent = String(nm.member_tier || 'none').toUpperCase();
      el('auth-si-serial').textContent = nm.serial_id != null ? ('#' + nm.serial_id) : '—';
      el('auth-si-status').textContent = String(nm.member_status || 'none');
      return;
    }
    if (sub) sub.textContent = 'You are signed in.';
    el('auth-si-email').textContent = '—';
    el('auth-si-tier').textContent = 'Loading…';
    el('auth-si-serial').textContent = '—';
    el('auth-si-status').textContent = '—';
    return;
  }
  form.style.display = 'block';
  signed.style.display = 'none';
  if (authState === 'completing') {
    el('auth-title').textContent = '🔑 Member sign in';
    if (sub) sub.textContent = 'You opened a sign-in link — enter the same email to finish signing in.';
    el('auth-submit').textContent = 'Finish sign-in';
    changeRow.style.display = 'none';
  } else if (authState === 'sent') {
    el('auth-title').textContent = '✉️ Check your email';
    if (sub) sub.textContent = 'Sign-in link sent to ' + authSentEmail + ' — check your email and tap the link. You can close this and keep playing as a guest meanwhile.';
    el('auth-submit').textContent = 'Resend sign-in link';
    changeRow.style.display = 'block';
  } else {
    el('auth-title').textContent = '🔑 Member sign in';
    if (sub) sub.textContent = 'Enter your email and we will send you a sign-in link. No password needed.';
    el('auth-submit').textContent = 'Email me a sign-in link';
    changeRow.style.display = 'none';
  }
}
function authErr(msg) {
  var d = el('auth-error');
  if (msg) { d.textContent = msg; d.style.display = 'block'; }
  else { d.style.display = 'none'; d.textContent = ''; }
}
function friendlyAuthError(err) {
  var code = (err && err.code) || '';
  var map = {
    'auth/invalid-email': 'That email address looks invalid.',
    'auth/invalid-action-code': 'That sign-in link is no longer valid — ask for a new one.',
    'auth/expired-action-code': 'That sign-in link has expired — ask for a new one.',
    'auth/user-disabled': 'That account is disabled.',
    'auth/operation-not-allowed': 'Email-link sign-in is not enabled yet. Play as guest for now.',
    'auth/too-many-requests': 'Too many attempts — try again later.',
    'auth/network-request-failed': 'Network error. Check your connection.'
  };
  return map[code] || (err && err.message) || 'Sign-in failed.';
}
function setAuthBusy(busy, label) {
  authBusy = busy;
  var btn = el('auth-submit');
  btn.disabled = busy;
  if (busy) btn.textContent = label;
  else syncAuthModal();
}
function submitAuth() {
  var FB = window.MYTHOS_FIREBASE;
  if (authBusy) return;
  // isAuthReady, not isOnline (ca2e6f6): completing a sign-in link on a
  // different device has no session yet by design, so isOnline() is false
  // exactly when the player most needs to finish signing in.
  if (!FB || !FB.isAuthReady()) { authErr('Not connected to the server. Check your connection and try again.'); return; }
  var email = el('auth-email').value.trim();
  if (!email) { authErr('Enter your email address.'); return; }
  if (email.indexOf('@') < 1) { authErr('That email address looks invalid.'); return; }
  if (authState === 'completing') {
    setAuthBusy(true, 'Signing you in…');
    FB.completeSignInLink(email).then(function () {
      setAuthBusy(false);
      closeAuthModal();
      refreshMemberBadge();
    }, function (err) {
      setAuthBusy(false);
      authErr(friendlyAuthError(err));
    });
    return;
  }
  // 'form' or 'sent': (re)send the link.
  setAuthBusy(true, 'Sending link…');
  FB.sendSignInLink(email).then(function () {
    authSentEmail = email;
    authState = 'sent';
    setAuthBusy(false);
    authErr('');
  }, function (err) {
    setAuthBusy(false);
    authErr(friendlyAuthError(err));
  });
}
function signOutFromModal() {
  var FB = window.MYTHOS_FIREBASE;
  // Clear the Nexus ID session too — signing out means signed out,
  // whichever door the member came in through.
  if (window.NexusID && window.NexusID.signOut) {
    try { window.NexusID.signOut(); } catch (e) {}
  }
  if (!FB) {
    authState = 'form';
    el('auth-email').value = '';
    syncAuthModal();
    refreshMemberBadge();
    return;
  }
  FB.signOut().then(function () {
    authState = 'form';
    el('auth-email').value = '';
    syncAuthModal();
    refreshMemberBadge();
  });
}

function memberBadgeHTML() {
  var FB = window.MYTHOS_FIREBASE;
  if (FB && FB.isOnline()) {
    if (FB.isMember()) {
      var t = String(FB.getProfile().memberTier).toUpperCase();
      return '👑 Membership: <b>' + esc(t) + '</b> · <a id="badge-signout" href="#">Sign out</a>';
    }
    if (!FB.isAnonymous()) return 'Signed in (free account) · <a id="badge-signout" href="#">Sign out</a>';
  }
  // Nexus ID session (Firebase is anonymous or offline): same badge,
  // same tier display, from the cached hub member record.
  var nm = nexusMember();
  if (nm) {
    var nt = String(nm.member_tier || 'none').toUpperCase();
    if (nt === 'CULTIST' || nt === 'OPERATIVE' || nt === 'OVERLORD') {
      return '👑 Membership: <b>' + esc(nt) + '</b> · <a id="badge-signout" href="#">Sign out</a>';
    }
    return 'Signed in with Nexus ID (free account) · <a id="badge-signout" href="#">Sign out</a>';
  }
  if (!FB || !FB.isOnline()) return '';
  return 'Guest';
}
function refreshMemberBadge() {
  var b = el('member-badge');
  if (!b) return;
  var h = memberBadgeHTML();
  if (h) { b.innerHTML = h; b.style.display = 'block'; bindBadgeSignout(b); }
  else { b.style.display = 'none'; b.innerHTML = ''; }
  var chip = el('member-chip');
  if (chip) { chip.innerHTML = h || 'Guest'; bindBadgeSignout(chip); }
  refreshGuestButton(); // round 15: hide "Play as guest" once already a guest
}
function bindBadgeSignout(root) {
  var s = root.querySelector('#badge-signout');
  if (s) s.onclick = function (e) {
    e.preventDefault();
    if (window.NexusID && window.NexusID.signOut) {
      try { window.NexusID.signOut(); } catch (err) {}
    }
    var FB = window.MYTHOS_FIREBASE;
    if (FB && FB.isOnline() && !FB.isAnonymous()) {
      FB.signOut().then(function () { refreshMemberBadge(); });
    } else {
      refreshMemberBadge();
    }
  };
}

function renderSetup() {
  // The static topbar belongs to a live match, not the setup screen.
  var tb = el('topbar'); if (tb) tb.style.display = 'none';
  var p = setupPlayer();
  var html = '<div class="setup-box"><h2>' + esc(S.players[p].name) + ' — opening hand</h2>';
  if (mode === 'hotseat' && p === 1) html += '<p class="pass-note">Pass the device to ' + esc(S.players[p].name) + '.</p>';
  html += '<div class="hand">' + S.players[p].hand.map(handCardHTML).join('') + '</div>';
  html += '<div class="row"><button id="btn-mulligan">Mulligan (once, free)</button>' +
    '<button id="btn-keep">Keep hand</button></div></div>';
  el('board').innerHTML = html;
  el('btn-mulligan').onclick = function () { E.mulligan(S, p); renderSetup(); };
  el('btn-keep').onclick = function () {
    // vs AI: the AI mulligans silently (decided in newMatch) — the human
    // never sees or confirms the AI's hand. Hotseat still shows both.
    if (p === 0 && mode === 'hotseat') renderSetup2(); else { E.startGame(S); refresh(); }
  };
  bindDrag(el('board'));
  bindCardZoom();
}
function setupPlayer() { return setupDone ? 1 : 0; }
var setupDone = false;
function renderSetup2() { setupDone = true; renderSetup(); }

/* ---------------- main render ---------------- */
function refresh() {
  if (!S) return;
  // The match is over: no modal, toast, or pending box from the final
  // phase may survive onto the end screen. Round 2's early return skipped
  // the clear entirely, so a "Resolve pending decision first." popup sat
  // OVER the end screen and had to be dismissed before the stats and
  // buttons were usable. Clear first, then render the end screen.
  if (S.winner != null) { forceClearOverlays(); hideToast(); el('pending').style.display = 'none'; return renderGameOver(); }
  if (S.pending && S.pending.player !== undefined && mode === 'ai' && S.pending.player === aiIdx) {
    AI.decide(S); return refresh();
  }
  // Phase/turn change owns every overlay: a modal belonging to the old
  // phase (phase intro, blocker notice, error popup, detail view) must
  // never survive into the new phase. Clear BEFORE re-rendering so the
  // clear cannot be followed by a re-show of the old modal in this pass —
  // maybePhasePopup below may only show the NEW phase's intro.
  var key = S.turn + ':' + S.active + ':' + S.phase;
  if (key !== lastPhaseKey) forceClearOverlays();
  // A re-render replaces #board wholesale, which can reset the page scroll
  // and strand below-fold controls. Preserve the scroll position across it.
  var sy = (window.scrollY || document.documentElement.scrollTop || 0);
  // Long-press drag timers belong to card elements this render is about to
  // destroy — a timer left alive would start a phantom drag on a detached
  // element and swallow the next tap. Cancel them before re-rendering.
  clearDragTimers();
  renderBoard();
  renderLog();
  renderPending();
  maybePhasePopup();
  if (sy) {
    // Restore relative to the document BOTTOM when the user was near it
    // (the hand lives at the bottom — the usual play position). After
    // Resolve, destroyed creatures leave the board and the page gets
    // shorter, so an absolute restore clamps to the new (shorter) max
    // and the view jumps 500–1000px (round 5, bug 6). Near the top or
    // middle, restore absolutely as before.
    var vh = window.innerHeight || 0;
    var docH = (document.documentElement && document.documentElement.scrollHeight) || (document.body && document.body.scrollHeight) || 0;
    var distBottom = docH - (sy + vh);
    if (distBottom >= 0 && distBottom <= vh) {
      var newDocH = (document.documentElement && document.documentElement.scrollHeight) || (document.body && document.body.scrollHeight) || 0;
      window.scrollTo(0, Math.max(0, newDocH - vh - distBottom));
    } else {
      window.scrollTo(0, sy);
    }
  }
  // Draw animations run AFTER the phase popup is up, so pumpDrawQueue sees it
  // and waits for dismissal instead of playing underneath it.
  announceDraws();
  maybeAI();
}

function phaseLabel() {
  var map = { setup: 'Setup', draw: 'Draw', upkeep: 'Upkeep', main: 'Main',
              attack: 'Attack', defend: 'Defend', resolve: 'Resolve', end: 'End' };
  return map[S.phase] || S.phase;
}

function renderBoard() {
  // Perspective: zones render from the VIEWING player's side (meIndex),
  // not the active player's. In vs-AI the human is always player 0, so
  // their zone is always "YOUR FIELD" even on the AI's turn.
  var me = meIndex(), foe = 1 - me;
  // Legal targets for the active targeting prompt, computed once per
  // render so flipWrap can mark them with a gold ring (round 5, bug 4).
  legalTargetSet = null;
  if (targeting) {
    legalTargetSet = {};
    E.legalTargets(S, me, targeting.spec).forEach(function (u) { legalTargetSet[u] = true; });
  } else if (S.pending && S.pending.kind === 'sleep_pick' && S.pending.player === me) {
    // The sleep prompt is a pending decision, not a targeting prompt, so
    // the round-5 rings never covered it (round 7, bug D4). Ring every
    // character (board + staging) — they are all legal sleep targets.
    legalTargetSet = {};
    E.legalTargets(S, me, 'any_char').forEach(function (u) { legalTargetSet[u] = true; });
  }
  var h = '';
  h += '<div id="phase-banner">' + phaseBanner() + '</div>';
  // Foe zone: header, face-down hand, face-up staging row (round 13).
  h += '<div class="pzone foe">' + zoneHeadHTML(foe, true) + foeHandHTML(foe) + stagingHTML(foe, true) + '</div>';
  // ONE combined battlefield: a single arena frame, foe cards on top,
  // player cards below (dashed divider between). Cards sit here once they
  // are actively in play; newly summoned creatures wait in staging first.
  h += '<div id="battlefield" class="field arena"><div class="field-label">BATTLEFIELD</div>' +
    '<div class="field-half foe-half"><div class="field-sublabel">ENEMY BATTLEFIELD</div>' + fieldCardsHTML(foe, true) + '</div>' +
    '<div class="field-divider"></div>' +
    '<div class="field-half me-half"><div class="field-sublabel">MAIN BATTLEFIELD</div>' + fieldCardsHTML(me, false) + '</div></div>';
  h += '<div id="midbar">' + midBarHTML() + '</div>';
  // Player zone: header, slim staging row, hand HUD, palm sanity chip,
  // rituals progress bar (always visible, 0/3 from match start).
  h += '<div class="pzone me">' + zoneHeadHTML(me, false) + stagingHTML(me, false) + handHUDHTML(me) + palmHTML(me) + ritualsBarHTML(me) +
    (S.phase === 'upkeep' && S.active === me ? upkeepHTML(me) : '') + '</div>';
  el('board').innerHTML = h;
  renderTopbar();
  bindBoard();
  bindCardZoom();
  refreshMemberBadge();
}

/* The turn header is a STATIC element now (round 5, bug 7). It used to be
   rebuilt inside #board on every refresh, so the sticky header was
   destroyed and re-created 500ms apart during AI turns and the header the
   user saw lagged one phase behind the game. Now the element persists and
   only its turn-info text is updated in place, from the same live state.
   (No stale-data path was found: renderBoard always read live S. The lag
   was the sticky element being destroyed/re-created on every refresh.) */
function renderTopbar() {
  var tb = el('topbar');
  if (!tb) return;
  tb.style.display = '';
  var ti = tb.querySelector('.turn-info');
  if (!ti) return;
  var active = S.active, me = meIndex();
  ti.innerHTML = 'Turn ' + S.turn + ' · ' + esc(S.players[active].name) + (active === me ? ' (YOU)' : '') + ' · <b>' + phaseLabel() + '</b>';
  // Round 7, bug D3: grey Next out during the AI's turn (except its Defend
  // phase, where the human defends and Next is the way out). The guard in
  // onNextPhase is the real protection; this is the visible cue.
  var nb = el('btn-next');
  if (nb) nb.disabled = (mode === 'ai' && S.active === aiIdx && S.phase !== 'defend');
}

function phaseBanner() {
  var p = S.active, n = esc(S.players[p].name);
  if (S.phase === 'upkeep') return n + ': pay or skip each abomination\'s upkeep. Unpaid goes <b>feral</b>.';
  if (S.phase === 'main') return n + ': play cards — new creatures wait in staging a turn — set traps, perform a ritual (1/turn), use abilities.';
  if (S.phase === 'attack') return n + ': declare attackers — click an abomination to toggle it in/out.';
  if (S.phase === 'defend') {
    var def = 1 - p;
    // vs AI the enemy blocks for itself: the player only waits, so say so
    // instead of addressing an instruction at the player.
    if (mode === 'ai' && def === aiIdx) return esc(S.players[def].name) + ' is choosing blockers…';
    return esc(S.players[def].name) + ': click one of your creatures, then the attacker it blocks.';
  }
  if (S.phase === 'resolve') return 'Resolve combat — apply damage and outcomes, then continue.';
  if (S.phase === 'end') return n + ': discard down to 7, then end turn.';
  if (S.phase === 'draw') return n + ' draws.';
  return '';
}

function deckpileHTML(pl) {
  return '<span class="deckpile" title="Deck: ' + pl.deck.length + ' cards"><img class="dpile-img" src="' + DATA.cardBack + '" alt="deck"><span class="dpile-count">' + pl.deck.length + '</span></span>';
}
function discardHTML(pl) {
  return '<span class="discardpile" title="Discard pile: ' + pl.discard.length + ' cards"><span class="dpile-label">🗑</span><span class="dpile-count">' + pl.discard.length + '</span></span>';
}
function zoneHeadHTML(pi, isFoe) {
  var pl = S.players[pi];
  // Foe keeps the full header (sanity span, deck + discard piles). The
  // viewing player's header drops the sanity span and both piles — sanity
  // moves to the palm chip under the hand, piles to the hand HUD ends.
  return '<div class="phead"><b>' + esc(pl.name) + '</b>' +
    (isFoe ? ' <span class="sanity">◈ ' + pl.sanity + ' sanity</span> ' + deckpileHTML(pl) + ' ' + discardHTML(pl) : '') +
    ' <span class="counts">Hand ' + (isFoe ? '🂠×' + pl.hand.length : pl.hand.length) + '</span>' +
    (pl.ritualsDone.length ? ' <span class="rituals">☽ ' + pl.ritualsDone.length + '/3</span>' : '') +
    (pl.shield ? ' <span class="shield">🛡' + pl.shield + '</span>' : '') + '</div>';
}
// The cards standing on one half of the combined battlefield: characters
// with their leashed abominations, loose/feral abominations, permanents,
// and face-down traps. Staging creatures are NOT here — they wait in the
// slim staging row until they advance.
function fieldCardsHTML(pi, isFoe) {
  var pl = S.players[pi];
  var h = '<div class="field-cards">';
  h += '<div class="chars">' + pl.chars.map(function (u) { return charHTML(u, isFoe); }).join('') + '</div>';
  var loose = pl.aboms.filter(function (u) { return !S.inst[u].leashedTo || S.inst[u].feral; });
  if (loose.length) h += '<div class="aboms-loose">' + loose.map(function (u) { return boardCardHTML(u, isFoe); }).join('') + '</div>';
  var perms = pl.locs.concat(pl.arts, pl.effs);
  if (perms.length) h += '<div class="perms">' + perms.map(function (u) { return boardCardHTML(u, isFoe); }).join('') + '</div>';
  if (pl.traps.length) {
    h += '<div class="traps">' + pl.traps.map(function () {
      return '<img class="mini facedown" src="' + DATA.cardBack + '" alt="face-down trap" title="Face-down trap">';
    }).join('') + '<span class="trap-note">' + pl.traps.length + ' trap(s) set</span></div>';
  }
  h += '</div>';
  return h;
}
// One creature waiting in staging: compact card with a SICK marker in
// its stat line (statParts adds it for zone === 'staging' — no second
// badge here; the flag div used to duplicate it).
function stagingCardHTML(uid) {
  var front = '<img src="' + imgFor(uid) + '" alt="' + esc(Dd(uid).name) + '">' +
    '<div class="bstats">' + statLineHTML(uid) + '</div>';
  return flipWrap(uid, 'staging', front, 'bcard staged');
}
// Slim staging row: 5 slots, always visible, on both sides. Both sides
// show the real cards face-up (round 13, Joshua's call: backs only in
// the opponent's hand; face-up in staging). The foe's staging card still
// carries its uid and zone, so it can be tapped as a target (round 7,
// bug D4: a foe staging character is a legal sleep/heal target and must
// be clickable). flipWrap adds the gold target ring for legal targets.
function stagingHTML(pi, isFoe) {
  var pl = S.players[pi];
  var cells = '';
  for (var i = 0; i < 5; i++) {
    var u = pl.staging[i];
    if (u) {
      cells += '<div class="staging-slot filled">' + stagingCardHTML(u) + '</div>';
    } else {
      cells += '<div class="staging-slot"></div>';
    }
  }
  return '<div class="staging"><div class="staging-label">STAGING</div><div class="staging-slots">' + cells + '</div></div>';
}
function foeHandHTML(pi) {
  var pl = S.players[pi];
  return '<div class="hand foe-hand">' + pl.hand.map(function () {
    return '<img class="mini facedown" src="' + DATA.cardBack + '" alt="card back">';
  }).join('') + '</div>';
}
function handHUDHTML(pi) {
  var pl = S.players[pi];
  // fanned hand: slight arc, centre highest, edges lower — subtle so the
  // quick-play ▶ buttons and stat lines stay usable. The .card3d elements
  // inside each .fan wrapper are untouched.
  var n = pl.hand.length;
  var fan = pl.hand.map(function (uid, i) {
    var t = n <= 1 ? 0 : (i / (n - 1)) * 2 - 1; // -1 (left edge) .. +1 (right edge)
    var rot = (t * 8).toFixed(1);
    var drop = (Math.abs(t) * 6).toFixed(1);
    return '<span class="fan" style="transform: rotate(' + rot + 'deg) translateY(' + drop + 'px)">' + handCardHTML(uid) + '</span>';
  }).join('');
  // hand HUD: discard pile left, fanned hand centre, deck pile right.
  // .discardpile / .deckpile keep their classes (dropTargetAt, animateDraw).
  return '<div class="hand-hud">' + discardHTML(pl) + '<div class="hand">' + fan + '</div>' + deckpileHTML(pl) + '</div>';
}
function palmHTML(pi) {
  var pl = S.players[pi];
  // palm sanity display: a glowing chip under the fanned cards, slightly
  // overlapping the bottom edge of the hand row. HUD representation only —
  // no hand imagery.
  return '<div class="palm"><span class="palm-num">' + pl.sanity + '</span><span class="palm-label">SANITY</span></div>';
}
// Rituals progress bar (round 12): always-visible bottom-edge indicator
// of the viewing player's ritual progress — 3 moon pips that fill gold
// as rituals complete, with an n/3 count. Visible from match start at
// 0/3 (the old header chip only rendered once ritualsDone was non-empty,
// so a player at 0/3 had no rituals display at all). Rendered from
// renderBoard on every refresh, so it tracks ritualsDone live. HUD only.
function ritualsBarHTML(pi) {
  var pl = S.players[pi];
  var pips = '';
  for (var i = 0; i < 3; i++) {
    pips += '<span class="ritual-pip' + (i < pl.ritualsDone.length ? ' done' : '') + '">☽</span>';
  }
  return '<div class="rituals-bar" title="Rituals completed: ' + pl.ritualsDone.length + ' of 3 — complete 3 rituals to win"><span class="rituals-label">RITUALS</span>' + pips + '<span class="rituals-count">' + pl.ritualsDone.length + '/3</span></div>';
}

function statParts(uid) {
  var d = Dd(uid), it = S.inst[uid], parts = [];
  if (d.type === 'Character') {
    // Round 16: the board showed TOTAL Control while the leash modal
    // showed FREE Control, so the counts looked like they disagreed
    // ("Ctl 3" on a character already holding a 2-leash abomination).
    // Show the free count on the card itself whenever some is used.
    // Round 17: compare against total capacity (controlCap), not printed
    // Control — Pax's +1 body is capacity too, so "free < ctl" hid his
    // first used slot. Free-leash (leash 0) creatures use nothing, so the
    // caption correctly stays plain for them.
    var ctl = E.effControl(S, uid), free = E.freeControl(S, uid);
    var ctlStr = 'Ctl ' + ctl;
    if (it.psan > 0 && free >= 0 && free < E.controlCap(S, uid)) ctlStr += ' (' + free + ' free)';
    parts.push('Cost ' + d.cost, ctlStr, 'San ' + it.psan + '/' + it.maxPsan);
  }
  // Flesh shows current/max (not base): a damaged creature must look
  // damaged on the card itself, not just in the log.
  if (d.type === 'Abomination') {
    var maxF = E.effFlesh(S, uid), curF = maxF - (it.dmg || 0);
    parts.push('Cost ' + d.cost, 'P ' + E.effPower(S, uid), 'F ' + curF + '/' + maxF, 'Upk ' + E.effUpkeep(S, uid));
  }
  if (d.cost != null && d.type !== 'Character' && d.type !== 'Abomination') parts.push('Cost ' + d.cost);
  if (it.zone === 'staging') parts.push('SICK'); // summoning sickness: cannot attack or block
  return parts;
}
function statLine(uid) { return statParts(uid).join(' · '); }
/* HTML version: each stat is one unbreakable span, so captions wrap only
   between stats, never in the middle of one. The "·" separator lives
   inside the following stat's span, so it can never strand at a line start. */
function statLineHTML(uid) {
  // Round 15: the printed numbers on the card art are the BASE stats, but
  // the caption shows EFFECTIVE stats — The Grove / Micromanager add +1
  // Flesh, Griselda / Synergy Hound / Glass Cliff / Layoff Swarm add Power
  // — so a buffed card looked like the art and the UI disagreed (Paper Jam
  // art 3/1 vs caption F 2/2). A stat above its printed base is marked
  // gold + bold with a tooltip, so the difference is unmistakable.
  var d = Dd(uid), it = S.inst[uid];
  return statParts(uid).map(function (p, i) {
    var buffed = false;
    if (d.type === 'Abomination') {
      if (i === 1 && E.effPower(S, uid) !== (d.power || 0)) buffed = true;
      if (i === 2 && E.effFlesh(S, uid) !== (d.flesh || 0)) buffed = true;
    } else if (d.type === 'Character') {
      if (i === 1 && E.effControl(S, uid) !== (d.control || 0)) buffed = true;
      if (i === 2 && it.maxPsan !== (d.sanity || 0)) buffed = true;
    }
    return '<span class="stat' + (buffed ? ' buffed' : '') + '"' +
      (buffed ? ' title="Buffed above the printed card — an effect is boosting this stat"' : '') +
      '>' + (i ? '· ' : '') + esc(p) + '</span>';
  }).join(' ');
}

/* 3D flip-card wrapper: front face = card art, back face = card back.
   Flip state persists in `flipped` across re-renders. Flip via the Flip
   button in the card detail modal; tap opens detail, double-tap zooms.
   actionHTML: optional overlay (e.g. the quick-play button on hand cards). */
function flipWrap(uid, zone, frontHTML, extraCls, actionHTML) {
  // Only render the back face when the card is flipped or in the detail
  // modal (the only place flipping happens). This avoids the face+back
  // stacking glitch if 3D backface-visibility fails in some browsers.
  var showBack = flipped[uid] || zone === 'detail';
  var backHTML = showBack
    ? '<div class="card3d-face card3d-back"><img src="' + DATA.cardBack + '" alt="card back"></div>'
    : '';
  // While a targeting prompt is live, legal targets get a gold ring so the
  // banner's "(click a highlighted card)" is literally true (round 5,
  // bug 4). The detail modal is excluded — its card is not a live target.
  var tgt = (legalTargetSet && legalTargetSet[uid] && zone !== 'detail') ? ' targetable' : '';
  // Burned-out marker token (round 7): a small coin with a spent sigil on
  // every burned-out character on the field — the token is what tells the
  // player WHY the card cannot attack or block (bug D2). A child of the
  // front face, so it flips away with the face; top-right, opposite the
  // BURNED OUT flag (top-left), so it never covers stats or art text.
  // Burned-out is a field state: only board instances can be burned out
  // (damageChar only ever touches board chars), so staging/hand cards
  // never get one. The instance zone is the test, not the render zone —
  // the detail modal renders a board card with zone 'detail' and still
  // gets the token.
  var inst0 = S ? S.inst[uid] : null;
  var burnedToken = (inst0 && inst0.zone === 'board' && Dd(uid).type === 'Character' && inst0.psan <= 0)
    ? '<span class="burned-token" title="Burned out — cannot attack or block">∅</span>' : '';
  return '<div class="card3d ' + extraCls + (flipped[uid] ? ' flipped' : '') + tgt + '" data-uid="' + uid + '" data-zone="' + zone + '">' +
    '<div class="card3d-inner">' +
      '<div class="card3d-face card3d-front">' + frontHTML + burnedToken + '</div>' +
      backHTML +
    '</div>' +
    (actionHTML || '') +
  '</div>';
}
function toggleFlip(uid) {
  if (flipped[uid]) delete flipped[uid]; else flipped[uid] = true;
  // Re-render the detail modal so the back-face element is correctly
  // present/absent (we only render it when flipped or in detail view).
  if (el('detail').style.display !== 'none') {
    var modalCard = el('detail-body').querySelector('.card3d[data-uid="' + uid + '"]');
    // Re-open in the SAME zone the modal was opened from. The card element's
    // data-zone is 'detail', not its real zone — passing it through made
    // openDetail fail both the hand and board button branches, so Flip
    // silently ate the action button (round 7, bug D1).
    if (modalCard) openDetail(uid, detailZone);
  }
  // Update board instances in place for immediate feedback.
  document.querySelectorAll('#board .card3d[data-uid="' + uid + '"]').forEach(function (card) {
    card.classList.toggle('flipped', !!flipped[uid]);
  });
}
/* ---------------- drag & drop (long-press to drag) ----------------
 * Long-press (500ms, touch or mouse) on one of your cards enters DRAG MODE:
 * the card lifts and follows the pointer. Drop targets highlight while
 * dragging: your FIELD (plays the card — same rules as the ▶ button) and
 * your DISCARD pile (discards — only when legal). Release elsewhere cancels.
 * The press that starts a drag sets suppressNextClick so the release-click
 * never selects/plays/opens the card. Buttons (▶, upkeep, etc.) opt out. */
var suppressNextClick = false;
var dragState = null; // {uid, zone, ghost, src, sx, sy}
var dragTimerRegistry = []; // pending long-press timers (bindDrag closures)
// A re-render destroys the card elements these timers belong to — their
// touchend/mouseup listeners never fire, so a timer left alive would start
// a phantom drag on a detached element and swallow the next tap. Clear all
// pending long-press timers before any re-render / overlay clear.
function clearDragTimers() {
  dragTimerRegistry.forEach(clearTimeout);
  dragTimerRegistry = [];
}

function isDraggable(uid, zone) {
  if (!S || S.winner != null) return false;
  var me = meIndex(), it = S.inst[uid];
  if (!it) return false;
  if (zone === 'hand') return it.owner === me;
  if (zone === 'board') return it.controller === me;
  return false; // detail modal, setup screen, etc.
}

function bindDrag(root) {
  root.querySelectorAll('.card3d').forEach(function (card) {
    if (card._dragBound) return;
    card._dragBound = true;
    var uid = card.getAttribute('data-uid');
    var zone = card.getAttribute('data-zone');
    var timer = null, sx = 0, sy = 0;
    function onControl(t) { return t && t.closest && t.closest('[data-play], button, a'); }
    function start(x, y, t) {
      if (dragState) return;
      if (onControl(t)) return;
      if (!isDraggable(uid, zone)) return;
      sx = x; sy = y;
      clearTimeout(timer);
      // 350ms hold (was 500ms — more forgiving for real fingers)
      timer = setTimeout(function () {
        var i = dragTimerRegistry.indexOf(timer);
        if (i >= 0) dragTimerRegistry.splice(i, 1);
        beginDrag(uid, zone, card, sx, sy);
      }, 350);
      dragTimerRegistry.push(timer);
    }
    function cancel() {
      clearTimeout(timer);
      if (timer) { var i = dragTimerRegistry.indexOf(timer); if (i >= 0) dragTimerRegistry.splice(i, 1); }
      timer = null;
    }
    // 16px slop (was 10px — forgiving of natural finger drift during hold)
    function moved(x, y) { return Math.abs(x - sx) > 16 || Math.abs(y - sy) > 16; }
    card.addEventListener('touchstart', function (e) {
      var t = e.touches[0]; start(t.clientX, t.clientY, e.target);
    }, { passive: true });
    card.addEventListener('touchmove', function (e) {
      if (timer && moved(e.touches[0].clientX, e.touches[0].clientY)) cancel();
    }, { passive: true });
    card.addEventListener('touchend', cancel);
    card.addEventListener('touchcancel', cancel);
    card.addEventListener('mousedown', function (e) {
      if (e.button === 0) start(e.clientX, e.clientY, e.target);
    });
    card.addEventListener('mousemove', function (e) {
      if (timer && moved(e.clientX, e.clientY)) cancel();
    });
    card.addEventListener('mouseup', cancel);
    // NOTE: no mouseleave cancel — cursor briefly leaving the card during a
    // hold (common on small cards) must not kill the drag.
    card.addEventListener('contextmenu', function (e) { e.preventDefault(); });
  });
}

function beginDrag(uid, zone, cardEl, sx, sy) {
  if (dragState || !isDraggable(uid, zone)) return;
  var rect = cardEl.getBoundingClientRect();
  var ghost = cardEl.cloneNode(true);
  ghost.removeAttribute('id');
  ghost.classList.add('drag-ghost');
  ghost.classList.remove('just-drew');
  ghost.style.width = rect.width + 'px';
  ghost.style.left = rect.left + 'px';
  ghost.style.top = rect.top + 'px';
  // strip interactive children from the ghost so it never intercepts input
  ghost.querySelectorAll('button, a').forEach(function (b) { b.remove(); });
  document.body.appendChild(ghost);
  cardEl.classList.add('drag-src');
  dragState = { uid: uid, zone: zone, ghost: ghost, src: cardEl, sx: sx, sy: sy };
  // Safety timer: auto-cancel if the drop event is ever lost
  dragState.safetyTimer = setTimeout(function () { if (dragState) cleanupDrag(); }, 15000);
  document.body.classList.add('dragging');
  if (navigator.vibrate) { try { navigator.vibrate(30); } catch (e) {} }
  document.addEventListener('touchmove', docDragMove, { passive: false });
  document.addEventListener('touchend', docDragEnd);
  document.addEventListener('touchcancel', docDragCancel);
  document.addEventListener('mousemove', docDragMove);
  document.addEventListener('mouseup', docDragEnd);
}
function docDragMove(e) {
  if (!dragState) return;
  if (e.cancelable) e.preventDefault(); // stop scroll while dragging
  var x, y;
  if (e.touches && e.touches.length) { x = e.touches[0].clientX; y = e.touches[0].clientY; }
  else { x = e.clientX; y = e.clientY; }
  var g = dragState.ghost;
  g.style.left = (x - g.offsetWidth / 2) + 'px';
  g.style.top = (y - g.offsetHeight / 2) + 'px';
  updateDropHighlight(x, y);
}
function docDragEnd(e) {
  if (!dragState) return;
  var x, y;
  if (e.changedTouches && e.changedTouches.length) { x = e.changedTouches[0].clientX; y = e.changedTouches[0].clientY; }
  else { x = e.clientX; y = e.clientY; }
  var ds = dragState;
  cleanupDrag();
  // Only swallow the release click if the pointer actually moved (a real
  // drag) or the drop already acted (played/discarded the card). A plain
  // long-press tap that never moved must not eat the NEXT tap — that ate
  // the attacker tap after selecting a blocker in Defend.
  var moved = Math.abs(x - ds.sx) > 16 || Math.abs(y - ds.sy) > 16;
  var target = dropTargetAt(x, y);
  suppressNextClick = moved || target === 'field' || target === 'discard';
  if (target === 'field' && ds.zone === 'hand') {
    quickPlay(ds.uid); // same rules as the ▶ button
  } else if (target === 'discard') {
    discardFromDrag(ds.uid, ds.zone);
  }
  // else: released elsewhere — snap back (re-render restores the card)
}
function docDragCancel() { cleanupDrag(); }
function cleanupDrag() {
  var ds = dragState;
  dragState = null;
  if (ds && ds.safetyTimer) clearTimeout(ds.safetyTimer);
  if (ds && ds.ghost.parentNode) ds.ghost.parentNode.removeChild(ds.ghost);
  if (ds && ds.src) ds.src.classList.remove('drag-src');
  document.body.classList.remove('dragging');
  document.querySelectorAll('.drop-over').forEach(function (n) { n.classList.remove('drop-over'); });
  document.removeEventListener('touchmove', docDragMove);
  document.removeEventListener('touchend', docDragEnd);
  document.removeEventListener('touchcancel', docDragCancel);
  document.removeEventListener('mousemove', docDragMove);
  document.removeEventListener('mouseup', docDragEnd);
}
// Safety net: a drag can never get permanently stuck. If the drop event is
// lost (mouse released outside the window, automation glitch, etc.), the
// drag auto-cancels after 15s. Escape cancels immediately.
document.addEventListener('keydown', function (e) {
  if (e.key === 'Escape' && dragState) { cleanupDrag(); }
});
window.addEventListener('blur', function () { if (dragState) cleanupDrag(); });
function pointInRect(x, y, r) {
  return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
}
/* Drop targets live in the viewing player's zone ('.pzone.me' — in hotseat
   that's the active player, matching isDraggable). Field accepts hand cards;
   the discard pile accepts hand cards (when legal). Staging slots accept
   hand cards too — dropping on one plays the card to the field. */
function dropTargetAt(x, y) {
  var field = document.querySelector('#battlefield');
  var pile = document.querySelector('.pzone.me .discardpile');
  if (pile && pointInRect(x, y, pile.getBoundingClientRect())) return 'discard';
  var slots = document.querySelectorAll('.pzone.me .staging-slot');
  for (var i = 0; i < slots.length; i++) {
    if (pointInRect(x, y, slots[i].getBoundingClientRect())) return 'field';
  }
  if (field && pointInRect(x, y, field.getBoundingClientRect())) return 'field';
  return null;
}
function updateDropHighlight(x, y) {
  var t = dropTargetAt(x, y);
  var overSlot = false;
  document.querySelectorAll('.pzone.me .staging-slot').forEach(function (n) {
    var on = t === 'field' && pointInRect(x, y, n.getBoundingClientRect());
    n.classList.toggle('drop-over', on);
    if (on) overSlot = true;
  });
  document.querySelectorAll('#battlefield, .pzone.me .discardpile').forEach(function (n) {
    var isField = n.classList.contains('field');
    // the field only lights when hovered directly, not via a staging slot
    n.classList.toggle('drop-over', (t === 'field' && isField && !overSlot) || (t === 'discard' && !isField));
  });
}
/* Discard legality: hand cards only during end-phase discard-down;
   board cards have no legal drag-discard in v1 (card effects use their own UI). */
function discardFromDrag(uid, zone) {
  var me = meIndex();
  if (zone === 'hand' && discardMode && S.inst[uid].owner === me) {
    var nm = cname(uid);
    E.discard(S, me, uid);
    if (S.players[me].hand.length <= 7) discardMode = false;
    afterAction();
    popUp('Discarded <b>' + esc(nm) + '</b>.', null, { autoDismiss: 2000 });
    return;
  }
  popUp('You can only discard during your <b>end phase</b> (when you hold more than 7 cards) or when a card effect tells you to.', 'end');
}

/* One-time drag hint (replaces the old flip hint). */
function showFlipHintOnce() {
  try {
    if (localStorage.getItem('mythos_drag_hint')) return;
    localStorage.setItem('mythos_drag_hint', '1');
    setTimeout(function () {
      popUp('Tip: <b>long-press</b> a card in your hand, then drag it to your <b>field</b> or a <b>staging slot</b> to play it — new creatures wait in <b>staging</b> a turn first — or to the <b>discard pile</b>.', 'drag');
    }, 1500);
  } catch (e) {}
}

function boardCardHTML(uid, isFoe) {
  var it = S.inst[uid], d = Dd(uid);
  // Damaged = anything below its max: abominations by flesh damage,
  // characters by personal-sanity damage. Round 2 only flagged
  // abominations, so a hurt character's "San 1/5" rendered in the same
  // white as an undamaged one.
  var isDamaged = (d.type === 'Abomination' && (it.dmg || 0) > 0) ||
    (d.type === 'Character' && it.psan < it.maxPsan);
  var cls = 'bcard' + (it.feral ? ' feral' : '') + (it.psan <= 0 && d.type === 'Character' ? ' burned' : '') +
    (it.asleepUntil >= S.turn ? ' asleep' : '') +
    (isDamaged ? ' damaged' : '') +
    (d.type === 'Abomination' ? ' standee' : '');
  if (S.phase === 'attack' && S.attackers.some(function (a) { return a.uid === uid; })) cls += ' attacking';
  // Blocking is a Defend/Resolve visual only: phase-gate it, so a
  // blocker can never carry its blue ring into a later Draw/Main. The
  // selected-but-unassigned blocker gets a gold ring, also Defend-only.
  if ((S.phase === 'defend' || S.phase === 'resolve') && S.blockers && Object.keys(S.blockers).some(function (k) { return S.blockers[k] === uid; })) cls += ' blocking';
  if (S.phase === 'defend' && blockSel === uid) cls += ' blocksel';
  var front = '<img src="' + imgFor(uid) + '" alt="' + esc(d.name) + '">' +
    '<div class="bstats">' + statLineHTML(uid) + '</div>' +
    (it.feral ? '<div class="flag">FERAL</div>' : '') +
    (it.psan <= 0 && d.type === 'Character' ? '<div class="flag">BURNED OUT</div>' : '') +
    (it.asleepUntil >= S.turn ? '<div class="flag">ASLEEP</div>' : '');
  return flipWrap(uid, 'board', front, cls);
}

function charHTML(uid, isFoe) {
  var it = S.inst[uid];
  var leashed = S.players[it.controller].aboms.filter(function (a) {
    return S.inst[a].leashedTo === uid && !S.inst[a].feral;
  });
  return '<div class="char-group">' + boardCardHTML(uid, isFoe) +
    (leashed.length ? '<div class="leashed" title="Leashed to ' + esc(cname(uid)) + ': this abomination is bound to the character above — it attacks and blocks only through its handler, and goes feral (free, and dangerous) if the handler leaves play.">' + leashed.map(function (a) { return boardCardHTML(a, isFoe); }).join('') + '</div>' : '') +
    '</div>';
}

function handCardHTML(uid) {
  var d = Dd(uid), it = S.inst[uid];
  var cls = 'hcard' + (selHand === uid ? ' sel' : '');
  var playable = false;
  var inMain = S.phase === 'main' && S.active === meIndex();
  if (inMain) {
    if (d.type === 'Trap') playable = true;
    else { var c = E.canPlay(S, meIndex(), uid); playable = c.ok; }
    if (d.type === 'Ritual') { var ri = E.ritualInfo(S, meIndex(), uid); playable = ri.ok; }
  }
  // One uniform ▶ on EVERY hand card during Main phase. Round 2 only
  // rendered it when the card was playable, so affordable cards had a
  // green ▶ and the rest looked like plain clickable text with no Play
  // affordance at all. A card that can't be played yet gets the same ▶,
  // greyed — tapping it routes through quickPlay, which pops the
  // canPlay/ritual error and says WHY instead of doing nothing.
  var playBtn = inMain
    ? '<button class="playbtn' + (playable ? '' : ' playbtn-off') + '" data-play="' + uid + '" title="' + (playable ? 'Play now' : 'Why can\'t I play this?') + '" aria-label="Play ' + esc(d.name) + ' now">▶</button>'
    : '';
  return flipWrap(uid, 'hand',
    '<img src="' + imgFor(uid) + '" alt="' + esc(d.name) + '" title="' + esc(d.name) + '">' +
    '<div class="bstats">' + statLineHTML(uid) + '</div>',
    cls + (playable ? ' playable' : ''), playBtn);
}

/* Tap ▶ on a hand card: play it immediately. ONE behavior, same as the
   detail modal's Play button: when choices are needed, go straight to the
   choice UI (leash picker / ritual picker / targeting banner) — never the
   generic detail modal, which made ▶ sometimes play and sometimes just
   open a card view. */
function quickPlay(uid) {
  var me = meIndex(), d = Dd(uid);
  if (!(S.phase === 'main' && S.active === me)) { popUp('Play cards during your <b>Main phase</b>.', 'main'); return; }
  var r;
  if (d.type === 'Trap') {
    r = E.setTrap(S, me, uid);
    if (!r.ok) popUp(esc(r.error), 'traps'); else delete flipped[uid];
    return afterAction();
  }
  if (d.type === 'Ritual') { ritualModal(uid); return; }
  var c = E.canPlay(S, me, uid);
  if (!c.ok) { popUp(esc(c.error), 'main'); return; }
  if (c.need === 'target') { targeting = { kind: 'play', uid: uid, spec: c.targetSpec, label: cname(uid) }; return refresh(); }
  if (c.need === 'leash' || c.need === 'mole' || c.need === 'boardsplit') return leashModal(uid, c);
  r = E.playCard(S, me, uid, {});
  if (!r.ok) popUp(esc(r.error), null); else delete flipped[uid]; // a played card enters face-up
  afterAction();
}

function meIndex() { return mode === 'ai' ? 0 : S.active; }
function defenderIndex() { return mode === 'ai' ? 0 : 1 - S.active; }

/* Going feral snaps the leash and the creature immediately deals its Power
 * to its owner's sanity (round 7, bug D6: two matches ended on the spot
 * with no warning — a P10 Glass Cliff at 1 sanity). When the snap hit
 * would kill the owner, warn in the detail modal and require a second tap,
 * in the same pattern as the ritual lethal-cost warning. Non-lethal feral
 * commits straight away, as before. */
function confirmFeral(uid) {
  var me = meIndex();
  var dmg = E.feralDamage(S, uid);
  var san = S.players[me].sanity;
  if (san - dmg > 0) { E.upkeepAction(S, S.active, uid, false, false); afterAction(); return; }
  openDetail(uid, 'board');
  el('detail-body').innerHTML = '<h3>⚠ This will kill you</h3><p>Going feral will deal <b>' + dmg + '</b> damage to your sanity (the leash snaps — ' + esc(cname(uid)) + ' hits you for its Power' + (S.inst[uid].def === 36 ? ', doubled — Shadow IT was never approved' : '') + '). You are at ' + san + ' sanity, so the match ends now.</p><div class="dbtns"><button data-f="go">Do it anyway</button><button data-f="x">Cancel</button></div>';
  el('detail-body').querySelectorAll('[data-f]').forEach(function (bb) {
    bb.onclick = function () {
      if (bb.getAttribute('data-f') === 'x') { closeDetail(); return; }
      E.upkeepAction(S, S.active, uid, false, false);
      afterAction();
    };
  });
}

function upkeepHTML(pi) {
  var list = E.upkeepList(S, pi);
  if (!list.length) return '<div class="upkeep">No upkeeps due. <button id="btn-next2">Next →</button></div>';
  var hasStaple = S.players[pi].arts.some(function (a) { return S.inst[a].def === 49; });
  var h = '<div class="upkeep"><b>Upkeep — pay or let it go feral:</b><div class="urow">';
  list.forEach(function (u) {
    var c = E.effUpkeep(S, u);
    h += '<span class="uitem"><img class="mini" src="' + imgFor(u) + '"> ' + esc(cname(u)) + ' (' + c + '◈) ' +
      '<button data-act="pay" data-uid="' + u + '">Pay</button>' +
      '<button data-act="skip" data-uid="' + u + '">Feral</button>' +
      (hasStaple && !S.players[pi].staplerUsed && c > 0 ? '<button data-act="staple" data-uid="' + u + '">📎 −1</button>' : '') +
      '</span>';
  });
  return h + '</div></div>';
}

function midBarHTML() {
  var h = '';
  if (S.attackers.length) {
    h += '<div class="combat">Attackers: ' + S.attackers.map(function (a) {
      var t = a.target.kind === 'player' ? esc(S.players[a.target.player].name) + "'s sanity" : esc(cname(a.target.uid));
      var blk = S.blockers[a.uid];
      return '<span class="atk" data-uid="' + a.uid + '" data-zone="board">' + esc(cname(a.uid)) + ' → ' + t +
        (blk ? ' <b>blocked by ' + esc(cname(blk)) + '</b>' : ' <i>unblocked</i>') + '</span>';
    }).join(' · ') + '</div>';
  }
  if (targeting) {
    if (targeting.spec === 'own_discard') h += '<div class="target-banner">Choose a card from <b>your discard pile</b> for <b>' + esc(targeting.label) + '</b> (2◈) <button id="btn-cancel-target">Cancel</button></div>';
    else h += '<div class="target-banner">Choose a target for <b>' + esc(targeting.label) + '</b> (click a highlighted card) <button id="btn-cancel-target">Cancel</button></div>';
  }
  // A selected blocker is shown in-flow (round 5, bug 8): the toast alone
  // is transient, and a center-screen popup must never be the only place
  // the selection state lives.
  if (blockSel) h += '<div class="target-banner">Blocker: <b>' + esc(cname(blockSel)) + '</b> selected — now click an attacker.</div>';
  // Discard prompt is an End-phase visual only — gate it, so it can never
  // survive a phase change into a later turn the way a stale banner could.
  if (discardMode && S.phase === 'end') h += '<div class="target-banner">Discard down to 7 — click cards in your hand.</div>';
  return h;
}

/* ---------------- events ---------------- */
function bindBoard() {
  var cards = el('board').querySelectorAll('[data-uid]');
  cards.forEach(function (c) {
    c.onclick = function (ev) { ev.stopPropagation(); onCardClick(c.getAttribute('data-uid'), c.getAttribute('data-zone')); };
  });
  bindDrag(el('board'));
  // quick-play buttons: tap ▶ to play immediately (never flips — long-press opts out)
  el('board').querySelectorAll('[data-play]').forEach(function (b) {
    b.onclick = function (ev) {
      ev.stopPropagation();
      if (suppressNextClick) { suppressNextClick = false; return; }
      quickPlay(b.getAttribute('data-play'));
    };
  });
  var ups = el('board').querySelectorAll('[data-act]');
  ups.forEach(function (b) {
    b.onclick = function (ev) {
      ev.stopPropagation();
      var u = b.getAttribute('data-uid'), act = b.getAttribute('data-act');
      if (act === 'staple') E.upkeepAction(S, S.active, u, true, true);
      else if (act === 'skip') { confirmFeral(u); return; } // warns first when lethal (round 7, bug D6); it calls afterAction itself
      else E.upkeepAction(S, S.active, u, act === 'pay', false);
      afterAction();
    };
  });
  var nb = el('btn-next2'); if (nb) nb.onclick = onNextPhase;
  var ct = el('btn-cancel-target'); if (ct) ct.onclick = function () { targeting = null; closePileModal(); refresh(); };
}

function bindCardZoom() {
  // shift-click or long-press shows zoom; simple: double-click zooms
  el('board').querySelectorAll('img').forEach(function (img) {
    img.ondblclick = function (ev) { ev.stopPropagation(); zoomCard(img.getAttribute('src')); };
  });
}
function zoomCard(src) {
  el('zoom-img').setAttribute('src', src);
  el('zoom').style.display = 'flex';
}
function closeZoom() { el('zoom').style.display = 'none'; }

function attackWhyNot(uid) {
  var it = S.inst[uid];
  if (it.zone === 'staging') return 'still in staging — it advances to the battlefield at the start of your next turn';
  if (it.zone !== 'board' || it.feral) return 'It\'s feral — re-leash it during your Main phase.';
  if (it.justEntered) return 'Summoning sickness — it just entered play this turn.';
  if (E.effPower(S, uid) <= 0) return 'It has 0 power and cannot attack.';
  return 'It cannot attack right now.';
}

function onCardClick(uid, zone) {
  if (suppressNextClick) { suppressNextClick = false; return; } // long-press release: swallow
  if (S.winner != null) return;
  var me = meIndex();
  // The sleep prompt is a pending decision, but its targets live on the
  // board — a board tap is how you pick one (round 7, bug D4). A tap on a
  // legal character fires the decision; a tap anywhere else says so and
  // keeps the prompt alive. Every other pending modal swallows board taps.
  if (S.pending && S.pending.kind === 'sleep_pick' && S.pending.player === me) {
    var sit = S.inst[uid];
    var isChar = sit && Dd(uid).type === 'Character' && (sit.zone === 'board' || sit.zone === 'staging');
    if (isChar && E.legalTargets(S, me, 'any_char').indexOf(uid) >= 0) {
      E.decide(S, { uid: uid });
      return afterAction();
    }
    toast('That is not a legal target — pick a highlighted character, or None.');
    return;
  }
  // pending decision modals handle their own clicks
  if (S.pending && S.pending.player === me) return; // modal is up
  if (targeting) {
    var spec = targeting.spec;
    var ok = E.legalTargets(S, me, spec).indexOf(uid) >= 0;
    if (ok) return fireTargeted(uid);
    // Invalid target (round 5, bug 4): the old code silently cancelled
    // targeting, so the card stayed in hand with no explanation. Say so
    // and KEEP the prompt alive — the player can pick a valid target or
    // Cancel. No refresh: the board (and its target highlights) already
    // shows the prompt.
    toast('That is not a legal target for ' + targeting.label + ' — pick a highlighted card, or Cancel.');
    return;
  }
  if (discardMode && zone === 'hand' && S.inst[uid].owner === me) {
    E.discard(S, me, uid);
    if (S.players[me].hand.length <= 7) { discardMode = false; }
    return afterAction();
  }
  // attack phase: active player declares attackers (click to toggle)
  // In attack phase, clicking ANY of your board cards is an attack action —
  // never fall through to the detail modal (that's what confused playtesters).
  if (S.phase === 'attack' && zone === 'board' && S.active === me) {
    var it = S.inst[uid];
    if (it.controller === me) {
      if (Dd(uid).type !== 'Abomination') {
        popUp('Only <b>Abominations</b> attack. Characters hold the line (and fuel rituals).', 'attack');
        return;
      }
      // toggle: click a declared attacker to stand it down
      var already = S.attackers.some(function (a) { return a.uid === uid; });
      if (already) {
        var ru = E.undeclareAttacker(S, me, uid);
        if (!ru.ok) { popUp(esc(ru.error), 'attack'); refresh(); return; }
        return afterAction();
      }
      if (E.canAttack(S, uid)) {
        var r = E.declareAttacker(S, me, uid, { kind: 'player', player: 1 - me });
        if (!r.ok) { popUp(esc(r.error), 'attack'); refresh(); return; }
        return afterAction();
      }
      // Rejected (e.g. summoning sickness): re-render so the red
      // "attacking" highlight — derived from S.attackers — cannot linger
      // on a creature that was never declared.
      popUp(esc(attackWhyNot(uid)), 'attack'); refresh(); return;
    }
  }
  // defend phase: defender clicks own creature to select, then an attacker to assign.
  // Defend messaging is all non-blocking toasts: the old step-1 notice was a
  // full-screen modal that blocked board clicks for 2.5s while telling the
  // user to click an attacker, and a failed step-2 fell through to the
  // detail modal — both stranded the block. A block-intent click never
  // opens the detail modal; it succeeds, or explains why it didn't.
  if (S.phase === 'defend' && zone === 'board' && S.attackers.length) {
    var di = defenderIndex(), it2 = S.inst[uid];
    // 1. click one of the defender's creatures to select it as the blocker
    if (it2.controller === di && E.canBlock(S, uid)) {
      blockSel = uid;
      // No toast here: the midbar already renders "Blocker: X selected —
      // now click an attacker." A second copy as a bottom pill duplicated
      // the message and covered the play area (round 7). One source of truth.
      refresh(); return;
    }
    // 2. click an attacker (battlefield card OR the Attackers-list line —
    // both carry data-uid/data-zone="board" and land here) to assign it
    if (it2.controller === S.active) {
      if (!blockSel) { toast('Click one of your creatures first to select it as a blocker, then click this attacker.'); return; }
      var atk = S.attackers.filter(function (a) { return a.uid === uid; })[0];
      if (!atk) { toast('That card is not attacking — click one of the attacking cards.'); return; }
      if (!E.canBlock(S, blockSel)) {
        toast('The selected blocker can no longer block — pick another creature.');
        blockSel = null; refresh(); return;
      }
      var r2 = E.declareBlocker(S, di, blockSel, uid);
      if (!r2.ok) { toast(r2.error); return; } // keep blockSel: retry on another attacker
      blockSel = null;
      return afterAction();
    }
  }
  // A foe staging card has no detail view on a plain tap: the tap is
  // reserved for picking it as a target (round 7, bug D4). Its face and
  // stats are already visible on the card itself (round 13: staging is
  // face-up on both sides), so skipping the modal hides nothing.
  if (zone === 'staging' && S.inst[uid].controller !== me) return;
  openDetail(uid, zone);
}

function fireTargeted(targetUid) {
  var t = targeting; targeting = null;
  closePileModal(); // a discard-pile pick closes its modal (round 16)
  var me = meIndex(), r;
  if (t.kind === 'play') r = E.playCard(S, me, t.uid, { target: targetUid });
  else if (t.kind === 'activate') r = E.activate(S, me, t.uid, targetUid);
  else if (t.kind === 'ritual') {
    var extra = t.extra || {}; extra.target = targetUid;
    r = E.performRitual(S, me, t.uid, extra);
  }
  if (!r.ok) popUp(esc(r.error), t.kind === 'ritual' ? 'rituals' : null);
  afterAction();
}

/* detail modal */
function markDetailNarrow() {
  // JS fallback for the <=600px stacked detail layout (see the
  // .detail-narrow rules in style.css): if a browser reports orientation
  // wrong, the portrait media query may not match, so mark narrow layouts
  // by width as well. Called by every path that opens #detail.
  var n = el('detail');
  if (!n) return;
  if (window.innerWidth <= 600) n.classList.add('detail-narrow');
  else n.classList.remove('detail-narrow');
}
function openDetail(uid, zone) {
  var d = Dd(uid), it = S.inst[uid], me = meIndex();
  detailZone = zone; // remember the zone: Flip re-opens the modal, and the
  // action buttons below depend on it (round 7, bug D1)
  markDetailNarrow();
  var h = flipWrap(uid, 'detail',
    '<img class="zoomable" src="' + imgFor(uid) + '" alt="' + esc(d.name) + '">',
    'dcard' + (d.type === 'Character' && it.zone === 'board' && it.psan <= 0 ? ' burned' : ''));
  h += '<div class="dinfo"><h3>' + esc(d.name) + '</h3>';
  if (d.title) h += '<div class="dtitle">' + esc(d.title) + '</div>';
  // Same red treatment as the board caption for a damaged card.
  var dtypeDamaged = (d.type === 'Abomination' && (it.dmg || 0) > 0) ||
    (d.type === 'Character' && it.psan < it.maxPsan);
  h += '<div class="dtype' + (dtypeDamaged ? ' damaged' : '') + '">' + esc(d.type) + ' · ' + esc(statLine(uid)) + '</div>';
  h += '<p class="drules">' + esc(d.rules || '—') + '</p>';
  if (d.type === 'Character' && it.zone === 'board' && it.asleepUntil >= S.turn)
    h += '<p class="dnote">💤 ASLEEP — cannot attack, block, or use abilities until it wakes. It still provides Control for leashes.</p>';
  if (d.type === 'Character' && it.zone === 'board' && it.psan <= 0)
    h += '<p class="dnote">∅ BURNED OUT — cannot attack, block, or use abilities, and cannot take new leashes. It can still be sacrificed as ritual fuel.</p>';
  if (it.zone === 'staging')
    h += '<p class="dnote">⏳ STAGING — summoning sickness: cannot attack or block. Advances to the battlefield at the start of your next turn.</p>';
  if (d.flavor) h += '<p class="dflavor">' + esc(d.flavor) + '</p>';
  h += '<div class="dbtns">';
  var mine = it.controller === me || (zone === 'hand' && it.owner === me);
  if (zone === 'hand' && it.owner === me && S.phase === 'main' && S.active === me) {
    if (d.type === 'Trap') h += '<button data-m="settrap">Set trap (' + d.cost + '◈)</button>';
    else if (d.type === 'Ritual') { var ri = E.ritualInfo(S, me, uid); h += '<button data-m="ritual"' + (ri.ok ? '' : ' disabled title="' + esc(ri.error || 'Cannot perform ritual') + '"') + '>Perform ritual</button>' + (ri.ok ? '' : '<div class="btn-why">' + esc(ri.error || '') + '</div>'); }
    else { var c = E.canPlay(S, me, uid); h += '<button data-m="play"' + (c.ok ? '' : ' disabled title="' + esc(c.error || 'Cannot play now') + '"') + '>Play (' + E.playCost(S, me, d.id) + '◈)</button>' + (c.ok ? '' : '<div class="btn-why">' + esc(c.error || '') + '</div>'); }
  }
  if (zone === 'board' && it.controller === me) {
    var ab = E.activatedInfo(S, uid);
    if (ab && S.phase === 'main' && S.active === me) {
      // Round 16: an asleep / burned-out character's Use button used to
      // open the targeting prompt anyway — the modal text says it "cannot
      // attack, block, or use abilities". Gate on abilReady (the engine
      // already refuses in MYTHOS.activate, but the UI opened targeting
      // before ever calling it). A disabled button + reason, same pattern
      // as the Play / ritual buttons above.
      if (E.abilReady(S, uid)) h += '<button data-m="activate">Use: ' + esc(ab.name) + '</button>';
      else {
        var abilWhy = it.psan <= 0 ? 'Burned out — cannot use abilities.' :
          (it.asleepUntil >= S.turn ? 'Asleep — cannot use abilities until it wakes.' :
          'Buried in red tape — cannot use abilities.');
        h += '<button disabled title="' + esc(abilWhy) + '">Use: ' + esc(ab.name) + '</button><div class="btn-why">' + esc(abilWhy) + '</div>';
      }
    }
    if (it.feral && S.phase === 'main') h += '<button data-m="releash">Re-leash (2◈)</button>';
    if (d.type === 'Abomination' && S.phase === 'attack' && S.active === me && E.canAttack(S, uid))
      h += '<button data-m="attack">Attack</button>';
  }
  h += '<button data-m="flip">🔄 Flip</button>';
  h += '<button data-m="close">Close</button></div></div>';
  el('detail-body').innerHTML = h;
  el('detail').style.display = 'flex';
  bindDrag(el('detail-body'));
  el('detail-body').querySelectorAll('[data-m]').forEach(function (b) {
    b.onclick = function () { detailAction(b.getAttribute('data-m'), uid, zone); };
  });
  el('detail-body').querySelector('.zoomable').ondblclick = function (e) { e.stopPropagation(); zoomCard(imgFor(uid)); };
}
function closeDetail() { el('detail').style.display = 'none'; }

function detailAction(m, uid, zone) {
  var me = meIndex(), r;
  if (m === 'close') return closeDetail();
  if (m === 'flip') { toggleFlip(uid); return; } // stay open so they can see both sides
  if (m === 'settrap') { r = E.setTrap(S, me, uid); if (!r.ok) popUp(esc(r.error), 'traps'); else delete flipped[uid]; closeDetail(); return afterAction(); }
  if (m === 'play') {
    var c = E.canPlay(S, me, uid);
    if (!c.ok) { popUp(esc(c.error), 'main'); return; }
    if (c.need === 'target') { targeting = { kind: 'play', uid: uid, spec: c.targetSpec, label: cname(uid) }; closeDetail(); return refresh(); }
    if (c.need === 'leash' || c.need === 'mole' || c.need === 'boardsplit') return leashModal(uid, c);
    r = E.playCard(S, me, uid, {});
    if (!r.ok) popUp(esc(r.error), null); else delete flipped[uid]; // a played card enters face-up
    closeDetail(); return afterAction();
  }
  if (m === 'activate') {
    var ab = E.activatedInfo(S, uid);
    // Defense in depth for the openDetail gate above: never open the
    // targeting prompt for a character that cannot use abilities right now.
    if (!E.abilReady(S, uid)) { popUp('That character cannot use abilities right now.', null); return; }
    if (ab.target) {
      targeting = { kind: 'activate', uid: uid, spec: ab.target, label: ab.name };
      closeDetail();
      refresh();
      // Reclamation targets live in the discard pile, not on the board
      // (round 16): open the pile modal as the picker — the banner alone
      // left the player with no highlighted card to click.
      if (ab.target === 'own_discard') showPile(me, 'discard');
      return;
    }
    r = E.activate(S, me, uid);
    if (!r.ok) popUp(esc(r.error), null);
    closeDetail(); return afterAction();
  }
  if (m === 'ritual') return ritualModal(uid);
  if (m === 'releash') {
    var chars = S.players[me].chars.filter(function (x) {
      return E.freeControl(S, x) >= (Dd(uid).leash || 0);
    });
    if (!chars.length) { popUp('No character with free Control to leash to.', 'leash'); return; }
    // pick first with room (v1)
    r = E.releash(S, me, uid, chars[0]);
    if (!r.ok) popUp(esc(r.error), 'leash');
    closeDetail(); return afterAction();
  }
  if (m === 'attack') {
    closeDetail();
    r = E.declareAttacker(S, me, uid, { kind: 'player', player: 1 - me });
    if (!r.ok) popUp(esc(r.error), 'attack');
    return afterAction();
  }
}

function leashModal(uid, chk) {
  var opts = chk.leashOptions;
  // Round 16: NO single-option fast path. The old code auto-played when
  // exactly one character had room, so the abomination "went straight in
  // with no leash prompt" and the player never saw which handler took it
  // or the free-Control count. Always show the picker.
  markDetailNarrow();
  if (chk.need === 'boardsplit') {
    // The Board splits its 3 leash across characters with free Control.
    // The old modal only offered single-character buttons, and picking
    // one called playCard with leashTo — which playCard rejects for The
    // Board, refunding with an error. A human could never play The Board.
    // Allocate 1 at a time, then Confirm.
    var alloc = {}, rem = 3;
    var freeDisp = function (c) { return Math.max(0, E.freeControl(S, c)); };
    var renderSplit = function () {
      var h = '<h3>Leash ' + esc(cname(uid)) + ' to:</h3><p>Split its 3 leash across characters with free Control — <b>' + rem + '</b> left to assign.</p><div class="dbtns">';
      opts.forEach(function (o, i) {
        var a = alloc[o.char] || 0;
        var room = freeDisp(o.char) - a;
        h += '<button data-i="s' + i + '"' + (rem <= 0 || room <= 0 ? ' disabled' : '') + '>+1 ' + esc(cname(o.char)) + ' [' + freeDisp(o.char) + ' free' + (a ? ', ' + a + ' assigned' : '') + ']</button>';
      });
      h += '</div><div class="dbtns"><button data-i="go"' + (rem > 0 ? ' disabled' : '') + '>Confirm split</button><button data-i="reset">Reset</button><button data-i="x">Cancel</button></div>';
      el('detail-body').innerHTML = h;
      el('detail').style.display = 'flex';
      el('detail-body').querySelectorAll('[data-i]').forEach(function (b) {
        b.onclick = function () {
          var k = b.getAttribute('data-i');
          if (k === 'x') { closeDetail(); return; }
          if (k === 'reset') { alloc = {}; rem = 3; renderSplit(); return; }
          if (k === 'go') {
            var split = opts.filter(function (o) { return alloc[o.char]; }).map(function (o) { return { char: o.char, n: alloc[o.char] }; });
            var r = E.playCard(S, meIndex(), uid, { split: split });
            if (!r.ok) popUp(esc(r.error), 'leash'); else delete flipped[uid];
            closeDetail(); afterAction(); return;
          }
          if (k.charAt(0) === 's') {
            var o = opts[+k.slice(1)];
            if (rem > 0 && (freeDisp(o.char) - (alloc[o.char] || 0)) > 0) { alloc[o.char] = (alloc[o.char] || 0) + 1; rem--; renderSplit(); }
          }
        };
      });
    };
    renderSplit();
    return;
  }
  var h = '<h3>Leash ' + esc(cname(uid)) + ' to:</h3><div class="dbtns">';
  opts.forEach(function (o, i) {
    h += '<button data-i="' + i + '">' + esc(cname(o.char)) + (o.foe ? ' (ENEMY — infiltration)' : '') + ' [' + E.freeControl(S, o.char) + ' free]</button>';
  });
  h += '<button data-i="x">Cancel</button></div>';
  el('detail-body').innerHTML = h;
  el('detail').style.display = 'flex';
  el('detail-body').querySelectorAll('[data-i]').forEach(function (b) {
    b.onclick = function () {
      var i = b.getAttribute('data-i');
      if (i === 'x') { closeDetail(); return; }
      var r = E.playCard(S, meIndex(), uid, { leashTo: opts[+i].char });
      if (!r.ok) popUp(esc(r.error), 'leash'); else delete flipped[uid];
      closeDetail(); afterAction();
    };
  });
}

function ritualModal(uid) {
  var me = meIndex(), info = E.ritualInfo(S, me, uid);
  if (!info.ok) { popUp(esc(info.error), 'rituals'); return; }
  markDetailNarrow();
  var h = '<h3>Perform ' + esc(cname(uid)) + ' (' + info.cost + '◈)</h3>';
  h += '<p>Site: <b>' + esc(cname(info.site)) + '</b></p>';
  h += '<p>Sacrifice which burned-out character?</p><div class="dbtns">';
  info.fuel.forEach(function (f, i) { h += '<button data-f="' + i + '">' + esc(cname(f)) + '</button>'; });
  h += '</div><div class="dbtns"><button data-f="x">Cancel</button></div>';
  el('detail-body').innerHTML = h;
  el('detail').style.display = 'flex';
  function doRitual(extra) {
    var r = E.performRitual(S, me, uid, extra);
    if (!r.ok) popUp(esc(r.error), 'rituals');
    closeDetail(); afterAction();
  }
  el('detail-body').querySelectorAll('[data-f]').forEach(function (b) {
    b.onclick = function () {
      var i = b.getAttribute('data-f');
      if (i === 'x') { closeDetail(); return; }
      var extra = { sac: info.fuel[+i] };
      if (info.need) {
        var tg = E.legalTargets(S, me, info.targetSpec);
        if (!tg.length) { popUp('No legal target for this ritual.', 'rituals'); return; }
        // Tender Offer: pick juiciest; Pivot: first two (v1 simplification)
        extra.target = tg[0];
        if (info.targetSpec === 'any_abom' && tg[1]) extra.target2 = tg[1];
        // Tender Offer leash: first char with room
        var lc = 0;
        try { lc = cardDef(S.inst[extra.target].def).leash || 0; } catch (e) {}
        var cs = S.players[me].chars.filter(function (x) { return E.freeControl(S, x) >= lc; });
        if (cs[0]) extra.leashTo = cs[0];
      }
      // Lethal cost (round 5, bug 3): paying the cost kills you BEFORE
      // the ritual resolves (payCost -> checkWin runs first in
      // performRitual), so the ritual would be eaten silently. Warn and
      // require an explicit second tap — never commit silently.
      if (S.players[me].sanity - info.cost <= 0) {
        el('detail-body').innerHTML = '<h3>⚠ This will kill you</h3><p>Paying ' + info.cost + '◈ leaves you at 0 sanity — the match ends <b>before</b> the ritual resolves, so it gives no credit.</p><div class="dbtns"><button data-f="go">Do it anyway</button><button data-f="x">Cancel</button></div>';
        el('detail-body').querySelectorAll('[data-f]').forEach(function (bb) {
          bb.onclick = function () {
            if (bb.getAttribute('data-f') === 'x') { closeDetail(); return; }
            doRitual(extra);
          };
        });
        return;
      }
      doRitual(extra);
    };
  });
}

/* pending decisions */
function renderPending() {
  var pd = S.pending, me = meIndex();
  if (!pd || pd.player !== me) { el('pending').style.display = 'none'; return; }
  var h = '<div class="pending-box">';
  if (pd.kind === 'temp') {
    h += '<h3>The Temp\'s contract is up.</h3><div class="dbtns"><button data-p="pay">Pay 1◈ — stays</button><button data-p="ret">Return to hand</button></div>';
  } else if (pd.kind === 'hr') {
    h += '<h3>HR Complaint!</h3><p>Sacrifice ' + esc(cname(pd.attackerUid)) + ' or pay 3◈ settlement.</p><div class="dbtns"><button data-p="pay">Pay 3◈</button><button data-p="sac">Sacrifice</button></div>';
  } else if (pd.kind === 'wisp_discard') {
    h += '<h3>Reply-All Wisp: discard a card.</h3><div class="dbtns">' + S.players[me].hand.map(function (u) {
      return '<button data-p="w" data-u="' + u + '">' + esc(cname(u)) + '</button>';
    }).join('') + '</div>';
  } else if (pd.kind === 'coffee') {
    h += '<h3>Coffee Elemental: a character gains 1 personal sanity.</h3><div class="dbtns">' +
      S.players[me].chars.map(function (u) { return '<button data-p="c" data-u="' + u + '">' + esc(cname(u)) + '</button>'; }).join('') +
      '<button data-p="cskip">Skip</button></div>';
  } else if (pd.kind === 'fulltimer') {
    h += '<h3>Promote The Intern into The Full-Timer (+3/+3)?</h3><div class="dbtns"><button data-p="yes">Promote</button><button data-p="no">Decline</button></div>';
  } else if (pd.kind === 'restructurer') {
    var locs = S.players[0].locs.concat(S.players[1].locs);
    h += '<h3>The Restructurer: destroy a Location?</h3><div class="dbtns">' +
      locs.map(function (u) { return '<button data-p="r" data-u="' + u + '">' + esc(cname(u)) + '</button>'; }).join('') +
      '<button data-p="rskip">None</button></div>';
  } else if (pd.kind === 'mimic') {
    h += '<h3>Mailroom Mimic: top card of your deck?</h3><div class="dbtns"><button data-p="keep">Leave it</button><button data-p="bottom">File to bottom</button></div>';
  } else if (pd.kind === 'auditor') {
    h += '<h3>The Auditor reviews the enemy hand:</h3><div class="audit">' +
      S.players[1 - me].hand.map(function (u) { return '<img class="mini" src="' + imgFor(u) + '" title="' + esc(cname(u)) + '">'; }).join('') +
      '</div><div class="dbtns"><button data-p="ok">Noted</button></div>';
  } else if (pd.kind === 'sleep_pick') {
    // Every legal target is named here: board characters on both sides
    // AND staging characters on both sides (round 14 — the old list named
    // your own staging only, so a foe waiting in staging had no button,
    // and the prompt backdrop blocked tapping its card). Tapping a
    // highlighted card on the board also works: the backdrop lets clicks
    // through for this decision only (see renderPending).
    var legal = E.legalTargets(S, me, 'any_char');
    var chars = S.players[0].chars.concat(S.players[1].chars)
      .concat(S.players[0].staging.filter(function (u) { return Dd(u).type === 'Character'; }))
      .concat(S.players[1].staging.filter(function (u) { return Dd(u).type === 'Character'; }))
      .filter(function (u) { return legal.indexOf(u) >= 0; });
    h += '<h3>Choose a character to fall asleep (or tap a highlighted card):</h3><div class="dbtns">' +
      chars.map(function (u) { return '<button data-p="s" data-u="' + u + '">' + esc(cname(u)) + '</button>'; }).join('') +
      '<button data-p="sskip">None</button></div>';
  }
  h += '</div>';
  var box = el('pending');
  box.innerHTML = h; box.style.display = 'flex';
  // Round 15: this was 'block', which broke the flex centering in
  // style.css (#pending is display:flex, align/justify center) and docked
  // every choice prompt top-left over the nav bar and left battlefield
  // cards. Same bug the auth-modal comment warns about — never 'block'.
  // Sleep targeting is the one pending decision whose targets live on the
  // board: the full-screen #pending backdrop used to swallow every board
  // tap, so a foe staging card could never be picked by tapping it even
  // though the D4 handler for it existed (round 14). Let clicks fall
  // through to the board for sleep_pick only — the dialog itself stays
  // clickable. Next is already engine-guarded while a decision is pending
  // (nextPhase refuses), so no phase can advance under the prompt.
  box.classList.toggle('click-through', pd.kind === 'sleep_pick');
  box.querySelectorAll('[data-p]').forEach(function (b) {
    b.onclick = function () {
      var k = b.getAttribute('data-p'), u = b.getAttribute('data-u');
      var map = { pay: 'pay', ret: 'return', sac: 'sacrifice', yes: { take: true }, no: { take: false }, keep: { toBottom: false }, bottom: { toBottom: true }, ok: true, cskip: { uid: null }, rskip: { uid: null }, sskip: { uid: null } };
      var choice = map[k] !== undefined ? map[k] : { uid: u };
      E.decide(S, choice);
      afterAction();
    };
  });
}

/* ---------------- flow ---------------- */
function onNextPhase() {
  // Round 16: the phase-intro popup is informational — the phase has
  // already started — but Next stayed clickable under it, so one click
  // skipped the whole Main phase before the player acted. Next does
  // nothing until the intro is dismissed.
  if (phaseIntroOpen) { toast('Dismiss the phase intro first — then Next.'); return; }
  // Round 7, bug D3: a Next click during the AI's turn must never advance
  // the phase machine — one queued click skipped the player's whole Defend
  // interaction (13 unblocked damage). The only exception is the AI's
  // Defend phase, where the human IS the defender and Next is the
  // legitimate way out of it. (nextPhase itself stays unguarded: aiStep
  // calls it directly for the AI's own advancement.)
  if (mode === 'ai' && S.active === aiIdx && S.phase !== 'defend') return;
  var r = E.nextPhase(S);
  if (!r.ok) { popUp(esc(r.error), S.phase || null); return; }
  if (r.tally) toast(r.tally); // stage-end tally: no silent stat changes
  // entering end phase: may need discards
  if (S.phase === 'end' && S.players[S.active].hand.length > 7 && S.active === meIndex()) discardMode = true;
  // vs AI: the AI defends for itself the moment the human's attack phase ends
  if (S.phase === 'defend' && mode === 'ai' && S.active !== aiIdx && S.attackers.length && !S.winner && !S.pending) {
    AI.assignBlockers(S, aiIdx);
  }
  afterAction();
}

function onResolveCombat() {
  if (mode === 'ai' && S.active === 0 && S.attackers.length) AI.assignBlockers(S, 1);
  var r = E.resolveCombat(S);
  if (!r.ok) { popUp(esc(r.error), 'resolve'); return; }
  afterAction();
}

function afterAction() {
  closeDetail();
  targeting = null;
  if (S.phase !== 'defend') blockSel = null;
  if (S.winner != null) return refresh();
  renderPending();
  if (S.pending && S.pending.player === meIndex()) { refresh(); return; } // modal up, wait
  refresh();
}

/* ---------------- draw animations ----------------
 * Card backs fly from the drawing player's deck pile to their hand (~600ms),
 * queued so multiple draws play sequentially. The human's drawn card glows
 * on landing; opponent draws stay face-down — no identity leaks. */
var drawQueue = [];
var drawAnimating = false;
function uidHash(u) { var h = 0; u = String(u); for (var i = 0; i < u.length; i++) h = (h * 31 + u.charCodeAt(i)) | 0; return Math.abs(h); }

function announceDraws() {
  if (!S || !S.lastDrawn) return;
  var d = S.lastDrawn;
  S.lastDrawn = null;
  if (!d.uids || !d.uids.length) return;
  var isMe = d.player === meIndex();
  // Always announce the draw visibly — the phase intro popup only shows once
  // per game, so without this the draw is silent on later turns.
  if (isMe && S.phase === 'draw') {
    var names = d.uids.map(function (u) { return cname(u); }).join(', ');
    toast('Draw phase — you draw: ' + names);
  }
  d.uids.forEach(function (uid) { drawQueue.push({ player: d.player, uid: uid, isMe: isMe }); });
  pumpDrawQueue();
}
function pumpDrawQueue() {
  if (drawAnimating || !drawQueue.length) return;
  // Don't play the animation under a modal pop-up — wait until it's dismissed
  // so the user actually sees the card fly.
  if (el('popup').style.display !== 'none') {
    setTimeout(pumpDrawQueue, 300);
    return;
  }
  drawAnimating = true;
  var d = drawQueue.shift();
  animateDraw(d, function () {
    drawAnimating = false;
    // brief beat before the next card so multiples read as a sequence
    setTimeout(pumpDrawQueue, 120);
  });
}
function animateDraw(d, done) {
  try {
    // '.pzone.me' is always the viewing player's zone; '.pzone.foe' the opponent's.
    // In hotseat meIndex() === S.active, so the active player's zone carries .me.
    var zoneSel = d.isMe ? '.pzone.me' : '.pzone.foe';
    var zone = document.querySelector(zoneSel);
    var deckImg = zone && zone.querySelector('.deckpile img');
    var handEl = zone && zone.querySelector('.hand');
    if (!deckImg || !handEl) { done(); return; }
    var dr = deckImg.getBoundingClientRect();
    var hr = handEl.getBoundingClientRect();
    var fly = document.createElement('div');
    fly.className = 'draw-fly';
    var img = document.createElement('img');
    img.src = DATA.cardBack; img.alt = '';
    fly.appendChild(img);
    fly.style.left = (dr.left + dr.width / 2) + 'px';
    fly.style.top = (dr.top + dr.height / 2) + 'px';
    document.body.appendChild(fly);
    // force reflow so the transition runs
    fly.getBoundingClientRect();
    var tx = (hr.left + hr.width / 2) - (dr.left + dr.width / 2);
    var ty = (hr.top + Math.min(hr.height, 90) / 2) - (dr.top + dr.height / 2);
    fly.style.transform = 'translate(' + tx + 'px,' + ty + 'px) rotate(' + (uidHash(d.uid) % 31 - 15) + 'deg)';
    setTimeout(function () {
      fly.remove();
      if (d.isMe) {
        var card = document.querySelector('.card3d[data-uid="' + d.uid + '"]');
        if (card) {
          card.classList.add('just-drew');
          setTimeout(function () { card.classList.remove('just-drew'); }, 1500);
        }
      }
      done();
    }, 650);
  } catch (e) { done(); }
}

// At most one AI step pending at a time (round 7, bug D3): refresh() calls
// maybeAI on every render, and each call scheduled its own aiStep timer,
// so several AI steps could be queued and the phase machine could run
// ahead past the human's Defend window.
var aiTimer = null;
function maybeAI() {
  if (!S || S.winner || mode !== 'ai') return;
  if (S.pending) {
    if (S.pending.player === aiIdx) { AI.decide(S); refresh(); }
    return;
  }
  if (S.active !== aiIdx) return;
  if (aiTimer != null) return;
  aiTimer = setTimeout(function () { aiTimer = null; aiStep(); }, 500);
}

function aiStep() {
  if (!S || S.winner || S.active !== aiIdx) return;
  if (S.phase === 'draw') { S._aiAtkDone = false; S._aiResDone = false; var t0 = E.nextPhase(S); if (t0.tally) toast(t0.tally); }
  else if (S.phase === 'upkeep') { AI.upkeep(S, aiIdx); var t1 = E.nextPhase(S); if (!t1.ok) popUp(esc(t1.error), 'upkeep'); else if (t1.tally) toast(t1.tally); }
  else if (S.phase === 'main') {
    var played = AI.main(S, aiIdx) || [];
    var t2 = E.nextPhase(S);
    if (!t2.ok) popUp(esc(t2.error), 'main'); else if (t2.tally) toast(t2.tally);
    // the AI's whole main phase resolves instantly — summarize what it did
    // (and what it paid) so its plays aren't silent
    if (played.length && S.winner == null) {
      var total = played.reduce(function (n, p) { return n + p.cost; }, 0);
      toast('AI played ' + played.map(function (p) { return p.name; }).join(', ') + ' (−' + total + '◈).');
    } else if (played.passed && S.winner == null) {
      // The AI did nothing in its Main phase — say so, or the turn reads as
      // a silent skip (round 6: explicit pass).
      toast('AI passes.');
    }
  }
  else if (S.phase === 'attack') {
    // declare once per attack phase, then auto-advance to defend —
    // the human only acts when THEY are the defender
    if (!S._aiAtkDone) {
      S._aiAtkDone = true;
      AI.declareAttacks(S, aiIdx);
      var ta = E.nextPhase(S);
      if (!ta.ok) popUp(esc(ta.error), 'attack'); else if (ta.tally) toast(ta.tally);
    }
  }
  else if (S.phase === 'defend') {
    // AI is the attacker here; the human defends via the UI. Do NOT pop a
    // center-screen modal (round 5, bug 8): it sat over the battlefield
    // while the human was choosing blockers, and the phase banner already
    // says "click one of your creatures, then the attacker it blocks" with
    // the Attackers list in the midbar. Just STOP: no refresh, so the board
    // isn't re-rendered every 500ms while the human thinks (that
    // re-render storm ate taps and kept the game visually churning during
    // Defend). The AI loop restarts when the human advances the phase
    // (refresh -> maybeAI).
    return;
  }
  else if (S.phase === 'resolve') {
    if (!S._aiResDone) {
      S._aiResDone = true;
      var rr = E.resolveCombat(S);
      if (!rr.ok) popUp(esc(rr.error), 'resolve');
      else {
        // auto-advance to end phase after resolving
        var tr = E.nextPhase(S);
        if (!tr.ok) popUp(esc(tr.error), 'resolve'); else if (tr.tally) toast(tr.tally);
      }
    }
  }
  else if (S.phase === 'end') { AI.discardDown(S, aiIdx); var t3 = E.nextPhase(S); if (!t3.ok) popUp(esc(t3.error), 'end'); else if (t3.tally) toast(t3.tally); }
  if (S.pending && S.pending.player === aiIdx) AI.decide(S);
  refresh();
  // AI defends for itself when the human is the attacker
  if (S.phase === 'defend' && S.active !== aiIdx && S.attackers.length && !S.winner && !S.pending) {
    AI.assignBlockers(S, aiIdx);
    refresh();
  }
}

/* resolve button appears in midbar during the resolve phase */
function renderLog() {
  // Round 15: the Log drawer now has a header + ✕ close button (it used to
  // close only by clicking Log again). The header is part of this string
  // because renderLog() rewrites #log's innerHTML on every refresh — static
  // markup inside #log would be wiped on the next render. Re-bound here.
  var h = '<div class="log-head"><span>LOG</span><button id="log-close" class="log-close" title="Close log">✕</button></div>' +
    S.log.slice(-100).map(function (e) { return '<div>[' + e.turn + '/' + e.phase + '] ' + esc(e.msg) + '</div>'; }).join('');
  el('log').innerHTML = h;
  var lc = el('log-close');
  if (lc) lc.onclick = function () { logOpen = false; el('log').style.display = 'none'; };
  el('log').scrollTop = el('log').scrollHeight;
}

/* Round 15: pile inspection. Clicking the deck or discard counter opens a
   modal listing that pile's cards (discard: most recent first, every card;
   deck: grouped by name with counts — the draw order is never revealed).
   Works for either player's piles; the foe's are in the foe header, the
   viewing player's in the hand HUD. Bound once by delegation on
   #game-screen (the piles are re-rendered on every refresh, so a direct
   binding would not survive). A click right after a drag-drop on the pile
   cannot reach this: a drag's mouseup target is the hand card, so the
   click lands on their common ancestor, not the pile. */
function showPile(pi, kind) {
  var pl = S.players[pi];
  var title = (pi === meIndex() ? 'Your ' : S.players[pi].name + "'s ") + (kind === 'deck' ? 'deck' : 'discard pile');
  // Round 16: Reclamation targeting — the targets live in the discard
  // pile, not on the board, so the pile modal IS the picker. When a
  // discard-targeting prompt is live and this is the player's own discard
  // pile, every card is a clickable target (gold ring, pointer). The old
  // modal showed plain items with no click handler, so "Use: Reclamation"
  // opened a prompt with no highlighted card and no way to pick one.
  var pickMode = !!(targeting && targeting.spec === 'own_discard' && kind === 'discard' && pi === meIndex());
  var body = '';
  if (kind === 'discard') {
    var uids = pl.discard.slice().reverse(); // most recent first
    if (!uids.length) body = '<p class="pile-sub">Empty — nothing discarded yet.</p>';
    else body = '<p class="pile-sub">' + uids.length + ' card' + (uids.length === 1 ? '' : 's') + ' — most recent first.' + (pickMode ? ' <b>Click a card to reclaim it (2◈).</b>' : '') + '</p><div class="pile-grid">' +
      uids.map(function (u) {
        var d = cardDef(S.inst[u].def);
        return '<div class="pile-item' + (pickMode ? ' targetable' : '') + '"' + (pickMode ? ' data-uid="' + u + '"' : '') + '><img src="' + imgFor(u) + '" alt="' + esc(d.name) + '"><div>' + esc(d.name) + '</div></div>';
      }).join('') + '</div>';
    if (pickMode) body += '<div class="dbtns"><button id="btn-cancel-pick">Cancel Reclamation</button></div>';
  } else {
    var counts = {};
    pl.deck.forEach(function (u) { var id = S.inst[u].def; counts[id] = (counts[id] || 0) + 1; });
    var ids = Object.keys(counts).map(Number).sort(function (a, b) {
      var na = cardDef(a).name, nb = cardDef(b).name;
      return na < nb ? -1 : na > nb ? 1 : 0;
    });
    if (!ids.length) body = '<p class="pile-sub">Empty — the deck is gone.</p>';
    else body = '<p class="pile-sub">' + pl.deck.length + ' cards — grouped by name (draw order hidden).</p><div class="pile-grid">' +
      ids.map(function (id) {
        var d = cardDef(id);
        return '<div class="pile-item"><img src="' + imgForDef(id) + '" alt="' + esc(d.name) + '"><div>' + esc(d.name) + (counts[id] > 1 ? ' <span class="pile-count">×' + counts[id] + '</span>' : '') + '</div></div>';
      }).join('') + '</div>';
  }
  el('pile-title').textContent = title;
  el('pile-body').innerHTML = body;
  el('pile-modal').style.display = 'flex';
  if (pickMode) {
    // Clicking a discard card fires the Reclamation targeting (pays 2◈,
    // returns the card to hand — validated by the engine in fireTargeted).
    el('pile-body').querySelectorAll('[data-uid]').forEach(function (n) {
      n.onclick = function () { closePileModal(); fireTargeted(n.getAttribute('data-uid')); };
    });
    // Closing the pile (✕ / backdrop) leaves targeting live — the banner
    // stays and the pile can be re-opened. This button cancels outright.
    var cb = el('btn-cancel-pick');
    if (cb) cb.onclick = function () { targeting = null; closePileModal(); refresh(); };
  }
}
function closePileModal() { el('pile-modal').style.display = 'none'; }

function renderGameOver() {
  // Round 15: the end screen is a centered overlay over the FINAL BOARD,
  // not a replacement for it. The old version hid the topbar and overwrote
  // #board with a bare banner on an empty dark screen, so a win by upkeep
  // death looked inexplicable (no board, no Log). The board stays put
  // underneath (dimmed by the overlay); "View final board" dismisses the
  // overlay and the topbar's 🏆 Result button brings it back. "Play again"
  // is a rematch with the same decks — it no longer reloads the page and
  // replays the "MYTHOS presents" intro.
  closePopup();
  hideToast();
  el('pending').style.display = 'none';
  var me = meIndex(), foe = 1 - me;
  // Record the match for signed-in members (vs AI only — hotseat has
  // two humans on one account, guests have no server profile). Once per
  // match: refresh() can reach renderGameOver again. Offline, the result
  // is queued in the client and sent when the API is reachable.
  if (!matchRecorded && mode === 'ai' && window.MYTHOS_FIREBASE && !window.MYTHOS_FIREBASE.isAnonymous()) {
    matchRecorded = true;
    var summary = {
      result: S.winner === me ? 'win' : 'loss',
      vs_ai: true,
      player_deck: deckChoice[0],
      turns: S.turn,
      player_sanity: S.players[me].sanity,
      enemy_sanity: S.players[foe].sanity,
      rituals_completed: S.players[me].ritualsDone.length,
    };
    window.MYTHOS_FIREBASE.recordResult(S.winner === me, true, summary).catch(function () {});
  }
  if (gameoverDismissed) { renderLog(); return; }
  // The topbar hides while the overlay is up: it carries the live turn
  // header, and there is no live turn once the match is over (the header
  // would go stale — and the harness's phaseInfo() reads it as the match
  // state). "View final board" shows it again with the Result button.
  var tb = el('topbar'); if (tb) tb.style.display = 'none';
  var go = el('gameover');
  go.innerHTML = '<div class="gameover-box"><h1>' + (S.winner === 0 && mode === 'ai' ? 'YOU WIN' : S.winner === 1 && mode === 'ai' ? 'THE AI WINS' : esc(S.players[S.winner].name) + ' WINS') + '</h1>' +
    '<p>' + esc(S.winReason) + '</p>' +
    '<p>Turns: ' + S.turn + ' · Final sanity — ' + esc(S.players[me].name) + ': ' + S.players[me].sanity + ' · ' + esc(S.players[foe].name) + ': ' + S.players[foe].sanity + ' · Rituals: ' + S.players[me].ritualsDone.length + '/3</p>' +
    '<button id="btn-again">Play again</button> <button id="btn-view-board">View final board</button> <button id="btn-gameover-menu">Menu</button></div>';
  go.style.display = 'flex';
  var rb = el('btn-result'); if (rb) rb.style.display = '';
  el('btn-again').onclick = function () { newMatch(); };
  // The match is already over, so there is nothing to abandon: skip the
  // native confirm() here. (confirm() auto-dismisses as "no" in automated
  // browsers, which made this button look dead; a real browser never
  // needed the prompt on this screen either.)
  el('btn-gameover-menu').onclick = function () { quitToMenu(true); };
  el('btn-view-board').onclick = function () { gameoverDismissed = true; el('gameover').style.display = 'none'; var tb2 = el('topbar'); if (tb2) tb2.style.display = ''; };
  renderLog();
}

/* ---------------- pop-up system: instructional / action text ----------------
 * popUp(msg, infoKey, opts): modal with message + OK + Info buttons.
 * Info swaps to a concise rule explanation from RULE_INFO.
 * During AI turns pop-ups auto-dismiss after 2.5s so fast turns never hang.
 * opts: {autoDismiss: ms, onOk: fn} */
var RULE_INFO = {
  draw: { title: 'Draw phase',
    text: 'Draw 1 card at the start of your turn. The first player skips their very first draw. If you must draw from an empty deck, you lose — drowned in paperwork.' },
  upkeep: { title: 'Upkeep & going feral',
    text: 'Pay each abomination\'s upkeep cost from your sanity. Anything you don\'t pay goes <b>feral</b>: it stops obeying you, can\'t be leashed, and deals its power to YOUR sanity when combat starts. Paying upkeep keeps your workforce loyal.' },
  main: { title: 'Main phase',
    text: 'The heart of your turn. Play cards from your hand by paying their sanity cost, set traps face-down, perform one ritual per turn, or use activated abilities on cards you control. Tap ▶ on a card to play it instantly, or long-press and drag it to your field or a staging slot. New creatures enter staging first — summoning-sick until they advance to the battlefield at the start of your next turn.' },
  staging: { title: 'Staging',
    text: 'New creatures enter staging, not the battlefield. While in staging they are summoning-sick: they cannot attack or block, pay no upkeep, and cannot be targeted. At the start of your next turn they advance to the battlefield automatically and can fight. Staging holds at most 5 cards.' },
  attack: { title: 'Attack',
    text: 'Click your abominations to declare them as attackers — click again to stand one down. Only abominations attack; characters never attack (but they can block). Abominations still in staging can\'t attack — they advance to the battlefield at the start of your next turn. Then advance to Defend.' },
  defend: { title: 'Defend & blocking',
    text: 'The defender assigns blockers: click one of your creatures, then click the attacker it blocks. Characters CAN block even though they can\'t attack. Each blocker stops one attacker. Unblocked attackers deal their power straight to the defending player\'s sanity. Asleep characters can\'t block.' },
  asleep: { title: 'Asleep',
    text: 'An asleep character cannot attack, block, or use abilities until it wakes — it stays asleep through the next turn. It still provides Control for leashes, so abominations leashed to it stay leashed.' },
  resolve: { title: 'Resolve combat',
    text: 'Damage is applied: blocked attackers trade blows with their blockers (power vs. flesh — destroyed at 0 flesh), and unblocked attackers hit the defending player\'s sanity directly. Surviving blockers stay on the field.' },
  end: { title: 'End phase & discarding',
    text: 'Discard down to 7 cards in your hand, then your turn ends. You can only discard when the rules say so — during this end-phase discard, or when a card effect tells you to. Dragging a card to the discard pile at any other time won\'t work.' },
  sanity: { title: 'Sanity',
    text: 'Your life AND your currency. You start at 40. Card costs are paid from it, combat damage reduces it. At 0 sanity you break and lose the game. Spend it wisely — everything costs a piece of your mind.' },
  rituals: { title: 'Rituals',
    text: 'Sacrifice a burned-out character (one at 0 personal sanity) at a ritual site (The Altar or The Grove) to complete a ritual. One ritual per turn. Complete 3 rituals to win the game outright.' },
  leash: { title: 'Leash',
    text: 'Abominations must be leashed to a character you control when played. Each character\'s Control stat limits the total leash cost they can hold. An abomination with no leash — or whose upkeep goes unpaid — goes feral.' },
  traps: { title: 'Traps',
    text: 'Set face-down during your Main phase by paying their cost. Traps trigger automatically when their condition is met — even on your opponent\'s turn. Your opponent sees that you have traps set, but not what they are.' },
  mulligan: { title: 'Mulligan',
    text: 'Once per match, before the game starts, you may shuffle your opening hand back into your deck and draw 7 new cards. No further mulligans — commit to what you get.' },
  flip: { title: 'Flipping cards',
    text: 'Cards can be flipped face-down to hide information from your opponent. Open a card\'s detail view (tap it) and use the Flip button. Flipping is cosmetic — it doesn\'t change what the card does.' },
  drag: { title: 'Drag & drop',
    text: 'Long-press (hold ½ second) a card in your hand, then drag it. Drop it on <b>your field</b> to play it (same rules as the ▶ button), or on the <b>discard pile</b> to discard it — but only when discarding is legal. Release anywhere else to cancel.' }
};

var popupTimer = null;
var popupLastMsg = '';
var popupInfoKey = null;
var popupShowingInfo = false;
// Round 16: true while the first-time phase-intro popup is on screen.
// Next must not advance under it (a click skipped the whole Main phase
// once). Set by maybePhasePopup, cleared by any closePopup / popUp /
// forceClearOverlays.
var phaseIntroOpen = false;

function isAITurn() { return mode === 'ai' && S && !S.winner && S.active === aiIdx; }

/* Phase instruction pop-ups: first time each phase is entered per match. */
var seenPhasePopups = {};
var lastPhaseKey = null;
var PHASE_INTRO = {
  draw: 'Draw phase — a card flies from your deck to your hand.',
  upkeep: 'Upkeep — pay each abomination\'s upkeep, or it goes <b>feral</b>.',
  main: 'Main phase — play cards, set traps, perform a ritual, use abilities.',
  attack: 'Attack — click your abominations to declare attackers.',
  defend: 'Defend — click one of your creatures, then the attacker it blocks.',
  resolve: 'Resolve — hit <b>⚔ Resolve combat</b> to apply damage and outcomes.',
  end: 'End phase — discard down to 7 cards, then end your turn.'
};
/* Force-clear any stale modal/backdrop. Called whenever the phase or turn
   changes, so no instructional popup or detail modal can survive into the
   next phase. This was a real soft-lock: a timed-out blocker notice left
   the game unclickable until reload (all controls reported as covered by
   an overlay). The pending-decision box is NOT cleared here — renderPending()
   re-renders it on every refresh anyway, so it self-heals. */
function forceClearOverlays() {
  clearTimeout(popupTimer);
  popupShowingInfo = false;
  phaseIntroOpen = false; // the phase intro is hidden with #popup below
  clearDragTimers();
  // Transient interaction state is phase-owned too: a targeting banner, a
  // selected blocker, a selected hand card, or a discard prompt left over
  // from the old phase would re-render as a stale visual (gold/blue ring,
  // banner) in the new one — #board is rebuilt wholesale on every
  // refresh, so a "lingering" highlight is always stale STATE, never a
  // leftover DOM node. Reset it here, on every phase/turn change.
  // discardMode is the exception: it is only legal in End phase, and it
  // is set before the refresh that enters End — so keep it while the new
  // phase IS End, and drop it on any other phase change.
  targeting = null; blockSel = null; selHand = null;
  if (S && S.phase !== 'end') discardMode = false;
  ['popup', 'detail', 'zoom', 'pile-modal'].forEach(function (id) {
    var n = el(id); if (n) n.style.display = 'none';
  });
  // NOTE: 'auth-modal' is deliberately NOT in this list. It is app-level
  // UI, not a phase-owned overlay — a login window must survive phase and
  // turn changes (the link-sent state tells the player to keep playing
  // meanwhile). It closes only by explicit action or successful sign-in.
  // 'gameover' is likewise NOT here: the end screen is an overlay over the
  // final board (round 15) and must survive refresh() calls after the win;
  // it closes only via its own buttons, newMatch(), or quitToMenu().
  if (dragState) cleanupDrag();
  // belt and braces: both of these remove themselves, but a lost drop or
  // interrupted animation must never leave a click-eating element behind
  document.querySelectorAll('.drag-ghost, .draw-fly').forEach(function (n) {
    if (n.parentNode) n.parentNode.removeChild(n);
  });
}

function maybePhasePopup() {
  if (!S || S.winner != null) return;
  var key = S.turn + ':' + S.active + ':' + S.phase;
  if (key === lastPhaseKey) return;
  lastPhaseKey = key;
  // Phase changed: no stale modal/backdrop may survive into the new phase.
  forceClearOverlays();
  // During AI turns the intro popup is center-screen over the battlefield
  // while the human waits — or, on Defend, while the human is still
  // choosing blockers (round 5, bug 8). The phase banner already narrates
  // the phase in-flow, so skip the popup on AI turns. The first-time
  // intro is NOT consumed: it still shows the first time the phase
  // occurs on the human's turn.
  if (isAITurn()) return;
  if (seenPhasePopups[S.phase] || !PHASE_INTRO[S.phase]) return;
  seenPhasePopups[S.phase] = true;
  // During AI turns the pop-up auto-dismisses (see popUp); on the human's
  // turn it waits for OK. Either way it never blocks the game loop.
  popUp(PHASE_INTRO[S.phase], S.phase);
  phaseIntroOpen = true; // Next is inert until this is dismissed (round 16)
}

function popUp(msg, infoKey, opts) {
  opts = opts || {};
  phaseIntroOpen = false; // any new popup replaces whatever was showing
  popupLastMsg = msg;
  popupInfoKey = infoKey || null;
  popupShowingInfo = false;
  el('popup-msg').innerHTML = msg;
  var infoBtn = el('popup-info');
  infoBtn.style.display = (popupInfoKey && RULE_INFO[popupInfoKey]) ? '' : 'none';
  infoBtn.textContent = 'ⓘ Info';
  // confirmRestart() relabels this button to "Restart" — reset it here so
  // the relabel never leaks into a later popup (round 14).
  el('popup-ok').textContent = 'OK';
  el('popup-ok').onclick = function () { closePopup(); if (opts.onOk) opts.onOk(); };
  el('popup-close').onclick = function () { closePopup(); if (opts.onOk) opts.onOk(); };
  el('popup').style.display = 'flex';
  clearTimeout(popupTimer);
  var ms = opts.autoDismiss || (isAITurn() ? 2500 : 0);
  if (ms) popupTimer = setTimeout(closePopup, ms);
}
function closePopup() {
  clearTimeout(popupTimer);
  el('popup').style.display = 'none';
  popupShowingInfo = false;
  phaseIntroOpen = false;
}
function togglePopupInfo() {
  if (!popupInfoKey || !RULE_INFO[popupInfoKey]) return;
  var info = RULE_INFO[popupInfoKey];
  if (!popupShowingInfo) {
    popupShowingInfo = true;
    el('popup-msg').innerHTML = '<h3>' + esc(info.title) + '</h3><p>' + info.text + '</p>';
    el('popup-info').textContent = '← Back';
  } else {
    popupShowingInfo = false;
    el('popup-msg').innerHTML = popupLastMsg;
    el('popup-info').textContent = 'ⓘ Info';
  }
}

function toast(msg) {
  // Never toast over the end screen or the menu: a toast fired by a
  // trailing AI step or draw announcement after the match ended would
  // sit on top of the end-screen title. hideToast() is the matching
  // clear, called by renderGameOver/quitToMenu.
  if (!S || S.winner != null) return;
  var t = el('toast');
  t.textContent = msg; t.style.display = 'block';
  clearTimeout(t._h); t._h = setTimeout(function () { t.style.display = 'none'; }, 2600);
}
function hideToast() {
  var t = el('toast');
  if (t) { clearTimeout(t._h); t.style.display = 'none'; }
}

/* resolve-combat button injection: add to midbar when relevant */
var _renderBoard = null;

document.addEventListener('DOMContentLoaded', function () {
  try {
    E.setDefs(DATA.cards);
    AI.setDefs(DATA.cards);
  el('zoom-close').onclick = closeZoom;
  el('zoom').onclick = closeZoom;
  el('detail-close').onclick = closeDetail;
  boot();
  } catch (err) {
    if (window.__showLoadError) window.__showLoadError(err && err.message);
  }
  // Orientation / resize: re-render after the browser settles so cached
  // dimensions (drag targets, draw animation endpoints) are fresh.
  // CSS handles the visual transition; this just refreshes JS-side geometry.
  var rsT = null;
  function onResize() {
    clearTimeout(rsT);
    rsT = setTimeout(function () {
      if (S && S.winner == null) refresh();
    }, 250);
  }
  window.addEventListener('orientationchange', onResize);
  window.addEventListener('resize', onResize);
  // inject resolve button into midbar area on each render
  setInterval(function () {
    if (!S || S.winner != null) return;
    var mid = document.getElementById('midbar');
    if (!mid) return;
    // resolve button appears in midbar during the resolve phase, when combat awaits
    var need = S.phase === 'resolve' && S.attackers.length && !S.combatResolved && !S.pending;
    var btn = document.getElementById('btn-resolve');
    if (need && !btn) {
      var b = document.createElement('button');
      b.id = 'btn-resolve'; b.textContent = '⚔ Resolve combat'; b.className = 'resolve-btn';
      b.onclick = onResolveCombat;
      mid.appendChild(b);
    } else if (!need && btn) btn.remove();
  }, 400);
});

/* test hooks (browser testing) */
window.MYTHOS_TEST = {
  signInEmail: function (e, p) { return window.MYTHOS_FIREBASE.signInEmail(e, p); },
  signUpEmail: function (e, p) { return window.MYTHOS_FIREBASE.signUpEmail(e, p); },
  signOut: function () { return window.MYTHOS_FIREBASE.signOut(); },
  getProfile: function () { return window.MYTHOS_FIREBASE.getProfile(); },
  isMember: function () { return window.MYTHOS_FIREBASE.isMember(); },
  // Login window (round 11 redo): drive the auth modal state machine
  // from the DOM harness / browser re-tests.
  openAuthModal: openAuthModal,
  closeAuthModal: closeAuthModal,
  getAuthState: function () { return authState; },
  authIsOpen: authIsOpen,
  // Nexus ID hub: cached member record (null when signed out).
  getNexusMember: nexusMember,
  signInWithNexusId: signInWithNexusId,
  // Live game state, for the DOM harness / browser re-tests: the current
  // match object S (players[].staging / chars / aboms, inst, phase, ...).
  getState: function () { return S; },
  engine: E,
  // Round 15 test hooks: ui.js is an IIFE, so its functions are not
  // globals — the DOM harness reaches them through here.
  refresh: refresh,
  renderPending: renderPending,
  renderLog: renderLog,
  showPile: showPile,
  closePileModal: closePileModal,
  pickDeckFor: pickDeckFor,
  refreshGuestButton: refreshGuestButton,
  newMatch: newMatch,
  getPendingClaimCode: getPendingClaimCode,
  maybeOpenPendingClaim: maybeOpenPendingClaim
};
})();
