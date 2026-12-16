/**
 * The phone page's script, as plain browser JavaScript in a string, so it goes inline with the
 * page and nothing is built or fetched for it. What it does (plan 3.8):
 * - opens the link only on its own button's tap, or inside Telegram's app with its signed initData;
 * - draws the newest frame on a canvas and acks it, and maps a tap through any zoom to the page;
 * - keeps a transparent input over the focused field with that field's keyboard, so typing echoes
 *   on the phone (dots for a password) and only inserted text and three keys go up;
 * - pinch and double-tap zoom, and pans the field above the soft keyboard;
 * - Done, Stop, the menu, the time ring, "Looks like you're through", and reconnecting.
 * Reconnecting (decision CB3): a banner stays up while the socket is down; it comes back at once
 * when the phone is online again, the page is shown again or the phone turns, and after 10 s of
 * silence from a server that beats every 3 s; and a socket it has left can say nothing to it.
 * A dot shows where a tap landed before the frame does, and the screen stays awake while they
 * hold it. The device key lives in memory and in sessionStorage, never in a cookie (plan 3.6).
 * A watch (decision SW3) starts by only drawing the agent at work: no tap or scroll goes up, a frame
 * keeps its own shape, and Take over is the one button. Once the server says the screen takes input
 * ("mode"), it is the hand-over's screen; back to watching when they hand it back. A watch's take
 * address (`/live/take/<token>`) asks to take over as soon as it is open.
 */
export const viewerScript = String.raw`(function () {
  "use strict";
  var W = window.__live || {};
  var $ = function (id) { return document.getElementById(id); };
  var path = location.pathname;
  var viewMatch = /^\/live\/v\/([0-9a-f-]{36})$/.exec(path);
  var tokenMatch = /^\/live\/(take\/)?([A-Za-z0-9_-]{43})$/.exec(path);
  var base = tokenMatch ? "/live/" + tokenMatch[2] : path;
  var wantTake = Boolean(tokenMatch && tokenMatch[1]);
  var watching = false;
  var mayTake = false;
  var hash = new URLSearchParams(location.hash.slice(1));
  var initData = hash.get("tgWebAppData") || "";
  var inTelegram = initData.length > 0;
  var id = viewMatch ? viewMatch[1] : null;
  var key = null;
  var ws = null;
  var ended = false;
  var retryMs = 1000;
  var retryTimer = null;
  var droppedAt = 0;
  var lastMessageAt = 0;
  var beats = false;
  var wakeLock = null;
  var viewport = { w: 0, h: 0, dpr: 1 };
  var focusState = null;
  var lastSignals = null;
  var countdown = null;
  var zoom = { s: 1, x: 0, y: 0 };
  var lastInputAt = 0;

  function post(type, data) {
    var body = JSON.stringify(data || {});
    try {
      if (window.TelegramWebviewProxy) { window.TelegramWebviewProxy.postEvent(type, body); return; }
      if (window.external && window.external.notify) { window.external.notify(JSON.stringify({ eventType: type, eventData: data || {} })); return; }
      if (window.parent !== window) window.parent.postMessage(JSON.stringify({ eventType: type, eventData: data || {} }), "*");
    } catch (e) { /* not in Telegram */ }
  }
  function onTelegram(type, data) {
    if (type === "main_button_pressed") { if (watching) take(); else handBack(); }
    if (type === "secondary_button_pressed") send({ t: "stop" });
    if (type === "theme_changed" && data && data.theme_params) theme(data.theme_params);
  }
  window.Telegram = window.Telegram || {};
  window.Telegram.WebView = { receiveEvent: onTelegram };
  window.addEventListener("message", function (event) {
    try { var m = JSON.parse(event.data); if (m && m.eventType) onTelegram(m.eventType, m.eventData); } catch (e) { /* not ours */ }
  });
  function theme(params) {
    var root = document.documentElement.style;
    Object.keys(params).forEach(function (name) {
      if (/^[a-z_]+$/.test(name) && /^#[0-9a-fA-F]{6}$/.test(params[name])) root.setProperty("--tg-theme-" + name.replace(/_/g, "-"), params[name]);
    });
  }
  if (inTelegram) {
    try { theme(JSON.parse(hash.get("tgWebAppThemeParams") || "{}")); } catch (e) { /* no theme */ }
    post("web_app_ready");
    post("web_app_expand");
    post("web_app_setup_swipe_behavior", { allow_vertical_swipe: false });
    post("web_app_setup_closing_behavior", { need_confirmation: true });
  }

  function say(text, ms) {
    var box = $("notice");
    box.textContent = text;
    box.hidden = false;
    clearTimeout(say.timer);
    say.timer = setTimeout(function () { box.hidden = true; }, ms || 3500);
  }
  function net(down) {
    var box = $("net");
    if (down) { box.textContent = W.reconnecting; box.hidden = false; } else { box.hidden = true; }
  }
  function awake(on) {
    try {
      if (on && !wakeLock && navigator.wakeLock && document.visibilityState === "visible") {
        navigator.wakeLock.request("screen").then(function (lock) { wakeLock = lock; lock.addEventListener("release", function () { wakeLock = null; }); }, function () { /* not allowed */ });
      } else if (!on && wakeLock) { wakeLock.release(); wakeLock = null; }
    } catch (e) { /* no wake lock here */ }
  }
  function showGate(message, relink) {
    $("gate").hidden = false;
    $("actions").hidden = true;
    $("openbtn").hidden = true;
    $("gatemsg").textContent = message;
    $("relinkbtn").hidden = !relink;
  }

  function open() {
    $("openbtn").disabled = true;
    fetch(base + "/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "omit",
      body: JSON.stringify(inTelegram ? { initData: initData } : {})
    }).then(function (r) { return r.json(); }).then(function (a) {
      if (!a || !a.id || !a.key) { showGate(a && a.moved ? W.otherDevice : W.gone, Boolean(a && a.relink)); return; }
      id = a.id; key = a.key;
      try { sessionStorage.setItem("live:" + id, key); } catch (e) { /* memory only */ }
      history.replaceState(null, "", "/live/v/" + id);
      start(a);
    }).catch(function () { showGate(W.gone, false); });
  }
  $("openbtn").addEventListener("click", open);
  $("relinkbtn").addEventListener("click", function () {
    $("relinkbtn").disabled = true;
    fetch(base + "/relink", { method: "POST", credentials: "omit" }).then(function () { $("gatemsg").textContent = W.ended; });
  });

  function start(info) {
    $("gate").hidden = true;
    $("actions").hidden = false;
    if (info && info.host) {
      $("host").textContent = info.host;
      $("sitelink").href = "https://" + info.host + "/";
    } else { $("sitelink").hidden = true; }
    $("keeprow").hidden = !(info && info.keep);
    mayTake = Boolean(info && info.take);
    setMode(info && info.watch ? "watch" : "hand");
    connect();
  }

  /** Watching only, or taking input: the buttons, the chip and Telegram's own buttons follow. */
  function setMode(next) {
    var was = watching;
    watching = next === "watch";
    $("done").hidden = watching; $("stop").hidden = watching; $("more").hidden = watching;
    $("takebtn").hidden = !(watching && mayTake);
    $("chip").textContent = watching ? W.watchChip : W.chip;
    $("ring").style.visibility = watching ? "hidden" : "visible";
    if (watching) { $("proxy").blur(); $("menu").hidden = true; }
    if (inTelegram) {
      if (watching) {
        post("web_app_setup_main_button", { is_visible: mayTake, is_active: mayTake, text: W.takeOver });
        post("web_app_setup_secondary_button", { is_visible: false });
      } else {
        post("web_app_setup_main_button", { is_visible: true, is_active: true, text: W.done });
        post("web_app_setup_secondary_button", { is_visible: true, is_active: true, text: W.stop, position: "left" });
      }
    }
    if (was && !watching) say(W.taken, 4000);
  }
  function take() {
    if (!watching) return;
    if (inTelegram) post("web_app_trigger_haptic_feedback", { type: "impact", impact_style: "medium" });
    send({ t: "take" });
  }
  $("takebtn").addEventListener("click", take);

  function size() {
    var stage = $("stage").getBoundingClientRect();
    viewport = { w: Math.round(stage.width), h: Math.round(stage.height), dpr: Math.min(window.devicePixelRatio || 1, 3) };
    var canvas = $("screen");
    canvas.width = Math.round(viewport.w * Math.min(viewport.dpr, 2));
    canvas.height = Math.round(viewport.h * Math.min(viewport.dpr, 2));
  }

  function send(message) {
    if (ws && ws.readyState === 1) { ws.send(JSON.stringify(message)); lastInputAt = performance.now(); }
  }

  /** Leaves a socket for good: whatever it says or does after this reaches nothing. */
  function leave(sock) {
    if (!sock) return;
    sock.onopen = null; sock.onmessage = null; sock.onclose = null; sock.onerror = null;
    try { sock.close(); } catch (e) { /* closed */ }
  }
  function connect() {
    if (ended) return;
    clearTimeout(retryTimer); retryTimer = null;
    leave(ws);
    size();
    var scheme = location.protocol === "https:" ? "wss://" : "ws://";
    var sock = new WebSocket(scheme + location.host + "/live/v/" + id + "/ws");
    ws = sock;
    sock.binaryType = "arraybuffer";
    sock.onopen = function () {
      if (sock !== ws) return;
      retryMs = 1000; droppedAt = 0; lastMessageAt = Date.now();
      sock.send(JSON.stringify({ t: "hello", key: key, w: viewport.w, h: viewport.h, dpr: viewport.dpr }));
      awake(true);
    };
    sock.onmessage = function (event) {
      if (sock !== ws) return;
      lastMessageAt = Date.now();
      net(false);
      if (typeof event.data !== "string") { draw(new Uint8Array(event.data)); return; }
      var m; try { m = JSON.parse(event.data); } catch (e) { return; }
      // The server's ping (KF6): answered at once, and never counted as their input.
      if (m.t === "ping") { try { sock.send('{"t":"pong"}'); } catch (e) { /* closed */ } return; }
      if (m.t === "focus") placeProxy(m.f);
      else if (m.t === "signals") signals(m);
      else if (m.t === "notice") { say(m.text); if (m.code === "file_wanted") $("filebtn").hidden = false; }
      else if (m.t === "time") { beats = true; ring(m.leftMs, m.totalMs); }
      else if (m.t === "extended") say(W.moreTime);
      else if (m.t === "mode") {
        setMode(m.mode);
        if (m.mode === "watch" && wantTake) { wantTake = false; mayTake = true; take(); }
      }
      else if (m.t === "ended") finish(m.how);
    };
    sock.onclose = function () {
      if (sock !== ws || ended) return;
      ws = null;
      dropped();
    };
  }
  function dropped() {
    if (ended) return;
    if (!droppedAt) droppedAt = Date.now();
    if (Date.now() - droppedAt > 90000) { showGate(W.gone, false); return; }
    net(true);
    clearTimeout(retryTimer);
    retryTimer = setTimeout(connect, retryMs);
    retryMs = Math.min(retryMs * 2, 8000);
  }
  /** Back now, not at the next retry: the phone is online again, shown again, or turned. */
  function reconnectNow() {
    if (ended || !id || !key || $("gate").hidden === false) return;
    if (ws && ws.readyState === 1 && Date.now() - lastMessageAt < 10000) return;
    retryMs = 1000;
    connect();
  }
  window.addEventListener("online", reconnectNow);
  window.addEventListener("offline", function () { if (!ended && id && key) net(true); });
  window.addEventListener("pageshow", function (e) { if (e.persisted) reconnectNow(); });
  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible") { awake(true); reconnectNow(); }
  });
  // A server that beats every 3 s and has said nothing for 10 is a dead connection.
  setInterval(function () {
    if (!ended && beats && ws && ws.readyState === 1 && Date.now() - lastMessageAt > 10000) {
      var gone = ws; ws = null; leave(gone); dropped();
    }
  }, 2000);
  var turnedAt = 0;
  function turned() {
    clearTimeout(turnedAt);
    turnedAt = setTimeout(function () {
      if (ended || !ws) return;
      var stage = $("stage").getBoundingClientRect();
      if (Math.abs(Math.round(stage.width) - viewport.w) > 40) { retryMs = 1000; connect(); }
    }, 400);
  }
  window.addEventListener("orientationchange", turned);
  if (window.screen && screen.orientation && screen.orientation.addEventListener) screen.orientation.addEventListener("change", turned);

  function finish(how) {
    ended = true;
    clearTimeout(retryTimer);
    leave(ws); ws = null;
    net(false);
    awake(false);
    try { sessionStorage.removeItem("live:" + id); } catch (e) { /* none */ }
    showGate(how === "other_device" ? W.otherDevice : how === "gone" ? W.gone : W.ended, false);
    if (inTelegram) { post("web_app_setup_main_button", { is_visible: false }); post("web_app_setup_secondary_button", { is_visible: false }); post("web_app_setup_closing_behavior", { need_confirmation: false }); }
  }

  var drawing = false, pending = null;
  function draw(bytes) {
    if (bytes.length < 9 || bytes[0] !== 1) return;
    var view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var seq = view.getUint32(1);
    pending = { seq: seq, jpeg: bytes.subarray(9) };
    if (drawing) return;
    paint();
  }
  function paint() {
    var next = pending; pending = null;
    if (!next) { drawing = false; return; }
    drawing = true;
    createImageBitmap(new Blob([next.jpeg], { type: "image/jpeg" })).then(function (bitmap) {
      var canvas = $("screen"); var context = canvas.getContext("2d");
      if (watching) {
        // The agent's own page keeps its own shape: fitted to the width, from the top.
        var fit = Math.min(canvas.width / bitmap.width, canvas.height / bitmap.height);
        context.fillStyle = "#fff";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(bitmap, 0, 0, Math.round(bitmap.width * fit), Math.round(bitmap.height * fit));
      } else {
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      }
      bitmap.close();
      var rtt = lastInputAt ? Math.min(60000, Math.round(performance.now() - lastInputAt)) : 0;
      send({ t: "ack", seq: next.seq, rtt: rtt });
      lastInputAt = 0;
      paint();
    }, function () { paint(); });
  }

  /** A point on the phone's screen, through any zoom, as a point on the page's own viewport. */
  function toPage(clientX, clientY) {
    var rect = $("screen").getBoundingClientRect();
    return { x: (clientX - rect.left) / rect.width * viewport.w, y: (clientY - rect.top) / rect.height * viewport.h };
  }
  function applyZoom() {
    $("screen").style.transform = "translate(" + zoom.x + "px," + zoom.y + "px) scale(" + zoom.s + ")";
  }

  var pointers = {}, pinch = null, downAt = null, lastTapAt = -1e9;
  var canvasEl = $("screen");
  canvasEl.addEventListener("pointerdown", function (e) {
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    var ids = Object.keys(pointers);
    if (ids.length === 2) {
      var a = pointers[ids[0]], b = pointers[ids[1]];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), s: zoom.s, x: zoom.x, y: zoom.y };
      downAt = null;
    } else { downAt = { x: e.clientX, y: e.clientY, t: performance.now() }; }
  });
  canvasEl.addEventListener("pointermove", function (e) {
    if (!pointers[e.pointerId]) return;
    var was = pointers[e.pointerId];
    pointers[e.pointerId] = { x: e.clientX, y: e.clientY };
    var ids = Object.keys(pointers);
    if (pinch && ids.length === 2) {
      var a = pointers[ids[0]], b = pointers[ids[1]];
      zoom.s = Math.max(1, Math.min(4, pinch.s * Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
      applyZoom();
    } else if (zoom.s > 1 && downAt && Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y) > 10) {
      zoom.x += e.clientX - was.x; zoom.y += e.clientY - was.y; applyZoom(); downAt.moved = true;
    } else if (downAt && Math.abs(e.clientY - downAt.y) > 12 && zoom.s === 1) {
      if (!watching) send({ t: "scroll", dy: Math.round(was.y - e.clientY) });
      downAt.moved = true;
    }
  });
  function lift(e) {
    delete pointers[e.pointerId];
    if (Object.keys(pointers).length < 2) pinch = null;
    if (!downAt || downAt.moved) { downAt = null; return; }
    var now = performance.now();
    if (now - lastTapAt < 300) {
      // Double tap: zoom in on the point for tiny tiles, or back out.
      if (zoom.s > 1) { zoom = { s: 1, x: 0, y: 0 }; } else { zoom = { s: 2.5, x: -e.clientX * 1.5, y: -(e.clientY - 44) * 1.5 }; }
      applyZoom(); lastTapAt = -1e9; downAt = null; return;
    }
    lastTapAt = now;
    // Watching only: a tap goes nowhere.
    if (watching) { downAt = null; return; }
    var p = toPage(e.clientX, e.clientY);
    if (p.x < 0 || p.y < 0 || p.x >= viewport.w || p.y >= viewport.h) { downAt = null; return; }
    // iOS opens a keyboard only inside the gesture: focus now, with no keyboard until a field says.
    var proxy = $("proxy");
    proxy.setAttribute("inputmode", "none");
    proxy.focus({ preventScroll: true });
    send({ t: "tap", x: Math.round(p.x), y: Math.round(p.y) });
    ripple(e.clientX, e.clientY);
    downAt = null;
  }
  /** Where the tap landed, at once, so it feels answered before the frame comes back. */
  function ripple(x, y) {
    var stage = $("stage").getBoundingClientRect();
    var dot = document.createElement("span");
    dot.className = "tapdot";
    dot.style.left = (x - stage.left) + "px";
    dot.style.top = (y - stage.top) + "px";
    $("stage").appendChild(dot);
    setTimeout(function () { dot.remove(); }, 450);
  }
  canvasEl.addEventListener("pointerup", lift);
  canvasEl.addEventListener("pointercancel", function (e) { delete pointers[e.pointerId]; pinch = null; downAt = null; });

  /** The proxy input takes the remote field's place and kind; nothing about its value goes up. */
  function placeProxy(state) {
    var proxy = $("proxy");
    focusState = state;
    if (!state || state.kind === "card") {
      proxy.blur(); proxy.value = ""; proxy.style.left = "-10px"; proxy.style.top = "-10px";
      return;
    }
    var kind = state.kind;
    proxy.type = kind === "password" ? "password" : kind === "email" ? "email" : kind === "tel" ? "tel" : "text";
    proxy.setAttribute("autocomplete", kind === "password" ? "off" : kind === "code" ? "one-time-code" : (state.autocomplete || "off"));
    proxy.setAttribute("inputmode", kind === "code" || kind === "number" ? "numeric" : kind === "email" ? "email" : kind === "tel" ? "tel" : (state.inputMode || "text"));
    if (state.enterKeyHint) proxy.setAttribute("enterkeyhint", state.enterKeyHint);
    var rect = $("screen").getBoundingClientRect();
    var sx = rect.width / viewport.w, sy = rect.height / viewport.h;
    var stage = $("stage").getBoundingClientRect();
    proxy.style.left = (rect.left - stage.left + state.rect.x * sx) + "px";
    proxy.style.top = (rect.top - stage.top + state.rect.y * sy) + "px";
    proxy.style.width = Math.max(1, state.rect.width * sx) + "px";
    proxy.style.height = Math.max(1, state.rect.height * sy) + "px";
    proxy.value = "";
    proxy.dataset.seq = String(state.seq);
    proxy.focus({ preventScroll: true });
    keepAboveKeyboard();
  }
  var proxyEl = $("proxy");
  proxyEl.addEventListener("beforeinput", function (e) {
    if (!focusState) { e.preventDefault(); return; }
    var type = e.inputType;
    if (type === "deleteContentBackward") { send({ t: "key", k: "Backspace" }); return; }
    if (type === "insertLineBreak" || type === "insertParagraph") { e.preventDefault(); send({ t: "key", k: "Enter" }); return; }
    var data = e.data || (e.dataTransfer && e.dataTransfer.getData("text/plain")) || "";
    if (data) for (var i = 0; i < data.length; i += 512) send({ t: "text", s: data.slice(i, i + 512) });
  });
  proxyEl.addEventListener("keydown", function (e) {
    if (e.key === "Tab") { e.preventDefault(); send({ t: "key", k: "Tab" }); }
  });
  proxyEl.addEventListener("blur", function () {
    if (focusState) send({ t: "blur", seq: focusState.seq });
  });

  function keepAboveKeyboard() {
    var vv = window.visualViewport;
    if (!vv || !focusState) return;
    var proxyRect = $("proxy").getBoundingClientRect();
    var visibleBottom = vv.offsetTop + vv.height - 8;
    var shift = proxyRect.bottom > visibleBottom ? visibleBottom - proxyRect.bottom : 0;
    $("stage").style.transform = shift ? "translateY(" + shift + "px)" : "";
  }
  if (window.visualViewport) window.visualViewport.addEventListener("resize", keepAboveKeyboard);

  function signals(s) {
    var was = lastSignals; lastSignals = s;
    var clear = !s.captcha && !s.code && !s.login;
    if (was && (was.captcha || was.code || was.login) && clear) {
      if (was.captcha && !was.login && !was.code) {
        // A check that cleared hands back on its own after 3 s, unless they tap to stay.
        var left = 3;
        say(W.through + " · " + left, 1200);
        countdown = setInterval(function () {
          left -= 1;
          if (left <= 0) { clearInterval(countdown); countdown = null; handBack(); return; }
          say(W.through + " · " + left, 1200);
        }, 1000);
      } else { say(W.through, 5000); }
    }
  }
  document.addEventListener("pointerdown", function () { if (countdown) { clearInterval(countdown); countdown = null; } }, true);

  function ring(leftMs, totalMs) {
    var part = totalMs > 0 ? Math.max(0, Math.min(1, leftMs / totalMs)) : 0;
    $("ringleft").style.strokeDashoffset = String(94.25 * (1 - part));
  }

  function handBack() {
    if (inTelegram) post("web_app_trigger_haptic_feedback", { type: "impact", impact_style: "medium" });
    send({ t: "save", keep: $("keep").checked });
    send({ t: "done" });
  }
  // The page asked for a file: their own picker, and the file up the socket in small parts (FN4).
  $("filebtn").addEventListener("click", function () { $("filepick").click(); });
  $("filepick").addEventListener("change", function () {
    var file = $("filepick").files && $("filepick").files[0];
    $("filepick").value = "";
    if (!file) return;
    $("filebtn").hidden = true;
    var reader = new FileReader();
    reader.onload = function () {
      var bytes = new Uint8Array(reader.result);
      var part = 36 * 1024;
      for (var at = 0; at < bytes.length; at += part) {
        var slice = bytes.subarray(at, Math.min(bytes.length, at + part));
        var binary = "";
        for (var i = 0; i < slice.length; i += 8192) binary += String.fromCharCode.apply(null, slice.subarray(i, i + 8192));
        send({ t: "file", name: file.name.slice(0, 200) || "file", type: (file.type || "").slice(0, 200), size: bytes.length, at: at, data: btoa(binary) });
      }
    };
    reader.readAsArrayBuffer(file);
  });
  $("done").addEventListener("click", handBack);
  $("stop").addEventListener("click", function () { send({ t: "stop" }); });
  $("more").addEventListener("click", function () { $("menu").hidden = !$("menu").hidden; });
  $("menu").addEventListener("click", function (e) {
    var act = e.target && e.target.getAttribute && e.target.getAttribute("data-act");
    if (act) { send({ t: act }); $("menu").hidden = true; }
  });

  if (id) {
    try { key = sessionStorage.getItem("live:" + id); } catch (e) { key = null; }
    if (key) { start(null); } else { showGate(W.gone, false); }
  } else if (tokenMatch && inTelegram) {
    open();
  }
})();`;
