// MYTHOS Firebase client — player identity, collections, stats, member auth.
// Loaded by index.html after the Firebase SDK compat scripts.
// Works offline-first: localStorage cache, Nexus API sync when online.
//
// Membership backend (design 2026-12-09): sign-in is Firebase email-link
// (passwordless, no passwords anywhere); member data lives in Postgres
// on Nexus Hub's database, reached through the Nexus API at NEXUS_API_BASE.
// The game never sends the Nexus admin key, any DB credential, or any
// secret — the browser only ever holds a Firebase ID token. Guests never
// touch the API: guest state stays local-only.

(function () {
  'use strict';

  var NEXUS_API_BASE = 'https://nexus-core-api-3ynu.onrender.com';
  // Render's free web service sleeps after 15 min idle; the first call
  // after a sleep can take tens of seconds. Be patient, then queue.
  var NEXUS_TIMEOUT_MS = 60000;
  var PROFILE_CACHE_KEY = 'mythos_profile_cache';
  var QUEUE_KEY = 'mythos_nexus_queue';
  var LINK_EMAIL_KEY = 'mythos_email_for_signin';
  var MAX_QUEUED_MATCHES = 50;

  var AUTH = null;
  var currentUid = null;
  var currentIsAnon = true;
  var currentSerial = null;
  var profile = null;             // cached member profile (server shape, mapped)
  var ready = false;
  var readyCbs = [];

  var MEMBER_TIERS = ['cultist', 'operative', 'overlord'];

  // Serial ID ranges: AI 1-999, members 100000+, guests 900000+.
  // Member serials are assigned server-side; the random fallback below
  // is only for the local cache while the server is unreachable.
  function serialFor(kind) {
    if (kind === 'ai') return 1 + Math.floor(Math.random() * 999);
    if (kind === 'guest') return 900000 + Math.floor(Math.random() * 99999);
    return 100000 + Math.floor(Math.random() * 899999);
  }

  function lsGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function lsSet(key, value) {
    try { localStorage.setItem(key, value); } catch (e) {}
  }
  function lsRemove(key) {
    try { localStorage.removeItem(key); } catch (e) {}
  }

  function onReady(cb) {
    if (ready) cb();
    else readyCbs.push(cb);
  }

  function setReady() {
    ready = true;
    var cbs = readyCbs; readyCbs = [];
    cbs.forEach(function (cb) { try { cb(); } catch (e) {} });
  }

  function waitReady() {
    return new Promise(function (res) { onReady(res); });
  }

  // ---- Nexus API client ----
  function getIdToken(forceRefresh) {
    if (!AUTH || !AUTH.currentUser) return Promise.resolve(null);
    return AUTH.currentUser.getIdToken(!!forceRefresh).catch(function () { return null; });
  }

  function nexusFetch(method, path, body, token) {
    var ctrl = new AbortController();
    var timer = setTimeout(function () { ctrl.abort(); }, NEXUS_TIMEOUT_MS);
    var init = {
      method: method,
      headers: {
        'Authorization': 'Bearer ' + token,
        'Content-Type': 'application/json',
      },
      signal: ctrl.signal,
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    return fetch(NEXUS_API_BASE + path, init).then(function (res) {
      clearTimeout(timer);
      return res.json().catch(function () { return {}; }).then(function (json) {
        return { status: res.status, json: json };
      });
    }).catch(function (err) {
      clearTimeout(timer);
      if (err && err.name === 'AbortError') throw new Error('Member server is waking up — try again in a moment.');
      throw new Error('Member server unreachable. Check your connection.');
    });
  }

  // One Nexus call with an ID token. Refreshes the token once on 401.
  // Guests never reach here (guarded by callers). Rejects with a
  // human-readable Error; 503s mean the server side is not configured
  // yet (Firebase key / claim-code secret) — fail closed, never retry.
  function nexusCall(method, path, body) {
    if (currentIsAnon) return Promise.reject(new Error('Guests have no member account. Sign in to use this.'));
    return getIdToken(false).then(function (token) {
      if (!token) throw new Error('Not signed in.');
      return nexusFetch(method, path, body, token).then(function (r) {
        if (r.status === 401) {
          return getIdToken(true).then(function (fresh) {
            if (!fresh) throw new Error('Sign-in expired. Sign in again.');
            return nexusFetch(method, path, body, fresh);
          });
        }
        return r;
      });
    }).then(function (r) {
      if (r.status === 503) {
        throw new Error(r.json.error === 'claim_codes_not_configured'
          ? 'Claim codes are not set up yet.'
          : 'Member sign-in is not set up yet.');
      }
      if (r.status >= 400) {
        throw new Error((r.json && r.json.error) || ('Member server error (' + r.status + ').'));
      }
      return r.json;
    });
  }

  // ---- Offline match queue ----
  // Match results are the one write that is safe to queue: the server
  // records one row per POST, and a queued result is just a late row.
  // Claim-code redeems are NOT queued (single-use: a retry after a lost
  // response is ambiguous) — those fail visibly and the player retries.
  function loadQueue() {
    try {
      var raw = lsGet(QUEUE_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }
  function saveQueue(arr) {
    lsSet(QUEUE_KEY, JSON.stringify(arr.slice(-MAX_QUEUED_MATCHES)));
  }
  function queueMatch(summary) {
    var q = loadQueue();
    q.push({ summary: summary, queuedAt: new Date().toISOString() });
    saveQueue(q);
  }
  function flushQueue() {
    if (currentIsAnon || !AUTH || !AUTH.currentUser) return Promise.resolve();
    var q = loadQueue();
    if (!q.length) return Promise.resolve();
    var chain = Promise.resolve();
    var remaining = [];
    q.forEach(function (item) {
      chain = chain.then(function () {
        return nexusCall('POST', '/api/v1/me/matches', item.summary).catch(function () {
          remaining.push(item);
        });
      });
    });
    return chain.then(function () { saveQueue(remaining); });
  }

  // ---- Profile ----
  // Server profile (GET /api/v1/me) mapped to the shape the UI already
  // uses. Cached in localStorage so the game keeps working offline;
  // the cache is only a cache — the server row is the source of truth.
  function mapProfile(m) {
    return {
      playerId: currentUid,
      serialId: m.serial_id,
      displayName: m.display_name,
      memberTier: m.member_tier,
      memberStatus: m.member_status,
      gumroadId: m.gumroad_id,
      email: m.email,
      wins: m.wins || 0,
      losses: m.losses || 0,
      aiWins: m.ai_wins || 0,
      aiLosses: m.ai_losses || 0,
    };
  }

  function cachedProfile() {
    try {
      var raw = lsGet(PROFILE_CACHE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) { return null; }
  }

  function guestProfile() {
    var serial = serialFor('guest');
    return {
      playerId: currentUid,
      serialId: serial,
      displayName: 'Guest-' + String(serial).slice(-4),
      memberTier: 'none',
      memberStatus: 'none',
      gumroadId: null,
      email: null,
      wins: 0, losses: 0, aiWins: 0, aiLosses: 0,
    };
  }

  // Get or create the player profile. Members: GET /api/v1/me (creates
  // the member row + assigns the serial server-side on first call).
  // Guests: local-only, no server call, no Postgres row. Offline: fall
  // back to the cached profile so the game keeps working.
  function ensureProfile() {
    if (currentIsAnon) {
      profile = guestProfile();
      currentSerial = profile.serialId;
      return Promise.resolve(profile);
    }
    return nexusCall('GET', '/api/v1/me').then(function (json) {
      profile = mapProfile(json.member);
      currentSerial = profile.serialId;
      lsSet(PROFILE_CACHE_KEY, JSON.stringify(profile));
      flushQueue();
      return profile;
    }).catch(function () {
      // Offline / server not configured yet: play on the cached profile.
      var cached = cachedProfile();
      if (cached && cached.playerId === currentUid) {
        profile = cached;
      } else {
        var fallbackSerial = serialFor('member');
        profile = {
          playerId: currentUid,
          serialId: fallbackSerial,
          displayName: 'Member-' + String(fallbackSerial).slice(-4),
          memberTier: 'none',
          memberStatus: 'none',
          gumroadId: null,
          email: null,
          wins: 0, losses: 0, aiWins: 0, aiLosses: 0,
        };
      }
      currentSerial = profile.serialId;
      return profile;
    });
  }

  // Apply a Firebase user: set identity, ensure the profile exists.
  function applyUser(user) {
    currentUid = user.uid;
    currentIsAnon = !!user.isAnonymous;
    return ensureProfile().then(function (p) {
      profile = p;
      setReady();
      return p;
    }, function () {
      setReady();
      return null;
    });
  }

  // Initialize Firebase. config comes from firebase-config.js.
  function init(config) {
    if (!window.firebase) {
      console.warn('[mythos] Firebase SDK not loaded; running offline.');
      setReady();
      return;
    }
    try {
      firebase.initializeApp(config);
      AUTH = firebase.auth();
      AUTH.onAuthStateChanged(function (user) {
        if (user) { applyUser(user); }
        else {
          currentUid = null; currentIsAnon = true;
          currentSerial = null; profile = null;
          setReady();
        }
      });
      // Email-link sign-in: if this load opened a sign-in link and the
      // email is stored (same browser), finish signing in now. If the
      // email is missing (different device/browser), the UI asks for it
      // via completeSignInLink() — see needsEmailForLink().
      if (AUTH.isSignInWithEmailLink(window.location.href)) {
        var stored = lsGet(LINK_EMAIL_KEY);
        if (stored) {
          completeSignInLink(stored).catch(function (err) {
            console.warn('[mythos] completing sign-in link failed:', err);
            setReady();
          });
          return;
        }
        // Link pending, no stored email: do NOT auto-anonymous here —
        // the modal will ask for the email to finish the sign-in.
        setReady();
        return;
      }
      // Only auto-anonymous when there is no persisted session —
      // otherwise we'd clobber a returning member's sign-in.
      if (!AUTH.currentUser) {
        AUTH.signInAnonymously().catch(function (err) {
          console.warn('[mythos] anonymous sign-in failed:', err);
        });
      }
    } catch (e) {
      console.warn('[mythos] Firebase init failed, offline mode:', e);
      setReady();
    }
  }

  // ---- Member auth (email-link, passwordless) ----
  // No passwords anywhere. The link is emailed by Firebase; tapping it
  // opens the game and signs the player in. Existing email/password
  // members sign into the SAME Firebase user record (same UID) via the
  // link, so no identity migration is needed.

  function sendSignInLink(email) {
    if (!AUTH) return Promise.reject(new Error('Firebase not available (offline).'));
    lsSet(LINK_EMAIL_KEY, email);
    return AUTH.sendSignInLinkToEmail(email, {
      url: window.location.href.split('#')[0],
      handleCodeInApp: true,
    });
  }

  function isSignInLink() {
    return !!AUTH && AUTH.isSignInWithEmailLink(window.location.href);
  }

  // The email stored when a sign-in link was sent (same browser). The
  // login modal prefills it when reopened, so the player does not have
  // to retype it to resend. Null when no link was sent here.
  function storedLinkEmail() {
    return lsGet(LINK_EMAIL_KEY);
  }

  function needsEmailForLink() {
    return isSignInLink() && !lsGet(LINK_EMAIL_KEY);
  }

  function completeSignInLink(email) {
    if (!AUTH) return Promise.reject(new Error('Firebase not available (offline).'));
    return AUTH.signInWithEmailLink(email, window.location.href).then(function (cred) {
      lsRemove(LINK_EMAIL_KEY);
      // Strip the one-time link params so a reload cannot re-trigger it.
      try { history.replaceState(null, '', window.location.pathname); } catch (e) {}
      return applyUser(cred.user);
    });
  }

  // ---- Email/password (DEAD CODE — kept one release) ----
  // The UI no longer offers email/password sign-in (email-link only).
  // These functions stay so an in-flight session is not broken, then
  // they are deleted. They still work only if the provider is enabled.
  function signInEmail(email, pw) {
    if (!AUTH) return Promise.reject(new Error('Firebase not available (offline).'));
    return AUTH.signInWithEmailAndPassword(email, pw)
      .then(function (cred) { return applyUser(cred.user); });
  }

  function signUpEmail(email, pw) {
    if (!AUTH) return Promise.reject(new Error('Firebase not available (offline).'));
    return AUTH.createUserWithEmailAndPassword(email, pw)
      .then(function (cred) { return applyUser(cred.user); });
  }

  function signOut() {
    if (!AUTH) return Promise.resolve();
    // Back to anonymous guest so the game keeps working.
    return AUTH.signOut().then(function () { return AUTH.signInAnonymously(); });
  }

  function getProfile() { return profile; }

  function refreshProfile() {
    if (!AUTH || !currentUid || currentIsAnon) return Promise.resolve(profile);
    return nexusCall('GET', '/api/v1/me').then(function (json) {
      profile = mapProfile(json.member);
      currentSerial = profile.serialId;
      lsSet(PROFILE_CACHE_KEY, JSON.stringify(profile));
      return profile;
    }).catch(function () { return profile; });
  }

  function isMember() {
    return !!profile && !currentIsAnon &&
      MEMBER_TIERS.indexOf(profile.memberTier) >= 0;
  }

  // ---- Collections ----
  // Returns the player's owned cards as the local JSON format (see
  // ownership/schema.md). Guests: empty array — guest collections are
  // not stored. Offline: the last cached collection, if any.
  function getCollection() {
    if (!AUTH || !currentUid || currentIsAnon) return Promise.resolve([]);
    return nexusCall('GET', '/api/v1/me/cards').then(function (json) {
      var cards = (json.cards || []).map(function (c) {
        return { cardId: c.card_id, edition: c.edition, quantity: c.quantity, source: c.source };
      });
      lsSet('mythos_collection_cache', JSON.stringify(cards));
      return cards;
    }).catch(function () {
      try {
        var raw = lsGet('mythos_collection_cache');
        return raw ? JSON.parse(raw) : [];
      } catch (e) { return []; }
    });
  }

  // Grant cards. The server decides what a grant contains — the client
  // only names it ('starter'). The starter set is granted automatically
  // when the member row is created, so this is for re-grants/promos.
  function grantCards(grant) {
    if (!AUTH || !currentUid || currentIsAnon) return Promise.reject(new Error('offline'));
    var name = typeof grant === 'string' ? grant : 'starter';
    return nexusCall('POST', '/api/v1/me/cards/grant', { grant: name }).then(function (json) {
      return (json.cards || []).map(function (c) {
        return { cardId: c.card_id, edition: c.edition, quantity: c.quantity, source: c.source };
      });
    });
  }

  // ---- Stats ----
  // Record a completed match. summary: {result: 'win'|'loss'|'stalemate',
  // vs_ai, player_deck: 'cult'|'board', turns, player_sanity,
  // enemy_sanity, rituals_completed}. Guests: nothing is recorded.
  // Offline: the result is queued in localStorage and sent when the
  // API is reachable again.
  function recordResult(won, vsAI, summary) {
    if (!AUTH || !currentUid || currentIsAnon) return Promise.resolve();
    if (!summary || typeof summary !== 'object') return Promise.resolve();
    var rec = {
      result: summary.result || (won ? 'win' : 'loss'),
      vs_ai: typeof summary.vs_ai === 'boolean' ? summary.vs_ai : !!vsAI,
      player_deck: summary.player_deck,
      turns: summary.turns,
      player_sanity: summary.player_sanity,
      enemy_sanity: summary.enemy_sanity,
      rituals_completed: summary.rituals_completed || 0,
    };
    if (typeof summary.match_log === 'object' && summary.match_log) rec.match_log = summary.match_log;
    return nexusCall('POST', '/api/v1/me/matches', rec).then(function () {
      flushQueue();
      return refreshProfile().catch(function () {});
    }).catch(function () {
      queueMatch(rec);
      return Promise.resolve();
    });
  }

  // ---- Claim codes ----
  // Redeemed server-side: the HMAC is verified on Nexus, single-use is
  // enforced in one transaction. Never queued — a lost response would
  // make a retry ambiguous; the player retries visibly instead.
  function redeemClaimCode(code) {
    if (!AUTH || !currentUid || currentIsAnon) return Promise.reject(new Error('Sign in as a member to redeem a code.'));
    return nexusCall('POST', '/api/v1/me/claim-codes/redeem', { code: String(code || '').trim() })
      .then(function (json) {
        refreshProfile().catch(function () {});
        return json;
      });
  }

  // Public API
  window.MYTHOS_FIREBASE = {
    init: init,
    onReady: onReady,
    getUid: function () { return currentUid; },
    getSerial: function () { return currentSerial; },
    isOnline: function () { return !!(AUTH && currentUid); },
    // Auth SDK loaded (signed in or not). submitAuth uses this, not
    // isOnline: completing a sign-in link on a different device has no
    // session yet by design, so isOnline() is false exactly when the
    // player most needs to finish signing in.
    isAuthReady: function () { return !!AUTH; },
    isAnonymous: function () { return currentIsAnon; },
    sendSignInLink: sendSignInLink,
    isSignInLink: isSignInLink,
    storedLinkEmail: storedLinkEmail,
    needsEmailForLink: needsEmailForLink,
    completeSignInLink: completeSignInLink,
    signInEmail: signInEmail,
    signUpEmail: signUpEmail,
    signOut: signOut,
    getProfile: getProfile,
    refreshProfile: refreshProfile,
    isMember: isMember,
    getCollection: getCollection,
    grantCards: grantCards,
    recordResult: recordResult,
    redeemClaimCode: redeemClaimCode
  };
})();
