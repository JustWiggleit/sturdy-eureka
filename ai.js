/* ============================================================================
 * MYTHOS — simple heuristic AI (v1). Drives the engine through the same
 * public API the UI uses. Deliberately basic; heuristics documented in README.
 * ========================================================================== */
(function (global) {
'use strict';
var E = global.MYTHOS;
var AI = {};
global.MYTHOS_AI = AI;

// card def registry (ai-local; engine holds its own copy)
var DEFS = {};
AI.setDefs = function (defs) { DEFS = {}; defs.forEach(function (d) { DEFS[d.id] = d; }); };
function Dd(uid_or_id, st) {
  var id = typeof uid_or_id === 'string' ? st.inst[uid_or_id].def : uid_or_id;
  return DEFS[id];
}
function handOf(st, pi) { return st.players[pi].hand.slice(); }
/* Sanity buffer: keep enough to survive next upkeep + feral hits from own board. */
function sanityBuffer(st, pi) {
  var buf = 3; // base caution
  var pl = st.players[pi];
  pl.aboms.forEach(function (u) {
    var it = st.inst[u];
    if (it.feral) {
      // A feral abomination hits its owner again at the attack phase —
      // reserve that hit (round 15).
      try { buf += E.effPower(st, u) || 0; } catch (e) {}
    } else {
      // This turn's upkeep is already settled by Main phase, but the same
      // bill comes due again next turn — reserve it now, or the AI spends
      // itself into a forced feral death next turn (round 15: Antigravity
      // 40→17 / 16→4 / 1 sanity, then a -4 feral snap). The old code only
      // counted upkeep that was still unpaid, which during Main is nothing.
      try { buf += E.effUpkeep(st, u) || 0; } catch (e) {}
    }
  });
  return buf;
}
/* Upkeep coming due next turn for board abominations (what the AI must
 * still be able to pay after spending this turn). */
function nextUpkeepDue(st, pi) {
  var total = 0;
  st.players[pi].aboms.forEach(function (u) {
    if (!st.inst[u].feral) {
      try { total += E.effUpkeep(st, u) || 0; } catch (e) {}
    }
  });
  return total;
}
function afford(st, pi, cost) {
  // Desperation: at low sanity the +3 caution buffer prices the AI out of
  // EVERYTHING and it freezes for turns while holding playable cards
  // (round 5, M8: 12 turns at 5 sanity, 7 cards in hand, no action).
  // At sanity <= 6 any card that does not kill the AI is affordable —
  // playing something beats playing nothing.
  // Round 15: desperation still respects the upkeep bill coming due next
  // turn — spending the upkeep reserve is what stranded the AI at 1
  // sanity with a Power-4 creature going feral for -3 (Antigravity).
  if (st.players[pi].sanity <= 6) return st.players[pi].sanity - cost > nextUpkeepDue(st, pi);
  return st.players[pi].sanity > cost + sanityBuffer(st, pi);
}

// Death-trigger abominations (engine destroyAbom): 9 Intern (+1 sanity),
// 35 Exit Interview (draw 2), 19 Whistleblower (foe discards at random).
function deathTriggerDef(defId) { return defId === 9 || defId === 35 || defId === 19; }
// What going feral costs: the snap hit (power, doubled for Shadow IT)
// plus the attack-phase feral hit, plus 2 to re-leash it later if the
// creature is worth reclaiming (power >= 1 — a 0-power creature is not).
function feralCost(st, uid) {
  var it = st.inst[uid], pow = E.effPower(st, uid);
  var hit = it.def === 36 ? pow * 2 : pow; // Shadow IT was never approved
  return 2 * hit + (pow >= 1 ? 2 : 0);
}
// Cheapest ritual fuel: the burned-out character whose sacrifice strands
// the least board power (a board abomination with no other handler goes
// feral when its handler is sacrificed). Staging abominations cost
// nothing — they advance unleashed, not feral. A sole character costs
// extra: sacrificing it strands the hand until a new character is played.
function bestFuel(st, pi, fuel) {
  var best = null, bestScore = Infinity;
  fuel.forEach(function (c) {
    var score = 0;
    var mine = st.players[pi].aboms.filter(function (a) {
      return st.inst[a].leashedTo === c;
    });
    mine.forEach(function (a) {
      var lc = Dd(a, st).leash || 0;
      var canReassign = st.players[pi].chars.some(function (x) {
        return x !== c && E.freeControl(st, x) >= lc;
      });
      if (!canReassign) score += E.effPower(st, a);
    });
    if (st.players[pi].chars.length <= 1) score += 3;
    if (score < bestScore) { bestScore = score; best = c; }
  });
  return best || fuel[0];
}
// Is this ritual worth its sanity cost + a burned-out character? The
// sacrifice itself is cheap (the character is already spent), so the
// question is the ritual's side effect. Called with the opts the AI would
// use (target/target2/leashTo already chosen).
function ritualWorthIt(st, pi, rid, opts) {
  var me = st.players[pi], foe = st.players[1 - pi];
  if (rid === 42) { // The Acquisition: only when it destroys at least as much of theirs as ours
    return foe.aboms.length >= me.aboms.length;
  }
  if (rid === 40) { // Tender Offer: needs a leash for the prize, and a prize worth stealing
    if (!opts.leashTo) return false;
    return E.effPower(st, opts.target) >= 3;
  }
  if (rid === 55) { // The Pivot: only a real upgrade — their best for our worst — and leashable after the swap
    if (!opts.target || !opts.target2) return false;
    if (E.effPower(st, opts.target) <= E.effPower(st, opts.target2)) return false;
    var need = Dd(opts.target, st).leash || 0;
    var handler = st.inst[opts.target2].leashedTo;
    var freed = handler ? (Dd(opts.target2, st).leash || 0) : 0;
    return me.chars.some(function (c) {
      return E.freeControl(st, c) + (c === handler ? freed : 0) >= need;
    });
  }
  if (rid === 39) { // Burn Rate: skip if it would burn out a character with an activated ability
    // (burnout itself does NOT strand abominations — only leaving play
    // does — but it switches the character's abilities off for good).
    return !me.chars.some(function (c) {
      var it = st.inst[c];
      return it.psan > 0 && it.psan <= 2 && E.activatedInfo(st, c);
    });
  }
  return true; // Poison Pill (41), Going Private (56): no harmful side effect
}
// Loose "can the AI do anything at all" check for the fast-path pass.
// Deliberately loose (playCost < sanity, base ability cost without the
// NDA +1): it only fires when NOTHING is possible even by the loosest
// measure, so it can never skip a turn where the real loop would act.
function aiCanDoAnything(st, pi) {
  var pl = st.players[pi];
  var i, j, k, m;
  for (i = 0; i < pl.hand.length; i++) {
    if (E.playCost(st, pi, st.inst[pl.hand[i]].def) < pl.sanity) return true;
  }
  var base = { 1: 2, 2: 1, 3: 3, 4: 2, 5: 1, 7: 2 };
  for (j = 0; j < pl.chars.length; j++) {
    var ab = E.activatedInfo(st, pl.chars[j]);
    if (ab && base[st.inst[pl.chars[j]].def] < pl.sanity) return true;
  }
  for (k = 0; k < pl.aboms.length; k++) {
    var f = pl.aboms[k];
    if (st.inst[f].feral && pl.sanity > 4) {
      var lc = Dd(f, st).leash || 0;
      for (m = 0; m < pl.chars.length; m++) {
        if (E.freeControl(st, pl.chars[m]) >= lc) return true;
      }
    }
  }
  return false;
}

AI.mulliganDecision = function (st, pi) {
  // mulligan if no character in opening hand
  return !handOf(st, pi).some(function (u) { return Dd(u, st).type === 'Character'; });
};

AI.upkeep = function (st, pi) {
  var list = E.upkeepList(st, pi);
  // Red Stapler: offered to the first upkeep>0 creature the AI actually
  // pays for (round 15: was pinned to list position 0, which could be a
  // 0-upkeep creature under the new power-first sort, or a creature the AI
  // deliberately lets go feral — either way the stapler was wasted).
  var hasStaple = st.players[pi].arts.some(function (a) { return st.inst[a].def === 49; });
  var stapleUsed = false;
  // Pay the creatures that would hurt most going feral FIRST (round 15):
  // when the AI cannot pay every upkeep, the skipped creatures' snap hits
  // decide whether it lives — a skipped Power-4 creature at 1 sanity is a
  // -4 death, while a skipped Power-1 creature is a scratch. Sort by feral
  // snap (Power) descending, upkeep descending as tiebreak. The old
  // upkeep-first order could pay a cheap low-power creature and leave a
  // lethal snap unpaid.
  list.sort(function (a, b) {
    var pa = 0, pb = 0, ua = 0, ub = 0;
    try { pa = E.effPower(st, a) || 0; } catch (e) {}
    try { pb = E.effPower(st, b) || 0; } catch (e) {}
    try { ua = E.effUpkeep(st, a) || 0; } catch (e) {}
    try { ub = E.effUpkeep(st, b) || 0; } catch (e) {}
    return (pb - pa) || (ub - ua);
  });
  list.forEach(function (u) {
    var uck = E.effUpkeep(st, u);
    // Tentatively offer the stapler (-1) to this creature; it is only
    // committed if the AI actually pays — a skip rolls it on to the next.
    var useStaple = hasStaple && !stapleUsed && uck > 0;
    var effUck = useStaple ? Math.max(0, uck - 1) : uck;
    // Pay any upkeep the AI survives — going feral costs the creature's
    // power twice (the snap hit + the attack-phase feral hit) plus 2 to
    // re-leash it, so paying is almost always cheaper. The > 0 guard means
    // the AI never pays itself to death (round 5: the M3 5→-5 death was
    // feral double-hits, not upkeep payment).
    // EXCEPTION (round 6, deliberate feral): when going feral costs LESS
    // than the upkeep — a 0-power creature (e.g. a Layoff Swarm with
    // nothing burned out) hits for 0 and is not worth reclaiming — skip
    // the upkeep on purpose instead of paying sanity for nothing.
    // Round 15: the lethal hole was never the payment (canPay already
    // forbids paying into <= 0) — it was the SKIP: at 1 sanity, skipping
    // a Power-4 creature deals a -4 feral snap hit. Nothing can save the
    // AI at that point; the fix is upstream (sanityBuffer/afford reserve
    // next turn's upkeep, so the AI never arrives at upkeep with 1 sanity
    // and a Power-4 creature on board) plus this power-first order, which
    // pays the most dangerous snaps first when it cannot pay everything.
    var canPay = st.players[pi].sanity - effUck > 0;
    var worthPaying = feralCost(st, u) >= effUck;
    var pay = effUck === 0 || (canPay && worthPaying);
    if (pay && useStaple) stapleUsed = true;
    if (!pay) useStaple = false;
    if (!pay && canPay && effUck > 0)
      E.log(st, st.players[pi].name + ' lets ' + Dd(u, st).name + ' go feral — its upkeep (' + uck + '◈) costs more than the creature is worth.');
    E.upkeepAction(st, pi, u, pay, useStaple);
    if (st.pending && st.pending.player === pi) AI.decide(st);
  });
};

function tryPlay(st, pi, uid, extra, played) {
  var chk = E.canPlay(st, pi, uid);
  if (!chk.ok) return false;
  var opts = extra || {};
  if (chk.need === 'leash' || chk.need === 'mole') {
    if (!chk.leashOptions.length) return false;
    // prefer own characters; first with room
    var own = chk.leashOptions.filter(function (o) { return !o.foe; });
    opts.leashTo = (own[0] || chk.leashOptions[0]).char;
  } else if (chk.need === 'boardsplit') {
    var chars = st.players[pi].chars.filter(function (c) { return E.freeControl(st, c) > 0; });
    if (!chars.length) return false;
    var split = [], rem = 3;
    chars.forEach(function (c) {
      if (rem <= 0) return;
      var n = Math.min(rem, E.freeControl(st, c));
      if (n > 0) { split.push({ char: c, n: n }); rem -= n; }
    });
    if (rem > 0) return false;
    opts.split = split;
  } else if (chk.need === 'target') {
    var tg = E.legalTargets(st, pi, chk.targetSpec);
    if (!tg.length) return false;
    opts.target = tg[0];
  }
  var r = E.playCard(st, pi, uid, opts);
  if (r.ok && played) played.push({ name: Dd(uid, st).name, cost: chk.cost });
  if (st.pending && st.pending.player === pi) AI.decide(st);
  return r.ok;
}

AI.main = function (st, pi) {
  var played = []; // cards played this main phase (for UI summaries)
  // Fast path: a dead hand. If nothing is even loosely affordable, no
  // ability is usable, and no feral can be re-leashed, skip the whole
  // evaluation loop and pass explicitly (round 6) instead of churning
  // through every step on a turn the AI cannot act on.
  if (!aiCanDoAnything(st, pi)) {
    E.log(st, st.players[pi].name + ' passes (nothing to play).');
    played.passed = true;
    return played;
  }
  var guard = 0, acted = true;
  while (acted && guard++ < 40 && st.winner == null) {
    acted = false;
    var hand = handOf(st, pi);
    // 1. rituals — sacrifice a burned-out character as fuel, but only when
    // the ritual is worth its cost (round 6: strategic sacrifice, not
    // ritual-for-ritual's-sake). The third ritual wins the game outright,
    // so it is always worth it (lethal cost aside).
    for (var i = 0; i < hand.length && !acted; i++) {
      var d = Dd(hand[i], st);
      if (d.type !== 'Ritual') continue;
      var info = E.ritualInfo(st, pi, hand[i]);
      if (!info.ok) continue;
      // Never pay a lethal ritual cost: payCost kills the AI BEFORE the
      // ritual resolves, so the ritual can never complete or win the game.
      if (info.cost >= st.players[pi].sanity) continue;
      var rid = st.inst[hand[i]].def;
      var winning = st.players[pi].ritualsDone.length >= 2;
      var opts = { sac: bestFuel(st, pi, info.fuel) };
      if (info.need) {
        if (rid === 55) { // The Pivot: their best for our worst
          var foeAbs = E.legalTargets(st, pi, 'enemy_abom');
          var ownAbs = E.legalTargets(st, pi, 'any_abom').filter(function (u) { return st.inst[u].controller === pi; });
          if (!foeAbs.length || !ownAbs.length) continue;
          foeAbs.sort(function (a, b) { return E.effPower(st, b) - E.effPower(st, a); });
          ownAbs.sort(function (a, b) { return E.effPower(st, a) - E.effPower(st, b); });
          opts.target = foeAbs[0];
          opts.target2 = ownAbs[0];
        } else {
          var tg = E.legalTargets(st, pi, info.targetSpec);
          if (!tg.length) continue;
          if (rid === 40) {
            // Tender Offer: juiciest enemy abomination
            tg.sort(function (a, b) { return E.effPower(st, b) - E.effPower(st, a); });
          }
          opts.target = tg[0];
          if (rid === 40) {
            var cs = st.players[pi].chars.filter(function (c) {
              return E.freeControl(st, c) >= (Dd(opts.target, st).leash || 0);
            });
            if (cs[0]) opts.leashTo = cs[0];
          }
        }
      }
      if (!winning && !ritualWorthIt(st, pi, rid, opts)) continue;
      var r = E.performRitual(st, pi, hand[i], opts);
      if (r.ok) { acted = true; played.push({ name: Dd(hand[i], st).name, cost: info.cost }); }
      if (st.pending && st.pending.player === pi) AI.decide(st);
    }
    if (acted || st.winner != null) continue;
    // 2. characters, cheapest first
    var chars = hand.filter(function (u) { return Dd(u, st).type === 'Character'; })
      .sort(function (a, b) { return E.playCost(st, pi, st.inst[a].def) - E.playCost(st, pi, st.inst[b].def); });
    for (var c = 0; c < chars.length && !acted; c++) {
      if (afford(st, pi, E.playCost(st, pi, st.inst[chars[c]].def)) && tryPlay(st, pi, chars[c], null, played)) acted = true;
    }
    if (acted) continue;
    // 3. locations / artifacts / effects
    var perm = hand.filter(function (u) {
      var t = Dd(u, st).type; return t === 'Location' || t === 'Artifact' || t === 'Effect';
    }).sort(function (a, b) { return E.playCost(st, pi, st.inst[a].def) - E.playCost(st, pi, st.inst[b].def); });
    for (var q = 0; q < perm.length && !acted; q++) {
      if (afford(st, pi, E.playCost(st, pi, st.inst[perm[q]].def)) && tryPlay(st, pi, perm[q], null, played)) acted = true;
    }
    if (acted) continue;
    // 4. traps (max 2 set)
    if (st.players[pi].traps.length < 2) {
      var traps = hand.filter(function (u) { return Dd(u, st).type === 'Trap'; });
      for (var t2 = 0; t2 < traps.length && !acted; t2++) {
        var tc = E.playCost(st, pi, st.inst[traps[t2]].def);
        if (afford(st, pi, tc) && E.setTrap(st, pi, traps[t2]).ok) {
          acted = true;
          played.push({ name: Dd(traps[t2], st).name + ' (trap set)', cost: tc });
        }
      }
    }
    if (acted) continue;
    // 5. abominations, best power-per-cost first
    var abs = hand.filter(function (u) { return Dd(u, st).type === 'Abomination'; });
    abs.sort(function (a, b) {
      var da = Dd(a, st), db = Dd(b, st);
      return ((db.power || 0) / Math.max(1, E.playCost(st, pi, db.id))) - ((da.power || 0) / Math.max(1, E.playCost(st, pi, da.id)));
    });
    for (var b2 = 0; b2 < abs.length && !acted; b2++) {
      if (afford(st, pi, E.playCost(st, pi, st.inst[abs[b2]].def)) && tryPlay(st, pi, abs[b2], null, played)) acted = true;
    }
    if (acted) continue;
    // 6. actions
    for (var a2 = 0; a2 < hand.length && !acted; a2++) {
      var dd = Dd(hand[a2], st);
      if (dd.type !== 'Action') continue;
      var id = st.inst[hand[a2]].def, cost = E.playCost(st, pi, id);
      if (!afford(st, pi, cost)) continue;
      if (id === 46 && !st.players[1 - pi].chars.length) continue;      // Reply All: needs targets
      if (id === 59) {                                                  // Downsizing
        var tg2 = E.legalTargets(st, pi, 'enemy_char_le2');
        if (!tg2.length) continue;
        if (tryPlay(st, pi, hand[a2], { target: tg2[0] }, played)) acted = true;
        continue;
      }
      if (id === 45) {                                                  // PIP: heal most damaged / buff
        var mine = st.players[pi].chars.slice().sort(function (x, y) {
          return (st.inst[x].psan / st.inst[x].maxPsan) - (st.inst[y].psan / st.inst[y].maxPsan);
        });
        if (!mine.length) continue;
        if (tryPlay(st, pi, hand[a2], { target: mine[0] }, played)) acted = true;
        continue;
      }
      if (tryPlay(st, pi, hand[a2], null, played)) acted = true;
    }
    if (acted) continue;
    // 7. activated abilities
    var myChars = st.players[pi].chars;
    for (var z = 0; z < myChars.length && !acted; z++) {
      var ab = E.activatedInfo(st, myChars[z]);
      if (!ab) continue;
      var idd = st.inst[myChars[z]].def;
      var base = { 1: 2, 2: 1, 3: 3, 4: 2, 5: 1, 7: 2 }[idd];
      if (!afford(st, pi, base + 1)) continue;
      if (idd === 3 || idd === 4) { if (E.activate(st, pi, myChars[z]).ok) acted = true; } // draw
      else if (idd === 1 || idd === 2) {
        var hurt = myChars.filter(function (x) { return st.inst[x].psan < st.inst[x].maxPsan; });
        if (hurt.length && E.activate(st, pi, myChars[z], hurt[0]).ok) acted = true;
      } else if (idd === 5) {
        var ec = st.players[1 - pi].chars;
        if (ec.length && st.players[pi].sanity > 10 && E.activate(st, pi, myChars[z], ec[0]).ok) acted = true;
      } else if (idd === 7) {
        var good = st.players[pi].discard.filter(function (x) {
          var t = Dd(x, st).type; return t === 'Character' || t === 'Abomination';
        });
        if (good.length && st.players[pi].sanity > 10 && E.activate(st, pi, myChars[z], good[0]).ok) acted = true;
      }
    }
    if (acted) continue;
    // 8. re-leash ferals — only creatures worth reclaiming (power >= 1):
    // a 0-power feral (e.g. a Layoff Swarm with nothing burned out) deals
    // no feral damage and attacks for nothing, so 2 sanity to re-leash it
    // is wasted (round 6).
    var ferals = st.players[pi].aboms.filter(function (u) { return st.inst[u].feral; });
    for (var f = 0; f < ferals.length && !acted; f++) {
      if (E.effPower(st, ferals[f]) < 1) continue;
      var lc = Dd(ferals[f], st).leash || 0;
      var cs2 = st.players[pi].chars.filter(function (x) { return E.freeControl(st, x) >= lc; });
      if (cs2.length && st.players[pi].sanity > 4 && E.releash(st, pi, ferals[f], cs2[0]).ok) acted = true;
    }
  }
  // Explicit pass: the AI did nothing this main phase. Every successful
  // step `continue`s out of its iteration, so the loop only runs a second
  // iteration if the first one acted — a guard that never advanced past 1
  // with an empty played list means nothing happened. Log it so the pass
  // is visible in the game log instead of silent.
  if (played.length === 0 && guard <= 1 && st.winner == null) {
    E.log(st, st.players[pi].name + ' passes (nothing to play).');
    played.passed = true;
  }
  return played;
};

AI.declareAttacks = function (st, pi) {
  var foe = 1 - pi;
  // slice(): declaring an attacker can trigger HR Complaint, and if the AI
  // sacrifices the attacker the aboms array mutates mid-loop (skipping the
  // next abomination — e.g. a Paper Jam that must attack).
  st.players[pi].aboms.slice().forEach(function (u) {
    if (!E.canAttack(st, u)) return;
    // v1: everything goes at the enemy sanity pool
    var r = E.declareAttacker(st, pi, u, { kind: 'player', player: foe });
    if (st.pending && st.pending.player === pi) AI.decide(st);
  });
};

AI.assignBlockers = function (st, pi) {
  // pi is the defender
  var mapping = {};
  st.attackers.forEach(function (a) {
    var apow = E.effPower(st, a.uid);
    var aflesh = E.effFlesh(st, a.uid);
    var cands = st.players[pi].aboms.concat(st.players[pi].chars).filter(function (u) {
      return E.canBlock(st, u);
    });
    // Score each candidate blocker as a TRADE, not just a body (round 6:
    // strategic sacrifice). A blocker that dies is worth it when the trade
    // kills a bigger attacker, triggers a death payoff, or soaks a big hit
    // with a cheap body. A burned-out character is a free blocker — it is
    // already spent, cannot burn out further, and stays ritual fuel
    // (burnout does NOT strand its abominations — only leaving play does).
    // A healthy character with an activated ability is never thrown away
    // for nothing; a disposable one may soak a big hit.
    var best = null;
    cands.forEach(function (u) {
      var d = Dd(u, st);
      var isChar = d.type === 'Character';
      var bpow = isChar ? E.effControl(st, u) : E.effPower(st, u);
      var bflesh = isChar ? st.inst[u].psan : E.effFlesh(st, u);
      var kills = bpow >= aflesh;
      var dies = apow >= bflesh; // abom destroyed / character burned out
      var survives = !dies;
      var score = 0;
      if (kills) score += 3;
      if (survives) score += 2;
      if (dies && deathTriggerDef(d.id)) score += 2; // payoff on death
      if (isChar && st.inst[u].psan <= 0) score += 2; // free burned-out body
      if (!isChar && dies && !kills && apow >= 3 &&
          E.playCost(st, pi, d.id) <= 2 && bpow <= 2) score += 2; // cheap chump soaks a big hit
      if (isChar && dies && !kills && !E.activatedInfo(st, u) && apow >= 4) score += 2; // disposable character soaks a big hit
      if (!best || score > best.score) best = { u: u, score: score };
    });
    // Lethal save: if the unblocked hit would kill the AI, block with
    // anything — losing a creature beats losing the game.
    var lethal = a.target && a.target.kind === 'player' && apow >= st.players[pi].sanity;
    if (best && (best.score >= 2 || lethal)) {
      var r = E.declareBlocker(st, pi, best.u, a.uid);
      if (r.ok) mapping[a.uid] = best.u;
    }
  });
  return mapping;
};

AI.discardDown = function (st, pi) {
  var pl = st.players[pi];
  while (pl.hand.length > 7) {
    var h = pl.hand.slice().sort(function (a, b) {
      return E.playCost(st, pi, st.inst[b].def) - E.playCost(st, pi, st.inst[a].def);
    });
    E.discard(st, pi, h[0]);
  }
};

AI.decide = function (st) {
  var pd = st.pending;
  if (!pd) return;
  var pi = pd.player, pl = st.players[pi];
  switch (pd.kind) {
    case 'temp':
      E.decide(st, pl.sanity > 8 ? 'pay' : 'return'); break;
    case 'hr': {
      // Sacrifice the attacker when its death pays (Intern / Exit Interview /
      // Whistleblower): the death trigger fires AND the 3-sanity settlement
      // is saved — strictly better than paying. Otherwise pay when the AI
      // can afford it, sacrifice when it cannot (round 5 rule).
      var atkDef = st.inst[pd.attackerUid] ? st.inst[pd.attackerUid].def : null;
      E.decide(st, deathTriggerDef(atkDef) ? 'sacrifice' : (pl.sanity > 10 ? 'pay' : 'sacrifice'));
      break;
    }
    case 'wisp_discard': {
      var h = pl.hand.slice().sort(function (a, b) {
        return E.playCost(st, pi, st.inst[b].def) - E.playCost(st, pi, st.inst[a].def);
      });
      E.decide(st, { uid: h[0] }); break;
    }
    case 'coffee': {
      var hurt = pl.chars.filter(function (x) { return st.inst[x].psan < st.inst[x].maxPsan; });
      E.decide(st, { uid: hurt[0] || null }); break;
    }
    case 'fulltimer': E.decide(st, { take: true }); break;
    case 'restructurer': {
      var locs = st.players[1 - pi].locs.concat(pl.locs);
      E.decide(st, { uid: locs[0] || null }); break;
    }
    case 'mimic': E.decide(st, { toBottom: false }); break;
    case 'auditor': E.decide(st, true); break;
    case 'sleep_pick': {
      var ec = st.players[1 - pi].chars.slice().sort(function (a, b) {
        return E.effControl(st, b) - E.effControl(st, a);
      });
      E.decide(st, { uid: ec[0] || null }); break;
    }
    default: E.decide(st, null);
  }
};

if (typeof module !== 'undefined' && module.exports) module.exports = AI;
})(typeof window !== 'undefined' ? window : global);
