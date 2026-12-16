/**
 * The Mini App's one page (wave 9, 9D; decision AP6). It reads nothing and spends nothing when it
 * loads, so a link preview or a HEAD can never use a link up. Its script then posts what Telegram
 * handed it (`initData`, kept in the page's memory and taken out of the address at once) or, with
 * none, the one-time link's token, and draws each screen from the JSON the agent's server answers,
 * through `textContent` alone: nothing anyone wrote ever becomes markup here. A page made for them is
 * drawn in a frame that runs no script. No third-party script: it speaks Telegram's own event bridge
 * (ready, expand, back button, theme, opening a link outside), and outside Telegram it is the same
 * page with its own back link. Mobile first, in Telegram's colours where it gives them. Opened as the
 * bot's Main Mini App from a connect page's button, with a code as its start parameter, it opens no
 * session: it posts the opening to `/app/finish-connect`, says done and closes, or, where that
 * finished nothing, sends them back to the page they came from, whose code still works sent in the
 * chat the link came to (decision SXSY4-3). It shows no code of its own.
 */
import { randomBytes } from "node:crypto";
import type { ControlPlane } from "@core/control-plane/types";
import { fillName } from "@core/turn/entry";

function escaped(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** The words the script draws with, from config, filled with the product's name. */
function wordsOf(plane: ControlPlane) {
  return {
    name: plane.product.name,
    app: plane.copy.app,
    providers: plane.copy.connect.providers,
  };
}

/** JSON inside a script element: nothing in it can close the element or open a comment. */
function inlineJson(value: ReturnType<typeof wordsOf>) {
  return JSON.stringify(value)
    .replaceAll("<", "\\u003c")
    .replaceAll(">", "\\u003e")
    .replaceAll("&", "\\u0026")
    .replaceAll(" ", "\\u2028")
    .replaceAll(" ", "\\u2029");
}

const appCss = `:root{--bg:#fbfaf7;--fg:#1d1c1a;--hint:#6f6b64;--link:#2a62b8;--btn:#1d1c1a;--btn-fg:#fbfaf7;--card:#ffffff;--line:#e7e3dc;--ok:#2d7a46;--warn:#a1461f}
@media (prefers-color-scheme:dark){:root{--bg:#121211;--fg:#f0efec;--hint:#a29e96;--link:#8db4f0;--btn:#f0efec;--btn-fg:#121211;--card:#1d1c1b;--line:#2e2c29;--ok:#7fc79a;--warn:#f0a07a}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.45 -apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:640px;margin:0 auto;padding:16px 16px 48px}h1{font-size:22px;line-height:1.25;margin:4px 0 6px}h2{font-size:17px;margin:0 0 6px}h3{font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:var(--hint);margin:22px 0 8px;font-weight:600}
p{margin:6px 0}.hint{color:var(--hint);font-size:14px}.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px;margin:10px 0}
.row{display:flex;width:100%;align-items:center;justify-content:space-between;gap:10px;text-align:left;background:var(--card);color:var(--fg);border:1px solid var(--line);border-radius:14px;padding:14px;margin:8px 0;font:inherit;cursor:pointer}
.row .sub{color:var(--hint);font-size:14px}.row .go{color:var(--hint)}
.btn{font:inherit;font-weight:600;padding:10px 16px;border-radius:999px;border:0;background:var(--btn);color:var(--btn-fg);margin:6px 8px 0 0;cursor:pointer;min-height:44px}
.btn.quiet{background:transparent;color:var(--link);border:1px solid var(--line)}.btn.danger{background:transparent;color:var(--warn);border:1px solid var(--warn)}.btn[disabled]{opacity:.5}
.chip{display:inline-block;font-size:12px;padding:2px 8px;border-radius:999px;border:1px solid var(--line);color:var(--hint);margin-left:6px;white-space:nowrap}
dl{margin:8px 0;display:grid;grid-template-columns:minmax(80px,30%) 1fr;gap:6px 10px}dt{color:var(--hint);font-size:14px}dd{margin:0;white-space:pre-wrap}
.pre{white-space:pre-wrap;font-size:14px}ul.plain{list-style:none;padding:0;margin:6px 0}ul.plain li{padding:6px 0;border-bottom:1px solid var(--line)}
.step{display:flex;gap:8px;align-items:baseline}.dot{width:10px;height:10px;border-radius:50%;flex:none;background:var(--line)}.dot.done{background:var(--ok)}.dot.failed,.dot.yours{background:var(--warn)}
input,textarea{width:100%;font:inherit;color:var(--fg);background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:10px;margin:4px 0 8px}textarea{min-height:84px;resize:vertical}label{display:block;font-size:13px;color:var(--hint);margin-top:8px}
iframe.page{width:100%;height:70vh;border:1px solid var(--line);border-radius:12px;background:#fff}
.note{padding:10px 12px;border-radius:10px;background:var(--card);border:1px solid var(--line);margin:10px 0}
#back{font:inherit;color:var(--link);background:none;border:0;padding:8px 0;cursor:pointer}[hidden]{display:none!important}a{color:var(--link)}`;

/**
 * Everything the page does, run once it has loaded. Every answer from the server is data: it goes
 * into the page as text, never as markup, and a made page is shown in a frame with no script.
 */
const appScript = String.raw`(function () {
  "use strict";
  var me = document.currentScript;
  var nonce = me && me.nonce ? me.nonce : "";
  var words = JSON.parse(document.getElementById("words").textContent || "{}");
  var body = document.body;
  var frame = body.getAttribute("data-frame") || "";
  var linkToken = body.getAttribute("data-link") || "";
  var hash = new URLSearchParams(location.hash.slice(1));
  var initData = hash.get("tgWebAppData") || "";
  var themeRaw = hash.get("tgWebAppThemeParams") || "";
  if (location.hash) history.replaceState(null, "", location.pathname);
  if (initData.length > 4096) initData = "";
  var main = document.getElementById("main");
  var backLink = document.getElementById("back");
  var session = "";
  var screens = [];
  var current = null;
  var flash = "";
  var handlers = {};
  var localViews = { errand: true, pageEdit: true };

  function post(type, data) {
    try {
      var payload = JSON.stringify(data || {});
      if (window.TelegramWebviewProxy) { window.TelegramWebviewProxy.postEvent(type, payload); return; }
      if (window.parent !== window && frame) window.parent.postMessage(JSON.stringify({ eventType: type, eventData: data || {} }), frame);
    } catch (e) { /* not in Telegram */ }
  }
  function receive(type, data) { var handle = handlers[type]; if (handle) handle(data); }
  window.Telegram = { WebView: { receiveEvent: receive } };
  window.TelegramGameProxy = { receiveEvent: receive };
  window.addEventListener("message", function (event) {
    if (!frame || event.origin !== frame) return;
    try { var message = JSON.parse(event.data); if (message && message.eventType) receive(message.eventType, message.eventData); } catch (e) { /* not ours */ }
  });
  handlers.back_button_pressed = function () { back(); };
  handlers.theme_changed = function (data) { if (data && data.theme_params) applyTheme(data.theme_params); };

  var colour = /^#[0-9a-fA-F]{6}$/;
  function applyTheme(params) {
    var map = { bg_color: "--bg", text_color: "--fg", hint_color: "--hint", link_color: "--link", button_color: "--btn", button_text_color: "--btn-fg", secondary_bg_color: "--card" };
    Object.keys(map).forEach(function (key) {
      if (params && typeof params[key] === "string" && colour.test(params[key])) document.documentElement.style.setProperty(map[key], params[key]);
    });
  }
  if (themeRaw) { try { applyTheme(JSON.parse(themeRaw)); } catch (e) { /* its own colours */ } }

  function fill(text, values) {
    return String(text || "").replace(/\{\{(\w+)\}\}/g, function (all, key) { return values && values[key] !== undefined ? String(values[key]) : all; });
  }
  function when(ms) {
    try { return new Date(ms).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" }); } catch (e) { return ""; }
  }
  function day(ms) {
    try { return new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }); } catch (e) { return ""; }
  }
  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }
  function button(label, cls, onClick) {
    var node = el("button", cls || "btn", label);
    node.type = "button";
    node.addEventListener("click", function () { onClick(node); });
    return node;
  }
  function note(text) { return el("p", "note", text); }
  function show(nodes) {
    main.textContent = "";
    if (flash) { main.appendChild(note(flash)); flash = ""; }
    nodes.forEach(function (node) { if (node) main.appendChild(node); });
    window.scrollTo(0, 0);
    var deep = screens.length > 0;
    backLink.hidden = !deep;
    post("web_app_setup_back_button", { is_visible: deep });
  }
  function openOutside(url) {
    if (!/^https:\/\//.test(url)) return;
    if (window.TelegramWebviewProxy || (window.parent !== window && frame)) { post("web_app_open_link", { url: url }); return; }
    window.open(url, "_blank", "noopener");
  }

  function gone(text) {
    session = "";
    screens = [];
    flash = "";
    show([note(text || fill(words.app.gone, words))]);
    post("web_app_setup_back_button", { is_visible: false });
  }
  function api(path, payload) {
    return fetch("/app/api/" + path, {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      headers: { "content-type": "application/json", "x-app-session": session },
      body: JSON.stringify(payload)
    }).then(function (answer) {
      if (answer.status === 401 || answer.status === 410) { gone(); throw new Error("gone"); }
      if (!answer.ok) throw new Error("failed");
      return answer.json();
    });
  }
  function failed(error) {
    if (error && error.message === "gone") return;
    show([note(words.app.failed), button(words.app.retry, "btn quiet", function () { load(current); })]);
  }

  function go(view, data) { if (current) screens.push(current); load({ view: view, data: data, local: localViews[view] === true }); }
  function back() { var previous = screens.pop(); if (previous) load(previous); }
  backLink.addEventListener("click", back);
  backLink.textContent = words.app.back;

  function load(screen) {
    current = screen;
    var draw = drawers[screen.view];
    if (!draw) return;
    if (screen.data && screen.local) { draw(screen.data); return; }
    main.textContent = "";
    main.appendChild(el("p", "hint", words.app.loading));
    api("read", { view: screen.view, item: screen.data && screen.data.id ? String(screen.data.id) : undefined })
      .then(function (data) { if (current === screen) draw(data); })
      .catch(failed);
  }
  function heading(view) { return el("h1", "", words.app.views[view]); }
  function empty(text) { return el("p", "hint", text || words.app.empty); }
  function after(view, result, okText) {
    flash = result && result.line ? result.line : (result && result.ok ? okText || words.app.done : words.app.failed);
    load({ view: view });
  }

  var drawers = {};

  drawers.home = function (data) {
    var nodes = [
      el("h1", "", data.who ? fill(words.app.hello, { who: data.who }) : words.app.helloNobody),
      el("p", "hint", fill(words.app.market, { market: data.market })),
      el("p", "hint", words.app.promise)
    ];
    data.views.forEach(function (view) {
      var count = data.counts ? data.counts[view] : undefined;
      var row = button("", "row", function () { go(view); });
      var text = el("span", "");
      text.appendChild(el("strong", "", words.app.views[view]));
      if (count !== undefined && count !== null && words.app.counts[view]) {
        text.appendChild(el("div", "sub", count === 0 ? words.app.counts.none : fill(words.app.counts[view], { count: count })));
      }
      row.appendChild(text);
      row.appendChild(el("span", "go", "›"));
      nodes.push(row);
    });
    show(nodes);
  };

  drawers.approvals = function (data) {
    var nodes = [heading("approvals")];
    if (!data.items.length) nodes.push(empty(words.app.approvalNone));
    data.items.forEach(function (item) {
      var card = el("div", "card");
      card.appendChild(el("h2", "pre", item.prompt));
      if (item.tool) card.appendChild(el("p", "hint", words.app.approvalTool + ": " + item.tool));
      if (item.terms.length) {
        var list = el("dl");
        item.terms.forEach(function (term) { list.appendChild(el("dt", "", term.label)); list.appendChild(el("dd", "", term.value)); });
        card.appendChild(list);
      }
      card.appendChild(el("p", "hint", fill(words.app.approvalAsked, { when: when(item.askedAt) }) + (item.endsAt ? " · " + fill(words.app.approvalEnds, { when: when(item.endsAt) }) : "")));
      var buttons = [];
      item.options.forEach(function (option, at) {
        buttons.push(button(option.label, at === 0 ? "btn" : "btn quiet", function () {
          buttons.forEach(function (one) { one.disabled = true; });
          api("do", { action: "answer", ref: item.ref, option: option.id, digest: item.digest }).then(function (result) {
            var said = { approved: words.app.approvalApproved, denied: words.app.approvalDenied, answered: words.app.done, changed: words.app.approvalChanged, closed: words.app.approvalClosed, refused: words.app.failed };
            after("approvals", { ok: true, line: said[result.outcome] || words.app.failed });
          }).catch(failed);
        }));
      });
      buttons.forEach(function (one) { card.appendChild(one); });
      nodes.push(card);
    });
    show(nodes);
  };

  function stateChip(state) { return el("span", "chip", words.app.states[state] || state); }
  drawers.board = function (data) {
    var nodes = [heading("board")];
    if (!data.items.length) nodes.push(empty(words.app.errandNone));
    data.items.forEach(function (item) {
      var row = button("", "row", function () { go("errand", item); });
      var text = el("span", "");
      var title = el("strong", "", "#" + item.handle + " " + item.label);
      text.appendChild(title);
      if (item.detail) text.appendChild(el("div", "sub", item.detail));
      row.appendChild(text);
      row.appendChild(stateChip(item.state));
      nodes.push(row);
    });
    show(nodes);
  };
  drawers.errand = function (item) {
    var nodes = [el("h1", "", "#" + item.handle + " " + item.label), stateChip(item.state)];
    if (item.detail) nodes.push(el("p", "", item.detail));
    if (item.lastValue) nodes.push(el("p", "hint", item.lastValue));
    if (item.nextAt) nodes.push(el("p", "hint", when(item.nextAt)));
    if (item.question) { nodes.push(el("h3", "", words.app.errandAsking)); nodes.push(el("p", "pre", item.question)); }
    if (item.steps.length) {
      nodes.push(el("h3", "", words.app.errandSteps));
      var steps = el("ul", "plain");
      item.steps.forEach(function (step) { var li = el("li", "", step.place + ". " + step.label); li.appendChild(stateChip(step.state)); steps.appendChild(li); });
      nodes.push(steps);
    }
    if (item.picks.length) {
      nodes.push(el("h3", "", words.app.errandPicks));
      item.picks.forEach(function (pick) {
        nodes.push(button(pick.title + " · " + pick.site + (pick.price ? " · " + pick.price : ""), "row", function () { openOutside(pick.link); }));
      });
    }
    var labels = { pause: words.app.errandPause, resume: words.app.errandResume, cancel: words.app.errandCancel, keep_going: words.app.errandKeepGoing };
    item.actions.forEach(function (action) {
      nodes.push(button(labels[action], action === "cancel" ? "btn danger" : "btn quiet", function (pressed) {
        if (action === "cancel" && !window.confirm(fill(words.app.errandStopAsk, { what: "#" + item.handle + " " + item.label }))) return;
        pressed.disabled = true;
        api("do", { action: "errand", id: item.id, errand: action }).then(function (result) {
          screens.pop();
          after("board", result);
        }).catch(failed);
      }));
    });
    show(nodes);
  };

  drawers.live = function (data) {
    var nodes = [heading("live")];
    if (!data.on) nodes.push(empty(words.app.liveOff));
    else if (!data.items.length) nodes.push(empty(words.app.liveNone));
    data.items.forEach(function (item) {
      var card = el("div", "card");
      card.appendChild(el("h2", "", item.label));
      if (item.site) card.appendChild(el("p", "hint", item.site));
      var watch = function (url) { location.href = url + (initData ? "#tgWebAppData=" + encodeURIComponent(initData) : ""); };
      card.appendChild(button(words.app.watch, "btn", function () { watch(item.watchUrl); }));
      if (item.takeUrl) card.appendChild(button(words.app.takeOver, "btn quiet", function () { watch(item.takeUrl); }));
      nodes.push(card);
    });
    show(nodes);
  };

  drawers.pages = function (data) {
    var nodes = [heading("pages")];
    if (!data.items.length) nodes.push(empty(words.app.pageNone));
    data.items.forEach(function (item) {
      var row = button("", "row", function () { go("page", { id: item.id }); });
      var text = el("span", "");
      text.appendChild(el("strong", "", item.title));
      text.appendChild(el("div", "sub", day(item.createdAt) + " · " + fill(words.app.pageEnds, { when: day(item.expiresAt) })));
      row.appendChild(text);
      if (item.shared) row.appendChild(el("span", "chip", words.app.pageShared));
      nodes.push(row);
    });
    show(nodes);
  };
  function framed(html) {
    var page = el("iframe", "page");
    page.setAttribute("sandbox", "allow-popups allow-popups-to-escape-sandbox");
    page.setAttribute("referrerpolicy", "no-referrer");
    page.setAttribute("title", "page");
    page.srcdoc = html.replace(/<style>/g, "<style nonce=\"" + nonce + "\">");
    return page;
  }
  drawers.page = function (data) {
    var nodes = [el("h1", "", data.title), framed(data.html)];
    if (data.fields.length) nodes.push(button(words.app.pageEdit, "btn quiet", function () { go("pageEdit", data); }));
    else nodes.push(el("p", "hint", words.app.pageCantEdit));
    show(nodes);
  };
  drawers.pageEdit = function (data, done) {
    var nodes = [el("h1", "", data.title)];
    if (done) nodes.push(done);
    var inputs = [];
    data.fields.forEach(function (field) {
      nodes.push(el("label", "", words.app.pageFields[field.kind] || field.kind));
      var input = el(field.multiline ? "textarea" : "input");
      input.value = field.value;
      inputs.push({ field: field, input: input });
      nodes.push(input);
    });
    nodes.push(button(words.app.pageSave, "btn", function (pressed) {
      var edits = inputs.filter(function (pair) { return pair.input.value !== pair.field.value; }).map(function (pair) { return { path: pair.field.path, value: pair.input.value }; });
      pressed.disabled = true;
      api("do", { action: "page", id: data.id, version: data.version, edits: edits }).then(function (result) {
        if (!result.ok) { drawers.pageEdit(data, note(result.reason === "busy" ? words.app.busy : words.app.failed)); return; }
        api("read", { view: "page", item: data.id }).then(function (fresh) {
          var saved = el("div", "note");
          saved.appendChild(el("span", "", words.app.pageSaved + " "));
          if (result.before.length) saved.appendChild(button(words.app.pageUndo, "btn quiet", function () {
            api("do", { action: "page", id: fresh.id, version: fresh.version, edits: result.before }).then(function () {
              api("read", { view: "page", item: fresh.id }).then(function (back) { drawers.pageEdit(back, note(words.app.pageUndone)); });
            }).catch(failed);
          }));
          current = { view: "pageEdit", data: fresh, local: true };
          drawers.pageEdit(fresh, saved);
        }).catch(failed);
      }).catch(failed);
    }));
    show(nodes);
  };

  drawers.memory = function (data) {
    var nodes = [heading("memory")];
    if (!data.items.length) nodes.push(empty(words.app.memoryNone));
    data.items.forEach(function (item) {
      var card = el("div", "card");
      card.appendChild(el("p", "hint", (words.app.memoryKinds[item.kind] || "") + (item.until ? " · " + fill(words.app.memoryUntil, { when: item.until }) : "")));
      var text = el("textarea");
      text.value = item.text;
      card.appendChild(text);
      var send = function (intent, pressed) {
        pressed.disabled = true;
        api("do", { action: "memory", intent: intent, document: item.document, index: item.index, text: intent === "save" ? text.value : undefined }).then(function (result) {
          var said = { saved: words.app.memorySaved, deleted: words.app.memoryForgotten, health: words.app.memoryHealth, busy: words.app.busy, unchanged: words.app.done };
          after("memory", { ok: true, line: said[result.done] || words.app.failed });
        }).catch(failed);
      };
      card.appendChild(button(words.app.memorySave, "btn", function (pressed) { send("save", pressed); }));
      card.appendChild(button(words.app.memoryDelete, "btn danger", function (pressed) { if (window.confirm(words.app.memoryDeleteAsk)) send("delete", pressed); }));
      nodes.push(card);
    });
    show(nodes);
  };

  drawers.connect = function (data) {
    var nodes = [heading("connect"), el("h3", "", words.app.connectors)];
    data.connectors.forEach(function (card) {
      var box = el("div", "card");
      var title = el("h2", "", card.name);
      title.appendChild(el("span", "chip", words.app.statusLines[card.status]));
      box.appendChild(title);
      if (card.byKey) box.appendChild(el("p", "hint", words.app.statusLines.key));
      var doing = function (action, pressed, account) {
        pressed.disabled = true;
        api("do", { action: action, provider: card.provider, account: account || undefined }).then(function (result) {
          if (action === "connect") {
            if (result.ok && result.url) { openOutside(result.url); after("connect", { ok: true, line: fill(words.app.connectOpened, { provider: card.name }) }); return; }
            after("connect", { ok: false, line: result.reason === "no_address" ? words.app.connectNoAddress : words.app.failed });
            return;
          }
          after("connect", result);
        }).catch(failed);
      };
      card.accounts.forEach(function (account) {
        var row = el("div", "card");
        var named = el("p", "");
        named.appendChild(el("strong", "", account.account));
        if (account.status !== "active") named.appendChild(el("span", "chip", words.app.statusLines.lapsed));
        row.appendChild(named);
        row.appendChild(el("p", "", fill(words.app.abilitiesLine, { what: account.allows })));
        row.appendChild(el("p", "hint", fill(words.app.lastUsed, { when: day(account.since) }) + (account.organization ? " · " + account.organization : "")));
        if (card.linkable) row.appendChild(button(words.app.reconnect, "btn quiet", function (b) { doing("connect", b, account.account); }));
        row.appendChild(button(words.app.disconnect, "btn danger", function (b) { if (window.confirm(fill(words.app.disconnectAsk, { provider: card.name + " (" + account.account + ")" }))) doing("disconnect", b, account.account); }));
        box.appendChild(row);
      });
      // Reconnect and Add account stand on the same proof as the web's (fix stage two): the gate's
      // word here and the address the link opens on. Without it, the card says which is missing.
      if (card.accounts.length > 0 && !card.linkable) box.appendChild(el("p", "hint", card.connectable ? words.app.connectNoAddress : words.app.statusLines.notHere));
      if (card.status !== "notHere") box.appendChild(el("p", "hint", words.app.dataLine));
      if (card.weekly) box.appendChild(el("p", "hint", words.app.weeklyLine));
      if (card.status === "none") box.appendChild(button(words.app.connect, "btn", function (b) { doing("connect", b); }));
      if (card.linkable && (card.status === "connected" || card.status === "lapsed")) {
        var name = el("input");
        name.setAttribute("placeholder", words.app.addAccountName);
        name.setAttribute("autocomplete", "off");
        name.hidden = true;
        box.appendChild(name);
        box.appendChild(button(words.app.addAccount, "btn quiet", function (b) {
          if (name.hidden) { name.hidden = false; name.focus(); return; }
          var wanted = name.value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24);
          if (!wanted) { name.focus(); return; }
          doing("connect", b, wanted);
        }));
      }
      if (card.status === "connected") box.appendChild(button(words.app.deleteImported, "btn quiet", function (b) { if (window.confirm(fill(words.app.deleteImportedAsk, { provider: card.name }))) doing("imported", b); }));
      nodes.push(box);
    });
    nodes.push(el("h3", "", words.app.channels));
    var states = { here: words.app.channelHere, linked: words.app.channelLinked, off: words.app.channelOff, open: words.app.channelOpen };
    data.channels.forEach(function (line) {
      var row = el("div", "card");
      row.appendChild(el("strong", "", line.name));
      row.appendChild(el("span", "chip", states[line.state]));
      nodes.push(row);
    });
    if (data.mail) {
      var mail = el("div", "card");
      mail.appendChild(el("p", "hint", words.app.agentAddress));
      mail.appendChild(el("p", "", data.mail.address));
      mail.appendChild(button(words.app.copy, "btn quiet", function (pressed) {
        try { navigator.clipboard.writeText(data.mail.address).then(function () { pressed.textContent = words.app.copied; }); } catch (e) { /* select it by hand */ }
      }));
      if (data.mail.senders.length) mail.appendChild(el("p", "hint", fill(words.app.senders, { list: data.mail.senders.join(", ") })));
      nodes.push(mail);
    }
    nodes.push(el("h3", "", words.app.invites));
    if (!data.invites) nodes.push(empty(words.app.invitesNone));
    else {
      nodes.push(el("p", "", fill(words.app.invitesLeft, { left: data.invites.left, each: data.invites.each })));
      var list = el("ul", "plain");
      data.invites.items.forEach(function (invite) { var li = el("li", "", day(invite.issuedAt)); li.appendChild(el("span", "chip", words.app.inviteStates[invite.state])); list.appendChild(li); });
      nodes.push(list);
      nodes.push(el("p", "hint", words.app.invitesHow));
    }
    show(nodes);
  };

  drawers.privacy = function (data) {
    var nodes = [heading("privacy"), el("h3", "", words.app.promisesHeading)];
    var promises = el("ul", "plain");
    data.promises.forEach(function (line) { promises.appendChild(el("li", "", line)); });
    nodes.push(promises);
    nodes.push(el("h3", "", words.app.heldHeading));
    nodes.push(el("p", "pre", data.held));
    nodes.push(button(words.app.exportButton, "btn quiet", function (pressed) {
      pressed.disabled = true;
      api("do", { action: "export" }).then(function (result) { after("privacy", result, words.app.exportSent); }).catch(failed);
    }));
    if (data.deletions.length) {
      nodes.push(el("h3", "", words.app.deletions));
      data.deletions.forEach(function (deletion) {
        var card = el("div", "card");
        var name = (words.providers[deletion.provider] || deletion.provider) + (deletion.account ? " (" + deletion.account + ")" : "");
        card.appendChild(el("h2", "", name + " · " + (deletion.scope === "disconnect" ? words.app.disconnect : words.app.deleteImported)));
        deletion.steps.forEach(function (step) {
          var line = el("div", "step");
          line.appendChild(el("span", "dot " + step.state));
          var text = fill(words.app.steps[step.step] || step.step, { provider: name, when: step.at ? day(step.at) : "" });
          line.appendChild(el("span", "", text + (step.at && step.step !== "backups" ? " · " + when(step.at) : "")));
          card.appendChild(line);
        });
        nodes.push(card);
      });
    }
    // Keeping less (F41): the door's own asks, each told in their chat in its fixed words.
    nodes.push(el("h3", "", words.app.keepLessHeading));
    var keeping = el("div", "card");
    var keepLess = function (kind) {
      return function (pressed) {
        pressed.disabled = true;
        api("do", { action: "keepLess", kind: kind }).then(function (result) { after("privacy", result, words.app.keepLessDone); }).catch(failed);
      };
    };
    var voice = data.keeping && data.keeping.voice === "drop";
    keeping.appendChild(el("p", "", voice ? words.app.voiceDroppedNow : words.app.voiceKeptNow));
    keeping.appendChild(button(voice ? words.app.voiceKeep : words.app.voiceDrop, "btn quiet", keepLess(voice ? "voice_keep" : "voice_drop")));
    keeping.appendChild(button(words.app.voiceDelete, "btn quiet", keepLess("voice_delete")));
    var incognito = data.keeping && data.keeping.incognito;
    if (incognito) keeping.appendChild(el("p", "", words.app.incognitoOnNow));
    keeping.appendChild(button(incognito ? words.app.incognitoEnd : words.app.incognitoStart, "btn quiet", keepLess(incognito ? "incognito_off" : "incognito_on")));
    nodes.push(keeping);
    nodes.push(el("h3", "", words.app.deleteAll));
    var typed = el("input");
    typed.setAttribute("autocomplete", "off");
    typed.hidden = true;
    var ask = el("p", "hint", words.app.deleteAllAsk);
    ask.hidden = true;
    var start = button(words.app.deleteAll, "btn danger", function (pressed) {
      if (typed.hidden) { typed.hidden = false; ask.hidden = false; typed.focus(); return; }
      pressed.disabled = true;
      api("do", { action: "deleteEverything", typed: typed.value }).then(function (result) {
        if (result.ok) { gone(words.app.deleteAllStarted); return; }
        pressed.disabled = false;
        ask.textContent = words.app.deleteAllWrongWord;
      }).catch(failed);
    });
    nodes.push(ask, typed, start);
    show(nodes);
  };

  drawers.activity = function (data) {
    var nodes = [heading("activity")];
    if (!data.items.length) nodes.push(empty(words.app.activityNone));
    var list = el("ul", "plain");
    data.items.forEach(function (item) {
      var li = el("li", "", item.line);
      li.appendChild(el("div", "hint", when(item.at) + (item.approval ? " · " + (words.app.approvalAnswers[item.approval] || "") : "")));
      list.appendChild(li);
    });
    nodes.push(list);
    show(nodes);
  };

  drawers.help = function (data) {
    var nodes = [heading("help"), el("p", "hint", data.line)];
    data.groups.forEach(function (group) {
      var card = el("div", "card");
      card.appendChild(el("h2", "", group.heading));
      card.appendChild(el("p", "hint", group.line));
      var list = el("ul", "plain");
      group.items.forEach(function (item) { list.appendChild(el("li", "", item)); });
      card.appendChild(list);
      nodes.push(card);
    });
    show(nodes);
  };

  function opened(opening) {
    var parts = String(opening || "").split("_");
    var view = parts[0];
    screens = [];
    current = null;
    if (view && drawers[view] && view !== "home" && view !== "errand" && view !== "pageEdit") {
      current = { view: "home" };
      if (view === "pages" && parts[1]) { go("pages"); go("page", { id: parts[1] }); }
      else go(view);
      return;
    }
    load({ view: "home" });
  }

  function waitForCode(answer) {
    show([
      el("h1", "", words.app.codeHeading),
      el("p", "", fill(words.app.codeBody, { code: answer.code, minutes: answer.minutes, name: words.name })),
      el("p", "hint", words.app.codeWarning)
    ]);
    var tries = 0;
    var timer = setInterval(function () {
      tries += 1;
      if (tries > 300) { clearInterval(timer); gone(); return; }
      fetch("/app/session/check", { method: "POST", credentials: "omit", cache: "no-store", headers: { "content-type": "application/json", "x-app-session": session }, body: "{}" })
        .then(function (reply) { return reply.json().then(function (data) { return { status: reply.status, data: data }; }); })
        .then(function (reply) {
          if (reply.status === 200 && reply.data.ok === true) { clearInterval(timer); opened(reply.data.opening); }
          else if (reply.status !== 202) { clearInterval(timer); gone(); }
        })
        .catch(function () { /* the next try */ });
    }, 2000);
  }

  // Opened from a connect page's button with its code: Telegram's signed opening goes to the server,
  // which finishes the connection in their chat. Where that fails, the page they came from still
  // has the code and its warning, so none is shown here.
  function finishConnect() {
    var failed = function (ended) { show([note(fill(ended ? words.app.finishEnded : words.app.finishFailed, words))]); };
    show([el("p", "hint", words.app.finishing)]);
    fetch("/app/finish-connect", {
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ initData: initData })
    }).then(function (reply) { return reply.json(); }).then(function (answer) {
      if (answer && answer.ok === true) {
        show([note(fill(words.app.finished, words))]);
        setTimeout(function () { post("web_app_close"); }, 1500);
        return;
      }
      failed(Boolean(answer) && (answer.code === "ended" || answer.code === "wrong_code"));
    }).catch(function () { failed(false); });
  }

  post("web_app_ready");
  post("web_app_expand");
  var startParam = "";
  try { startParam = new URLSearchParams(initData).get("start_param") || ""; } catch (e) { startParam = ""; }
  if (initData && /^LINK-\d{6}$/.test(startParam)) { finishConnect(); return; }
  if (!initData && !linkToken) { show([note(fill(words.app.outside, words))]); return; }
  show([el("p", "hint", words.app.opening)]);
  fetch("/app/session", {
    method: "POST",
    credentials: "omit",
    cache: "no-store",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ initData: initData || undefined, link: linkToken || undefined })
  }).then(function (reply) { return reply.json(); }).then(function (answer) {
    if (answer.ok === true) { session = answer.token; opened(answer.opening); return; }
    if (answer.ok === "code") { session = answer.token; waitForCode(answer); return; }
    show([note(fill(answer.code === "spent" ? words.app.gone : words.app.refused, words))]);
  }).catch(function () { show([note(fill(words.app.refused, words))]); });
})();`;

/**
 * The page, with a fresh nonce for its one style and one script. `link` is a one-time link's token
 * when it opened from one, and only a token of the right form ever reaches the page.
 */
export function appPage(input: {
  readonly plane: ControlPlane;
  readonly link: string | undefined;
  readonly frames: readonly string[];
  readonly frame: string | undefined;
}) {
  const nonce = randomBytes(16).toString("base64");
  const { plane } = input;
  const title = fillName(plane, "{{name}}");
  const linkAttribute =
    input.link === undefined ? "" : ` data-link="${escaped(input.link)}"`;
  const frameAttribute =
    input.frame === undefined ? "" : ` data-frame="${escaped(input.frame)}"`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="robots" content="noindex"><meta name="referrer" content="no-referrer"><meta name="color-scheme" content="light dark"><title>${escaped(title)}</title><style nonce="${nonce}">${appCss}</style></head><body${linkAttribute}${frameAttribute}><main><button id="back" type="button" hidden></button><div id="main"></div></main><script id="words" type="application/json" nonce="${nonce}">${inlineJson(wordsOf(plane))}</script><script nonce="${nonce}">${appScript}</script></body></html>`;
  const policy = [
    "default-src 'none'",
    `script-src 'nonce-${nonce}'`,
    `style-src 'nonce-${nonce}'`,
    "img-src 'self' data:",
    "connect-src 'self'",
    "frame-src 'self'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${input.frames.length > 0 ? input.frames.join(" ") : "'none'"}`,
  ].join("; ");
  return { html, policy };
}
