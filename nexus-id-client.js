// Nexus ID — site integration snippet.
//
// Drop this file into any of Joshua's sites and call NexusID.init().
// It handles the whole member session for the site:
//   - NexusID.signIn()  sends the member to the central sign-in hub
//   - on return, the one-time token in the URL is redeemed once
//     against Nexus and stripped from the address bar
//   - the member record is cached on the device (localStorage), so
//     page views cost zero network calls — light traffic by design
//   - NexusID.getMember() reads the cache; NexusID.refresh() is the
//     only re-check, and only when the site explicitly calls it
//     (account page, checkout) — nothing polls
//   - NexusID.signOut() clears the local session
//
// One identity everywhere: the cached record is the same Mythos
// membership (Nexus Postgres) the hub signed in. No per-site user
// store. Design: Joshua, 2026-12-11.
(function (global) {
  'use strict';

  var CACHE_KEY = 'nexus_id_member';
  var config = {
    // Where the hub lives. mythoshub.org once registered; point this
    // at the hub's current address until then.
    hubUrl: 'https://mythoshub.org/',
    nexusApiBase: 'https://nexus-core-api-3ynu.onrender.com',
    // Demo mode swaps the redeem call for a mocked response so the
    // flow can be clicked through before the backend deploys.
    // Never enable on a live site.
    demoMode: false
  };
  var listeners = [];

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
  function lsRemove(k) { try { localStorage.removeItem(k); } catch (e) {} }

  function cachedMember() {
    var raw = lsGet(CACHE_KEY);
    if (!raw) return null;
    try { return JSON.parse(raw); } catch (e) { return null; }
  }
  function cacheMember(member) {
    if (member) lsSet(CACHE_KEY, JSON.stringify(member));
    else lsRemove(CACHE_KEY);
    listeners.forEach(function (fn) {
      try { fn(member); } catch (e) { /* listener errors stay local */ }
    });
  }

  function redeemToken(token) {
    if (config.demoMode) {
      // Mocked Nexus response for the demo page only. Clearly fake.
      return Promise.resolve({
        ok: true,
        member: {
          serial_id: 100001,
          display_name: 'Demo Member',
          member_tier: 'none',
          member_status: 'none',
          gumroad_id: null,
          email: 'demo@example.com',
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString()
        }
      });
    }
    return fetch(config.nexusApiBase + '/api/v1/auth/redeem', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: token })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (json) {
        if (res.status >= 400 || !json.member) {
          throw new Error((json && json.error) || 'redeem failed');
        }
        return json;
      });
    });
  }

  // Redeem ?nexus_token=... if the hub just sent the member back.
  // The token is single-use and short-lived; it is stripped from
  // the URL either way so it never sits in history or gets shared.
  function redeemFromUrl() {
    var url = new URL(window.location.href);
    var token = url.searchParams.get('nexus_token');
    if (!token) return Promise.resolve(cachedMember());
    url.searchParams.delete('nexus_token');
    try { history.replaceState(null, '', url.href); } catch (e) {}
    return redeemToken(token).then(function (json) {
      cacheMember(json.member);
      return json.member;
    }).catch(function () {
      // Expired/used token: keep whatever session was already
      // cached; the site can offer sign-in again.
      return cachedMember();
    });
  }

  var NexusID = {
    /** Configure + redeem any returning token. Resolves to the
     *  signed-in member record, or null when signed out. */
    init: function (options) {
      if (options) {
        Object.keys(options).forEach(function (k) { config[k] = options[k]; });
      }
      return redeemFromUrl();
    },

    /** The cached member record, or null. Zero network cost. */
    getMember: function () { return cachedMember(); },

    isSignedIn: function () { return cachedMember() !== null; },

    /** Send the member to the hub. returnPath defaults to the
     *  current page; the hub only accepts allowlisted sites. */
    signIn: function (returnPath) {
      var back = returnPath
        ? new URL(returnPath, window.location.origin).href
        : window.location.href.split('#')[0];
      var hub = new URL(config.hubUrl);
      hub.searchParams.set('return_to', back);
      window.location.assign(hub.href);
    },

    /** Clear the local session. The hub session itself persists on
     *  the device, so signing back in is one bounce, no email. */
    signOut: function () { cacheMember(null); },

    /** Explicit re-check against Nexus (account page / checkout).
     *  Needs a fresh hub token, so in practice this re-runs the
     *  hub bounce silently when the hub session exists. Sites
     *  should call this rarely — that is the light-traffic design. */
    refresh: function () {
      NexusID.signIn(window.location.href.split('#')[0]);
    },

    /** fn(memberOrNull) on every session change. */
    onChange: function (fn) {
      if (typeof fn === 'function') listeners.push(fn);
    }
  };

  global.NexusID = NexusID;
})(window);
