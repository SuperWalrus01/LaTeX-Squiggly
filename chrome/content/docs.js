// Google Docs mode: on by default, and switched off in the settings.
//
// What this script reads, keeps, sends and types:
//
// - It runs only on docs.google.com, and only follows keys in a document's
//   hidden input frame while Google Docs mode is on and the extension is not
//   paused.
// - It keeps the last 64 characters typed, in memory, and forgets them after
//   4 seconds without a key, and on every click, arrow key and shortcut.
//   While the list of suggestions is open they last until the caret moves.
//   Nothing typed is ever stored.
// - Its messages stay inside the extension: "docs-forget", which carries
//   nothing, and "docs-notice", the text of a notice to show in the top frame.
//   Nothing goes over the network.
// - It types into Docs by sending the page Backspace and character key
//   events, and only to replace a command the user has just finished with a
//   space, or picked from the list. See typeIntoDocs, at the end.
// - It reads where Docs' caret is, to draw the list of suggestions beside it.
//
// Everywhere else the extension reads the text in front of the caret and only
// replaces it when it is exactly what was typed. Google Docs gives nothing to
// read: it draws the document itself and takes typing through a hidden frame,
// which it reads and empties. So in Docs this works the way the desktop apps
// do. It keeps its own record of the keys pressed, deletes the command with
// Backspace and types the result, trusting the record. Every rule below exists
// to keep that record honest, because a wrong record deletes the wrong text.
//
// Two parts, one per frame:
//
// - In Docs' top frame it only watches for clicks, which move the caret
//   somewhere the record knows nothing about, and passes them on.
// - In the hidden input frame it follows the keys and does the typing.
//
// content.js stays out of every frame inside Docs; see its HIDDEN_INPUT_HOSTS.
//
// The browser test runs it against a stand-in built the way Docs works, which
// proves this side. Docs' side can only be tested by hand, signed in: see
// "Google Docs" in chrome/README.md, and re-run that test after any change here.

(() => {
  const { engine, settings, keyboard, completion, list } = globalThis.LaTeXSquiggly;
  const { trimmed, MODIFIERS, isShortcut, framedHosts, tell } = keyboard;

  const DOCS_HOSTS = ["docs.google.com"];

  // A command with no key pressed for this long is forgotten: the caret may
  // have moved in a way this frame never saw. The desktop apps use the same.
  const LIFETIME_MS = 4000;

  // More deletes than any real command needs means the record is wrong.
  const MAXIMUM_DELETES = 40;

  if (settings.matchingSite(framedHosts(), DOCS_HOSTS) === null) return;

  let config = null;
  const load = () => settings.load().then((loaded) => { config = loaded; });
  load();
  chrome.storage.onChanged.addListener((_, area) => { if (area === "sync") load(); });

  const switchedOn = () =>
    config !== null && config.enabled && config.googleDocs
    && settings.matchingSite(framedHosts(), config.excludedSites) === null;

  // MARK: The top frame

  if (window === window.top) {
    // Clicks land here, on the drawn document, not in the input frame. The
    // background worker passes this on to every frame in the tab.
    addEventListener("mousedown", (event) => {
      // A click on the list picks a row, and leaves the caret alone.
      if (!switchedOn() || list.contains(event.target)) return;
      tell({ type: "docs-forget" });
    }, true);
    return;
  }

  // MARK: The input frame

  // Documents only. Sheets and Slides take input differently and are untested.
  let path = "";
  try { path = window.top.location.pathname; } catch { /* not same-origin: not Docs' own frame */ }
  if (!path.startsWith("/document/")) return;

  let buffer = "";
  let lastKey = 0;
  let typing = false;

  // The open list, as in content.js, and the caret's box when it was drawn.
  let open = null;
  let dismissed = false;
  let drawnAt = null;

  const forget = () => {
    buffer = "";
    refreshList();
  };

  chrome.runtime.onMessage.addListener((message) => {
    if (message?.type === "docs-forget") forget();
  });

  // The top frame shows the notice; nothing in this frame is visible.
  function notify(title, message) {
    tell({ type: "docs-notice", title, message });
  }

  // Only real keys are followed. The keys this script sends are not trusted,
  // which is also how it avoids reading its own typing.
  addEventListener("keydown", (event) => {
    if (!event.isTrusted || typing || !switchedOn()) return;
    if (MODIFIERS.has(event.key)) return;

    const now = Date.now();
    // Reading the list takes time, so while it is open the record also holds
    // for as long as Docs' caret has not moved.
    if (now - lastKey > LIFETIME_MS && !(open && caretIsWhereItWas())) forget();
    lastKey = now;

    if (open && listKey(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }

    if (event.key === " ") {
      terminate(event);
      return;
    }
    // With Option, Backspace deletes a word, which the record cannot follow.
    if (event.key === "Backspace" && !isShortcut(event) && !event.altKey) {
      buffer = engine.characters(buffer).slice(0, -1).join("");
      dismissed = false;
      refreshList();
      return;
    }

    // One character typed, including one typed with AltGr or Option: keep it.
    // Anything else, from arrows and Enter to shortcuts and dead keys, moves
    // the caret or builds a character in ways the record cannot follow.
    if (!isShortcut(event) && !event.isComposing && [...event.key].length === 1) {
      buffer = trimmed(buffer + event.key);
      refreshList();
      return;
    }
    forget();
  }, true);

  addEventListener("compositionstart", forget, true);
  // Leaving the document, for another tab or one of Docs' own boxes.
  addEventListener("blur", (event) => { if (event.target === window) forget(); });

  // MARK: Suggestions

  // This frame is hidden, so the list is drawn in the top one, by the copy of
  // list.js already there: both frames are Docs' own, and the extension's
  // scripts can reach each other between them. Null if Docs ever changes that,
  // in which case there is no list and converting works as before.
  function topList() {
    try { return window.top.LaTeXSquiggly?.list ?? null; } catch { return null; }
  }

  const visible = (box) => box.height > 4 && box.height < 300 && box.bottom > 0 && box.top < window.top.innerHeight
    && box.right > 0 && box.left < window.top.innerWidth;

  // Docs draws its caret as an element in the top frame, and one for every
  // collaborator, which carries their name.
  function caretBox() {
    const carets = [...window.top.document.querySelectorAll(".kix-cursor-caret")].filter((caret) =>
      !caret.closest(".kix-cursor")?.querySelector(".kix-cursor-name")?.textContent.trim());
    return carets.map((caret) => caret.getBoundingClientRect()).find(visible) ?? null;
  }

  function caretIsWhereItWas() {
    const now = caretBox();
    return now !== null && drawnAt !== null
      && Math.abs(now.left - drawnAt.left) < 1 && Math.abs(now.top - drawnAt.top) < 1;
  }

  function closeList() {
    open = null;
    topList()?.hide();
  }

  function refreshList() {
    const typed = config?.suggestions && switchedOn() ? completion.partialCommand(buffer) : null;
    if (typed === null) dismissed = false;
    // Without the characters Docs mode cannot type; see terminate.
    const items = typed === null || dismissed ? []
      : completion.items(typed, 8).filter((item) => typeable(item.insert)).slice(0, 5);
    if (items.length === 0) {
      if (open) closeList();
      return;
    }
    open = { typed, items, index: 0, moved: false };
    // Docs moves its caret a moment after the key.
    setTimeout(drawList, 40);
  }

  function drawList() {
    const list = topList();
    if (!open || !list) return;
    drawnAt = caretBox();
    list.picked = (row) => {
      if (!open || !switchedOn()) return;
      open.index = row;
      accept("");
    };
    // With no caret to be found, the foot of the window, where it covers
    // little of the page.
    const { innerWidth, innerHeight } = window.top;
    list.show(open.items, open.index, drawnAt
      ?? { left: innerWidth / 2 - 115, top: innerHeight - 24, bottom: innerHeight - 24 });
  }

  try {
    window.top.addEventListener("scroll", () => { if (open) drawList(); }, true);
  } catch { /* the list then stays where it was drawn */ }

  function listKey(event) {
    if (event.isComposing || isShortcut(event) || event.altKey) return false;
    switch (completion.decide(open, event)) {
      case "moved": drawList(); return true;
      case "hide": dismissed = true; closeList(); return true;
      case "insert": return accept("");
      case "insert-space": return accept(" ");
      default: return false;
    }
  }

  function accept(terminator) {
    const { typed, items, index } = open;
    const item = items[index];
    const change = completion.replacement(item, typed, buffer, terminator);
    const deletes = engine.characterCount(change.source);
    if (deletes > MAXIMUM_DELETES || !typeable(change.insert)) return false;
    const before = engine.characters(buffer).slice(0, -deletes).join("");
    typing = true;
    try {
      typeIntoDocs(deletes, change.insert);
    } finally {
      typing = false;
    }
    // A space ends the command. Anything else may be the middle of a longer
    // one, such as \frac{, so the record goes on.
    buffer = terminator && !item.structure ? "" : trimmed(before + change.insert);
    lastKey = Date.now();
    refreshList();
    if (change.notice) notify("Converted with an approximation", change.notice);
    return true;
  }

  const typeable = (text) => [...text].every((c) => c.codePointAt(0) <= 0xFFFF);

  function terminate(event) {
    const outcome = engine.outcome(buffer, " ");
    if (outcome.kind === "none") {
      buffer = trimmed(buffer + " ");
      refreshList();
      return;
    }
    forget();
    if (outcome.kind === "refuse") {
      notify("Left as typed", `${outcome.source}: ${outcome.reason}`);
      return;
    }

    // Characters outside the Basic Multilingual Plane, such as 𝔼, are two
    // UTF-16 units, and how Docs takes those from a key event is unknown.
    // Leaving the command as typed is the safe answer until it is known.
    if (outcome.deleteCount > MAXIMUM_DELETES || !typeable(outcome.insert)) {
      notify("Left as typed", "Google Docs mode cannot type this one yet.");
      return;
    }

    // The space is swallowed and typed back as part of the replacement, as
    // everywhere else. Cancelling keydown also cancels the keypress Docs would
    // have turned into a space.
    event.preventDefault();
    event.stopImmediatePropagation();
    typing = true;
    try {
      typeIntoDocs(outcome.deleteCount, outcome.insert);
    } finally {
      typing = false;
    }
    if (outcome.notice) notify("Converted with an approximation", outcome.notice);
  }

  // Backspace as keydown and keyup, and each character as keypress, which is
  // how Docs reads keys: by keyCode and charCode, not key. Checked by hand in
  // Docs; see chrome/README.md.
  function typeIntoDocs(deletes, text) {
    const target = document.activeElement ?? document.body;
    const send = (type, init) =>
      target.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }));

    for (let i = 0; i < deletes; i++) {
      const backspace = { key: "Backspace", code: "Backspace", keyCode: 8, which: 8 };
      send("keydown", backspace);
      send("keyup", backspace);
    }
    for (const character of text) {
      const code = character.charCodeAt(0);
      send("keypress", { key: character, charCode: code, keyCode: code, which: code });
    }
  }
})();
