(function () {
  "use strict";

  var FALL_MS = 1800;
  var SPAWN_EVERY = 900;
  var CUT_MS = 10000;
  var LIMIT_MS = 30000;
  var KEY = "namgigo30-v1";

  var phase = "boot";
  var round = null;
  var storageOk = true;
  var storageNote = "";
  var lastNow = 0;
  var previewShownAt = null;
  var firstInputAt = null;
  var finished = false;
  var revealed = false;
  var nodes = new Map();
  var popTimer = 0;

  var $ = function (id) { return document.getElementById(id); };

  function mulberry32(a) {
    return function () {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeSchedule(seed) {
    var rand = mulberry32(seed);
    var items = [];
    var i = 0;
    for (var t = 700; t < LIMIT_MS - 400; t += SPAWN_EVERY) {
      items.push({ id: i++, spawnAt: t, lane: (rand() * 3) | 0, resolved: false });
    }
    return items;
  }

  function markPast(r) {
    for (var i = 0; i < r.schedule.length; i++) {
      var item = r.schedule[i];
      if (item.spawnAt + FALL_MS <= r.elapsed) item.resolved = true;
    }
  }

  function newSample() {
    var r = {
      sample: true,
      savedAt: Date.now() - 2 * 86400000,
      seed: 20251215,
      elapsed: 14000,
      limit: LIMIT_MS,
      lane: 0,
      catches: 1,
      misses: 4,
      coinFace: "heads",
      coinFixed: true,
      cutDone: true,
      schedule: makeSchedule(20251215),
    };
    markPast(r);
    return r;
  }

  function newFresh() {
    var seed = (Date.now() ^ ((Math.random() * 0x100000000) >>> 0)) >>> 0;
    var rand = mulberry32(seed);
    return {
      sample: false,
      savedAt: Date.now(),
      seed: seed,
      elapsed: 0,
      limit: LIMIT_MS,
      lane: 1,
      catches: 0,
      misses: 0,
      coinFace: rand() < 0.5 ? "heads" : "tails",
      coinFixed: false,
      cutDone: false,
      schedule: makeSchedule(seed ^ 0xa5a5a5a5),
    };
  }

  function scoreOf(face, catches, misses) {
    return face === "heads" ? misses * 2 : catches;
  }

  function projectStay(r) {
    var catches = r.catches;
    var misses = r.misses;
    for (var i = 0; i < r.schedule.length; i++) {
      var item = r.schedule[i];
      if (item.resolved) continue;
      var landAt = item.spawnAt + FALL_MS;
      if (landAt <= r.elapsed || landAt > r.limit) continue;
      if (item.lane === r.lane) catches += 1;
      else misses += 1;
    }
    return {
      catches: catches,
      misses: misses,
      score: scoreOf(r.coinFace, catches, misses),
    };
  }

  function faceLabel(face) {
    return face === "heads" ? "앞면" : "뒷면";
  }

  function faceRule(face) {
    return face === "heads" ? "점수 = 놓친 수 × 2" : "점수 = 잡은 수";
  }

  function agoLabel(ts) {
    var min = Math.round(Math.max(0, Date.now() - ts) / 60000);
    if (min < 1) return "방금";
    if (min < 60) return min + "분 전";
    var hr = Math.round(min / 60);
    if (hr < 24) return hr + "시간 전";
    return Math.round(hr / 24) + "일 전";
  }

  function longAbsence(ts) {
    return Date.now() - ts >= 3600000;
  }

  function say(text) {
    $("live").textContent = text;
  }

  function readStore() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return { ok: true, data: null };
      var data = JSON.parse(raw);
      if (!data || data.version !== 1) return { ok: false, reason: "저장된 판의 형식을 읽을 수 없습니다." };
      return { ok: true, data: data };
    } catch (err) {
      return { ok: false, reason: "이 브라우저에는 끊긴 판을 남기거나 읽지 못합니다. 이번 30초만 진행합니다." };
    }
  }

  function writeStore(data) {
    if (!storageOk) return;
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch (err) {
      storageOk = false;
      storageNote = "플레이 도중 저장이 막혔습니다. 이 판을 나가면 이어지지 않습니다.";
      render();
    }
  }

  function persist() {
    if (!round || phase === "result" || phase === "empty") return;
    writeStore({
      version: 1,
      declinedSample: false,
      round: round,
    });
  }

  function clearRound(declined) {
    writeStore({ version: 1, declinedSample: !!declined, round: null });
  }

  function showBanner(text) {
    var el = $("banner");
    if (!text) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.hidden = false;
    el.textContent = text;
  }

  function renderBasket() {
    var board = $("board");
    var basket = $("basket");
    var w = board.clientWidth / 3;
    basket.style.width = Math.max(36, w - 18) + "px";
    basket.style.left = round.lane * w + 9 + "px";
    for (var i = 0; i < 3; i++) {
      var stood = $("stood" + i);
      var show = phase === "interrupted" && round && longAbsence(round.savedAt) && round.lane === i;
      stood.hidden = !show;
      stood.parentElement.classList.toggle("stood-here", show);
    }
  }

  function clearPieces() {
    nodes.forEach(function (node) { node.remove(); });
    nodes.clear();
  }

  function placePiece(item, progress, ghost) {
    var board = $("board");
    var node = nodes.get(item.id);
    if (!node) {
      node = document.createElement("div");
      node.className = "piece";
      board.appendChild(node);
      nodes.set(item.id, node);
    }
    node.classList.toggle("ghost", !!ghost);
    var col = board.clientWidth / 3;
    var travel = board.clientHeight - 36;
    node.style.left = item.lane * col + col / 2 + "px";
    node.style.top = Math.max(0, progress) * travel + "px";
  }

  function renderAir(nowElapsed, ghost) {
    var seen = new Set();
    if (!round) return;
    for (var i = 0; i < round.schedule.length; i++) {
      var item = round.schedule[i];
      if (item.resolved) continue;
      var progress = (nowElapsed - item.spawnAt) / FALL_MS;
      if (progress <= 0 || progress >= 1) continue;
      placePiece(item, progress, ghost);
      seen.add(item.id);
    }
    nodes.forEach(function (node, id) {
      if (!seen.has(id)) {
        node.remove();
        nodes.delete(id);
      }
    });
  }

  function renderPreview() {
    var box = $("preview");
    var show = phase === "interrupted" && round;
    box.hidden = !show;
    if (!show) return;
    revealed = true;
    if (previewShownAt == null) previewShownAt = performance.now();
    var projected = projectStay(round);
    var where = longAbsence(round.savedAt) ? "오래 비운 자리" : "끊긴 자리";
    $("previewKicker").textContent = where + " · 아직 반영 전";
    $("previewFace").textContent = faceLabel(round.coinFace) + " · " + faceRule(round.coinFace);
    $("previewScore").textContent = "그대로 두면 " + projected.score + "점";
    $("previewNote").textContent = "놓침 " + projected.misses + " · 잡음 " + projected.catches + ". 칸을 옮기면 수가 바뀌고, 면은 그대로입니다.";
  }

  function render() {
    var empty = $("empty");
    var result = $("result");
    var controls = $("controls");
    empty.hidden = phase !== "empty";
    result.hidden = phase !== "result";
    controls.hidden = phase === "empty" || phase === "result";
    $("left").disabled = phase !== "playing" && phase !== "interrupted";
    $("right").disabled = phase !== "playing" && phase !== "interrupted";

    if (!round || phase === "empty") {
      $("eyebrow").textContent = "남겨 둔 판 없음";
      $("sub").textContent = "오래 비운 판이 여기 없으면, 30초를 새로 시작합니다.";
      $("time").textContent = "30.0";
      $("catches").textContent = "0";
      $("misses").textContent = "0";
      $("preview").hidden = true;
      $("basket").hidden = true;
      clearPieces();
      $("sampleNote").hidden = true;
      showBanner(storageNote);
      var dropGone = $("dropSample");
      if (dropGone) dropGone.hidden = true;
      return;
    }

    $("basket").hidden = false;
    var left = Math.max(0, (round.limit - round.elapsed) / 1000);
    $("time").textContent = left.toFixed(1);
    $("catches").textContent = String(round.catches);
    $("misses").textContent = String(round.misses);

    if (phase === "interrupted") {
      $("eyebrow").textContent = longAbsence(round.savedAt) ? "오래 비운 자리" : "끊긴 자리";
      $("sub").textContent = agoLabel(round.savedAt) + " 멈춘 판입니다. 그대로 이어하거나 칸을 옮깁니다.";
    } else if (phase === "playing") {
      $("eyebrow").textContent = revealed ? faceLabel(round.coinFace) + " · 끝나면 반영" : "떨어지는 점을 받기";
      $("sub").textContent = revealed
        ? faceRule(round.coinFace) + ". 면은 이미 정해져 있습니다."
        : "받은 점은 잡음, 바닥에 닿으면 놓침입니다.";
    } else if (phase === "result") {
      $("eyebrow").textContent = "결과";
      $("sub").textContent = "한 판의 조작은 " + (round.elapsed / 1000).toFixed(1) + "초였습니다.";
    }

    renderPreview();
    renderBasket();
    if (phase === "playing") renderAir(round.elapsed, false);
    else if (phase === "interrupted") renderAir(round.elapsed, true);
    else clearPieces();

    var note = $("sampleNote");
    if (round.sample) {
      note.hidden = false;
      note.textContent = round.coinFixed
        ? "처음의 잡음 1·놓침 4와 앞면은 예시 데이터입니다. 직접 시작하는 판의 동전은 앞·뒤가 반반입니다."
        : "이 숫자의 시작값은 예시 데이터였습니다.";
    } else {
      note.hidden = true;
    }
    showBanner(storageNote);
    var dropBtn = $("dropSample");
    if (dropBtn) dropBtn.hidden = !(round && round.sample && phase !== "result");
  }

  function enterInterrupted(reason) {
    phase = "interrupted";
    round.savedAt = reason === "resume" ? round.savedAt : Date.now();
    if (reason !== "resume") {
      previewShownAt = null;
      firstInputAt = null;
    }
    persist();
    var projected = projectStay(round);
    say(
      (longAbsence(round.savedAt) ? "오래 비운 자리. " : "끊긴 자리. ") +
      faceLabel(round.coinFace) + ". 그대로 두면 " + projected.score + "점. 아직 반영 전."
    );
    render();
  }

  function resolveDue() {
    var flashed = false;
    for (var i = 0; i < round.schedule.length; i++) {
      var item = round.schedule[i];
      if (item.resolved) continue;
      if (item.spawnAt + FALL_MS > round.elapsed) continue;
      item.resolved = true;
      if (item.lane === round.lane) {
        round.catches += 1;
        flashed = true;
      } else {
        round.misses += 1;
      }
    }
    if (flashed) {
      $("basket").classList.add("flash");
      clearTimeout(popTimer);
      popTimer = setTimeout(function () { $("basket").classList.remove("flash"); }, 120);
    }
  }

  function finish() {
    phase = "result";
    finished = true;
    round.elapsed = Math.min(round.elapsed, round.limit);
    var score = scoreOf(round.coinFace, round.catches, round.misses);
    var reaction = previewShownAt != null && firstInputAt != null
      ? (firstInputAt - previewShownAt) / 1000
      : null;
    $("resultKicker").textContent = faceLabel(round.coinFace) + "이 반영되었습니다";
    $("resultScore").textContent = score + "점";
    $("resultFormula").textContent = round.coinFace === "heads"
      ? "놓친 " + round.misses + " × 2 = " + score + "점. 잡은 수는 반영하지 않았습니다."
      : "잡은 " + round.catches + " = " + score + "점. 놓친 수는 반영하지 않았습니다.";
    var reactionText = reaction == null
      ? "미리보기 뒤 첫 입력은 이번 판에서 측정되지 않았습니다."
      : "미리보기 뒤 첫 입력까지 " + reaction.toFixed(1) + "초 (이 브라우저에서 측정).";
    var over = round.elapsed - LIMIT_MS > 50;
    $("resultMeasure").textContent = reactionText + " 끝까지 마침. 조작 " +
      (round.elapsed / 1000).toFixed(1) + "초. " +
      (over ? "30초를 넘겼습니다." : "30초를 넘기지 않았습니다.");
    say($("resultKicker").textContent + " " + score + "점");
    clearRound(false);
    clearPieces();
    render();
    $("again").focus();
  }

  function begin(next, interrupted) {
    round = next;
    phase = interrupted ? "interrupted" : "playing";
    finished = false;
    revealed = interrupted;
    previewShownAt = null;
    firstInputAt = null;
    clearPieces();
    if (interrupted) enterInterrupted("resume");
    else {
      say("30초를 시작합니다. 떨어지는 점을 받으세요.");
      persist();
      render();
    }
  }

  function resumeInPlace() {
    if (!round || phase !== "interrupted") return;
    if (firstInputAt == null) firstInputAt = performance.now();
    phase = "playing";
    say("그대로 이어 합니다. " + faceRule(round.coinFace) + ".");
    persist();
    render();
  }

  function onMove(dir) {
    if (!round || (phase !== "playing" && phase !== "interrupted")) return;
    if (firstInputAt == null) firstInputAt = performance.now();
    if (phase === "interrupted") {
      phase = "playing";
      round.savedAt = Date.now();
      say("칸을 옮겨 이어 합니다. " + faceRule(round.coinFace) + ".");
    }
    round.lane = Math.max(0, Math.min(2, round.lane + dir));
    persist();
    render();
  }

  function frame(now) {
    if (!lastNow) lastNow = now;
    var dt = Math.min(50, now - lastNow);
    lastNow = now;

    if (phase === "playing" && round && now - lastPersist > 1000) {
      lastPersist = now;
      round.savedAt = Date.now();
      persist();
    }

    if (phase === "playing" && round) {
      if (!round.cutDone && round.elapsed < CUT_MS && round.elapsed + dt >= CUT_MS) {
        round.elapsed = CUT_MS;
        resolveDue();
        round.cutDone = true;
        enterInterrupted("cut");
      } else {
        round.elapsed = Math.min(round.limit, round.elapsed + dt);
        resolveDue();
        if (round.elapsed >= round.limit) finish();
        else render();
      }
    } else if (phase === "interrupted" && round) {
      var ghostTime = round.elapsed + ((now / PREVIEW_LOOP_SLOW) % 1) * Math.min(2800, round.limit - round.elapsed);
      renderAir(ghostTime, true);
    }

    requestAnimationFrame(frame);
  }

  var PREVIEW_LOOP_SLOW = 2800;
  var lastPersist = 0;

  function boot() {
    var stored = readStore();
    if (!stored.ok) {
      storageOk = false;
      storageNote = stored.reason;
      begin(newFresh(), false);
      return;
    }
    if (stored.data && stored.data.round && Array.isArray(stored.data.round.schedule)) {
      markPast(stored.data.round);
      begin(stored.data.round, true);
      return;
    }
    if (stored.data && stored.data.declinedSample) {
      phase = "empty";
      round = null;
      render();
      say("남겨 둔 판이 없습니다.");
      return;
    }
    begin(newSample(), true);
  }

  $("left").addEventListener("click", function () { onMove(-1); });
  $("right").addEventListener("click", function () { onMove(1); });
  $("resume").addEventListener("click", function () { resumeInPlace(); });
  $("start").addEventListener("click", function () { begin(newFresh(), false); });
  $("showSample").addEventListener("click", function () { begin(newSample(), true); });
  $("again").addEventListener("click", function () { begin(newFresh(), false); });

  document.addEventListener("keydown", function (e) {
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      onMove(e.key === "ArrowLeft" ? -1 : 1);
    } else if (e.key === "Enter" && phase === "interrupted") {
      e.preventDefault();
      resumeInPlace();
    } else if (e.key === "Enter" && phase === "result") {
      e.preventDefault();
      begin(newFresh(), false);
    } else if (e.key === "Enter" && phase === "empty") {
      e.preventDefault();
      begin(newFresh(), false);
    }
  });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden && phase === "playing") {
      round.cutDone = true;
      enterInterrupted("hidden");
    }
  });

  window.addEventListener("pagehide", function () {
    if (!round || (phase !== "playing" && phase !== "interrupted")) return;
    if (phase === "playing") round.savedAt = Date.now();
    writeStore({ version: 1, declinedSample: false, round: round });
  });

  window.addEventListener("resize", function () {
    if (round) renderBasket();
  });

  var drop = document.createElement("button");
  drop.type = "button";
  drop.id = "dropSample";
  drop.className = "texty";
  drop.textContent = "예시 판 지우기";
  drop.addEventListener("click", function () {
    clearRound(true);
    round = null;
    phase = "empty";
    clearPieces();
    say("예시 판을 지웠습니다. 남겨 둔 판이 없습니다.");
    render();
  });
  document.querySelector(".about").appendChild(drop);

  boot();
  requestAnimationFrame(frame);
})();
