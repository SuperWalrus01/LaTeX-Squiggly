// Watches typing in the page and replaces LaTeX with Unicode when a space
// completes it.
//
// What this script reads, keeps and sends:
//
// - It reads what is typed, and the text just before the caret, only in text
//   boxes and rich text editors: never in password fields or code editors,
//   and not at all while paused or on an excluded site.
// - It keeps the last 64 characters typed, in memory, and forgets them on
//   every click, arrow key and focus change. Nothing typed is ever stored.
// - After a click or an edit it can no longer follow, it reads up to 64
//   characters in front of the caret at the next edit, to see whether a
//   command is being changed and suggest symbols for it. With suggestions off
//   it does not.
// - It tells the background worker whether this tab is converting, so the
//   toolbar icon can show it, and answers the popup's question of which site
//   the tab is on. Neither carries anything typed, and nothing goes over the
//   network.
//
// The desktop apps count keystrokes and type backspaces, trusting that the
// buffer matches what is on screen. A page gives us something better: the text
// itself. So the buffer here only decides *what* the user just typed, and
// nothing is changed until the text in front of the caret is confirmed to be
// exactly that. When the two disagree, because a site rewrote the field or the
// typing went to a hidden element (Google Docs does this), the space goes
// through untouched. Doing nothing is always a correct outcome.

(() => {
  const { engine, settings, keyboard, completion, list } = globalThis.LaTeXSquiggly;
  const { trimmed, MODIFIERS, isShortcut, framedHosts, tell } = keyboard;

  // Google Docs, Sheets and Slides draw their own text and take typing through
  // a hidden frame, which Docs reads and empties. Converting there could hand
  // Docs a second copy of what was typed, so inside Docs every frame below the
  // top one does nothing at all. The check cannot rest on the frame's address:
  // a frame the page has written into with document.open takes the page's
  // own address, so it looks like any other docs.google.com frame. Docs' own
  // text boxes, such as comments, are in the top frame and still convert.
  const HIDDEN_INPUT_HOSTS = ["docs.google.com"];
  if (window !== window.top && settings.matchingSite(framedHosts(), HIDDEN_INPUT_HOSTS) !== null) {
    return;
  }

  // Code editors write LaTeX source too, and on the web they are components
  // rather than apps, so they are recognised by the editor's own markup.
  const CODE_EDITORS = ".cm-editor, .CodeMirror, .monaco-editor, .ace_editor";

  const TEXT_INPUT_TYPES = new Set(["text", "search"]);

  let config = null;
  let buffer = { element: null, text: "" };
  let replacing = false;

  // True between compositionstart and compositionend: an input method, or a
  // dead key such as ^ on a German keyboard, is building a character.
  let composing = false;

  // The open list: { typed, items, index, moved }, or null. `moved` is set by
  // the arrow keys, and says the highlighted row was chosen, not just offered.
  let open = null;
  // Esc hides the list until the command being typed ends.
  let dismissed = false;
  // True once the buffer has been forgotten, until the text in front of the
  // caret has been read again.
  let lost = true;

  const reset = () => {
    buffer = { element: null, text: "" };
    lost = true;
    refreshList();
  };

  // MARK: Settings and suppression

  const excludedBy = () => settings.matchingSite(framedHosts(), config?.excludedSites ?? []);

  const active = () => config !== null && config.enabled && excludedBy() === null;

  settings.load().then((loaded) => { config = loaded; report(); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    settings.load().then((loaded) => {
      config = loaded;
      reset();
      report();
      if ("enabled" in changes) announcePause();
    });
  });

  // The top frame tells the background worker whether this tab is converting,
  // so the toolbar icon can say so without being clicked.
  function report() {
    if (window !== window.top || config === null) return;
    const site = excludedBy();
    const on = config.enabled && site === null;
    const title = !config.enabled ? "LaTeX Squiggly: paused"
      : site !== null ? `LaTeX Squiggly: off on ${site}`
      : "LaTeX Squiggly";
    tell({ type: "state", on, title });
  }

  // Chrome forgets a tab's icon when the tab goes to another page, and two
  // ways of arriving never run this script again to say it afresh: Back and
  // Forward, which bring a kept page back as it was, and a page Chrome loaded
  // ahead of time, whose report came before it had a tab. Without these the
  // icon said "converting" on an excluded site reached either way.
  addEventListener("pageshow", (event) => { if (event.persisted) report(); });
  if (document.prerendering) {
    document.addEventListener("prerenderingchange", report, { once: true });
  }

  // Pausing from the keyboard shortcut happens without anything on screen, so
  // the page in front says so. Shown even with notices switched off: those
  // cover what a conversion did, and a pause that goes unannounced looks
  // exactly like the extension being broken.
  function announcePause() {
    if (window !== window.top || !document.hasFocus()) return;
    if (config.enabled) notify("Converting again", "LaTeX Squiggly is converting as you type.", { always: true });
    else notify("Paused", "LaTeX Squiggly is paused everywhere until you turn it back on.", { always: true });
  }

  // The popup asks the top frame which site it is on. Frames stay quiet, or
  // an embedded page could answer first.
  if (window === window.top) {
    chrome.runtime.onMessage.addListener((message, _, reply) => {
      // Google Docs mode types in a hidden frame and shows its notices here.
      if (message?.type === "docs-notice") {
        notify(message.title, message.message);
        return;
      }
      if (message?.type !== "status") return;
      reply({ host: location.hostname, excludedBy: excludedBy() });
    });
  }

  // MARK: Which elements count

  function deepActiveElement() {
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    return element;
  }

  function editable(element) {
    if (!element || element.closest?.(CODE_EDITORS)) return null;
    if (element instanceof HTMLTextAreaElement) {
      return element.readOnly || element.disabled ? null : { kind: "field", element };
    }
    if (element instanceof HTMLInputElement) {
      if (!TEXT_INPUT_TYPES.has(element.type) || element.readOnly || element.disabled) return null;
      return { kind: "field", element };
    }
    if (element.isContentEditable) return { kind: "rich", element };
    return null;
  }

  // The selection that covers the host. A shadow root keeps its own, and the
  // document's only reports the shadow host, so an editor inside a web
  // component was never found.
  function selectionFor(host) {
    const root = host.getRootNode();
    if (root instanceof ShadowRoot && typeof root.getSelection === "function") return root.getSelection();
    return getSelection();
  }

  // Whether the element has a selection rather than a caret, in which case a
  // deletion removes more than the one character the buffer would drop.
  function hasSelection(element) {
    if (element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement) {
      return element.selectionStart !== element.selectionEnd;
    }
    const selection = selectionFor(element);
    return !!selection && !selection.isCollapsed;
  }

  // MARK: Listening

  // Every listener this script puts on the window, so they can be put back.
  // document.open, which editors such as TinyMCE use to fill their frame once
  // the page has loaded, erases every listener on the window. A script already
  // in the frame by then went deaf, and whether it had arrived first was a
  // race, so those editors worked on some loads and not others.
  const listeners = [];

  function on(type, handler, capture = false) {
    listeners.push([type, handler, capture]);
    addEventListener(type, handler, capture);
  }

  // A new document element is what document.open leaves behind. Adding a
  // listener that is already there does nothing, so putting them all back is
  // safe whenever it happens, and it is rare.
  new MutationObserver(() => {
    for (const [type, handler, capture] of listeners) addEventListener(type, handler, capture);
  }).observe(document, { childList: true });

  // MARK: Following what is typed

  on("beforeinput", (event) => {
    if (replacing) return;
    const target = active() ? editable(deepActiveElement()) : null;
    if (!target) { reset(); return; }

    // Text being composed arrives in pieces and may still change. It is
    // recorded once, when the composition ends, and does not reset the
    // buffer: a dead key used to, which broke $x^2$ on a German Mac.
    if (composing || event.isComposing || event.inputType.startsWith("insertComposition")) return;

    if (buffer.element !== target.element) buffer = { element: target.element, text: "" };
    followEdit(event);

    if (event.inputType === "insertText" && event.data) {
      buffer.text = trimmed(buffer.text + event.data);
      refreshList();
    } else if (event.inputType === "deleteContentBackward" && !hasSelection(target.element)) {
      buffer.text = engine.characters(buffer.text).slice(0, -1).join("");
      refreshList();
    } else {
      // Paste, drop, undo, a deleted word: the buffer no longer describes
      // what is in front of the caret.
      reset();
    }
  }, true);

  // Anything that can move the caret without typing ends the run.
  const NAVIGATION = new Set([
    "ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End",
    "PageUp", "PageDown", "Enter", "Escape", "Tab",
  ]);
  on("mousedown", (event) => {
    if (!list.contains(event.target)) { reset(); return; }
    // A click on the list. Handled here, before the page can take it for a
    // click outside its own dialog, and kept from moving the focus.
    event.preventDefault();
    event.stopImmediatePropagation();
    const row = event.isTrusted && event.button === 0 ? list.rowAt(event.clientX, event.clientY) : null;
    if (row !== null && open) { open.index = row; accept(""); }
    // The list also shows what is typed in a Google document; see docs.js.
    else if (row !== null) list.picked?.(row);
  }, true);
  for (const type of ["pointerdown", "pointerup", "mouseup", "click"]) {
    on(type, (event) => { if (list.contains(event.target)) event.stopImmediatePropagation(); }, true);
  }
  on("focusin", () => { if (!replacing) reset(); }, true);
  // A page can take the focus away without giving it to anything else, which
  // focusin never hears about.
  on("focusout", () => { if (!replacing) reset(); }, true);
  // Leaving the window, for another app or the address bar, is a caret move
  // the page never sees.
  on("blur", (event) => { if (event.target === window) reset(); });

  on("compositionstart", () => { composing = true; closeList(); }, true);
  on("compositionend", (event) => {
    composing = false;
    const target = active() ? editable(deepActiveElement()) : null;
    if (!target) { reset(); return; }
    if (buffer.element !== target.element) buffer = { element: target.element, text: "" };
    if (event.data) buffer.text = trimmed(buffer.text + event.data);
  }, true);

  // MARK: Suggestions

  function closeList() {
    open = null;
    list.hide();
  }

  // Editing a command already there: the caret was moved back into it, or
  // something after it was deleted. The buffer cannot know that command, so
  // the text in front of the caret is read once the edit has been made. Only
  // for typing and deleting: moving the caret, pasting and undo open nothing.
  function followEdit(event) {
    const deleting = event.inputType.startsWith("delete");
    if (deleting) dismissed = false;
    if (deleting || (lost && event.inputType === "insertText")) readSoon();
  }

  // Read once the edit is in the page, or at the next key if that comes first.
  let reading = false;
  function readSoon() {
    reading = true;
    setTimeout(() => { if (reading) readBack(); });
  }

  function readBack() {
    reading = false;
    if (dismissed || !config?.suggestions || !active()) return;
    const target = editable(deepActiveElement());
    if (!target || hasSelection(target.element)) return;
    const text = target.kind === "field"
      ? target.element.value.slice(Math.max(0, target.element.selectionStart - keyboard.CAPACITY),
                                   target.element.selectionStart)
      : richTextBefore(target.element);
    lost = false;
    // The text wins over the buffer: an editor may have deleted by itself.
    const typed = completion.partialCommand(text);
    if (typed === (open?.typed ?? null)) return;
    if (typed === null) { closeList(); return; }
    buffer = { element: target.element, text: trimmed(text) };
    refreshList();
  }

  // The text in front of the caret, within its own paragraph.
  function richTextBefore(host) {
    const selection = selectionFor(host);
    if (!selection || selection.rangeCount === 0) return "";
    let node = selection.focusNode;
    let offset = selection.focusOffset;
    if (!node || !host.contains(node)) return "";
    if (node.nodeType !== Node.TEXT_NODE) {
      const before = node.childNodes[offset - 1];
      node = before ? lastTextIn(before) : null;
      if (!node) return "";
      offset = node.data.length;
    }
    const BLOCKS = "p, div, li, td, th, pre, blockquote, h1, h2, h3, h4, h5, h6";
    const block = node.parentElement?.closest(BLOCKS);
    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let text = "";
    while (node && text.length < keyboard.CAPACITY && node.parentElement?.closest(BLOCKS) === block) {
      text = node.data.slice(0, offset) + text;
      walker.currentNode = node;
      node = walker.previousNode();
      offset = node?.data.length;
    }
    return text.replaceAll("\u00a0", " ").slice(-keyboard.CAPACITY);
  }

  // The letters straight after the caret, when it sits inside a word.
  function lettersAfter(target) {
    let after = "";
    if (target.kind === "field") {
      after = target.element.value.slice(target.element.selectionEnd, target.element.selectionEnd + keyboard.CAPACITY);
    } else {
      const { focusNode: node, focusOffset: offset } = selectionFor(target.element);
      if (node?.nodeType === Node.TEXT_NODE) after = node.data.slice(offset, offset + keyboard.CAPACITY);
    }
    return /^[A-Za-z]*/.exec(after)[0];
  }

  // Follows the buffer. The rows are worked out at once, so a quick space
  // finds them; drawing waits until the page has put the character in.
  function refreshList() {
    const typed = buffer.element && config?.suggestions && active()
      ? completion.partialCommand(buffer.text) : null;
    if (typed === null) dismissed = false;
    const items = typed === null || dismissed ? [] : completion.items(typed);
    if (items.length === 0) { closeList(); return; }
    open = { typed, items, index: 0, moved: false };
    setTimeout(drawList);
  }

  function drawList() {
    if (!open) return;
    const target = editable(deepActiveElement());
    const source = `\\${open.typed}`;
    // Typed too fast for this drawing, or the page changed the text: a later
    // one is on its way, or there is nothing true to show.
    const range = !target || target.element !== buffer.element ? null
      : target.kind === "field" ? fieldSource(target.element, source)
      : richSource(target.element, source);
    if (range === null) { list.hide(); return; }
    const anchor = target.kind === "field"
      ? list.fieldBox(target.element, range.start, range.end) : range.getBoundingClientRect();
    list.show(open.items, open.index, anchor);
  }

  on("scroll", () => { if (open) drawList(); }, true);
  on("resize", () => { if (open) drawList(); });

  // Whether the list used the key. Option and shortcuts keep their meaning.
  function listKey(event) {
    if (event.isComposing || composing || isShortcut(event) || event.altKey) return false;
    switch (completion.decide(open, event)) {
      case "moved": drawList(); return true;
      case "hide": dismissed = true; closeList(); return true;
      case "insert": return accept("");
      case "insert-space": return accept(" ");
      default: return false;
    }
  }

  // Replaces what was typed with the highlighted row. False leaves the key to
  // do what it would have done.
  function accept(terminator) {
    const { typed, items, index } = open;
    const target = editable(deepActiveElement());
    if (!target || target.element !== buffer.element) { reset(); return false; }
    const text = buffer.text;
    const change = completion.replacement(items[index], typed, text, terminator);
    const range = target.kind === "field" ? fieldSource(target.element, change.source)
                                          : richSource(target.element, change.source);
    if (range === null) { reset(); return false; }

    // With the caret back inside a command, its remaining letters go too.
    const rest = completion.remainder(items[index], typed, lettersAfter(target));
    if (rest > 0 && target.kind === "field") range.end += rest;
    else if (rest > 0) {
      const { focusNode, focusOffset } = selectionFor(target.element);
      range.setEnd(focusNode, focusOffset + rest);
    }

    let replaced = false;
    replacing = true;
    try {
      replaced = target.kind === "field"
        ? replaceInField(target.element, range, change.insert)
        : replaceInRich(target.element, range, change.insert);
    } finally {
      replacing = false;
      // Kept up to date rather than forgotten: \frac{ still needs the rest.
      buffer = replaced
        ? { element: target.element, text: trimmed(text.slice(0, -change.source.length) + change.insert) }
        : { element: null, text: "" };
      refreshList();
    }
    if (replaced && change.notice) notify("Converted with an approximation", change.notice);
    return replaced;
  }

  // MARK: The terminator

  // Space only. Return sends messages in chat apps, and Tab moves focus in a
  // browser, so neither can safely be taken over.
  on("keydown", (event) => {
    if (replacing || MODIFIERS.has(event.key)) return;
    if (reading) readBack();
    if (open && listKey(event)) {
      event.preventDefault();
      event.stopImmediatePropagation();
      return;
    }
    // Some editors delete by themselves, and beforeinput never says so.
    if (event.key === "Backspace" || event.key === "Delete") {
      dismissed = false;
      readSoon();
    }
    if (NAVIGATION.has(event.key) || isShortcut(event)) {
      reset();
      return;
    }
    if (event.key !== " " || event.isComposing || composing || !active()) return;

    const target = editable(deepActiveElement());
    if (!target || buffer.element !== target.element) return;

    const outcome = engine.outcome(buffer.text, " ");
    if (outcome.kind === "none") return;
    if (outcome.kind === "refuse") {
      notify("Left as typed", `${outcome.source}: ${outcome.reason}`);
      return;
    }

    const typed = target.kind === "field" ? fieldSource(target.element, outcome.source)
                                          : richSource(target.element, outcome.source);
    if (typed === null) { reset(); return; }

    let replaced = false;
    replacing = true;
    try {
      replaced = target.kind === "field"
        ? replaceInField(target.element, typed, outcome.insert)
        : replaceInRich(target.element, typed, outcome.insert);
    } finally {
      replacing = false;
      reset();
    }
    // Only a replacement that happened swallows the space. If the editor
    // refused it, the caret is back where it was and the space goes through,
    // so nothing the user typed is lost.
    if (!replaced) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (outcome.notice) notify("Converted with an approximation", outcome.notice);
  }, true);

  // MARK: Text fields

  // The range [start, caret) when it holds exactly the source, otherwise null.
  function fieldSource(field, source) {
    const caret = field.selectionStart;
    if (caret === null || caret !== field.selectionEnd) return null;
    const start = caret - source.length;
    if (start < 0 || field.value.slice(start, caret) !== source) return null;
    return { start, end: caret };
  }

  function replaceInField(field, range, insert) {
    field.setSelectionRange(range.start, range.end);
    // insertText goes through the browser's own editing, so undo restores the
    // source and frameworks such as React see an ordinary input event.
    if (document.execCommand("insertText", false, insert)) return true;
    field.setRangeText(insert, range.start, range.end, "end");
    field.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: insert }));
    return true;
  }

  // MARK: Rich text

  // Walks back from the caret through the text nodes of the editing host,
  // collecting exactly as many code units as the source has, and returns the
  // range covering them when they match.
  function richSource(host, source) {
    const selection = selectionFor(host);
    if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return null;
    const caret = selection.getRangeAt(0);
    if (!host.contains(caret.endContainer)) return null;

    const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
    let node;
    let offset;
    if (caret.endContainer.nodeType === Node.TEXT_NODE) {
      node = caret.endContainer;
      offset = caret.endOffset;
    } else {
      const before = caret.endContainer.childNodes[caret.endOffset - 1];
      node = before ? lastTextIn(before) : null;
      if (!node) {
        walker.currentNode = before ?? caret.endContainer;
        node = walker.previousNode();
      }
      offset = node?.data.length;
    }

    let remaining = source.length;
    let text = "";
    while (node) {
      const take = Math.min(remaining, offset);
      text = node.data.slice(offset - take, offset) + text;
      remaining -= take;
      if (remaining === 0) {
        offset -= take;
        break;
      }
      walker.currentNode = node;
      node = walker.previousNode();
      offset = node?.data.length;
    }
    // Editors keep typed spaces visible as no-break spaces.
    if (remaining !== 0 || text.replaceAll(" ", " ") !== source) return null;

    const range = document.createRange();
    range.setStart(node, offset);
    range.setEnd(caret.endContainer, caret.endOffset);
    return range;
  }

  function lastTextIn(root) {
    if (root.nodeType === Node.TEXT_NODE) return root;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let last = null;
    while (walker.nextNode()) last = walker.currentNode;
    return last;
  }

  function replaceInRich(host, range, insert) {
    const selection = selectionFor(host);
    const caret = selection.getRangeAt(0).cloneRange();
    selection.removeAllRanges();
    selection.addRange(range);
    if (host.ownerDocument.execCommand("insertText", false, insert)) return true;

    // The editor refused. Put the caret back rather than leave the command
    // selected, where the next keystroke would type over it.
    selection.removeAllRanges();
    selection.addRange(caret);
    return false;
  }

  // MARK: Notices

  // A fallback or a refusal is never silent: the user is told what happened.
  // Drawn in a closed shadow root so the page's styles cannot reach it.
  let notice = null;

  function notify(title, message, { always = false } = {}) {
    // A frame in the background has no business interrupting.
    if ((!always && !config?.showNotices) || (window !== window.top && !document.hasFocus())) return;
    // Rebuilt if the page replaced its document since, taking the old one with it.
    if (!notice || !notice.host.isConnected) notice = buildNotice();
    notice.title.textContent = title;
    notice.message.textContent = message;
    notice.card.classList.add("shown");
    clearTimeout(notice.timer);
    notice.timer = setTimeout(() => notice.card.classList.remove("shown"), 7000);
  }

  function buildNotice() {
    const host = document.createElement("latex-squiggly-notice");
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `
      <style>
        :host { all: initial; }
        .card {
          --bg: #fbf8f2; --fg: #2b2118; --muted: #6b5d50; --edge: #e6dccf; --accent: #d9661a;
          position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
          max-width: min(360px, calc(100vw - 32px)); box-sizing: border-box;
          padding: 12px 14px 12px 16px; border-radius: 10px;
          border: 1px solid var(--edge); border-left: 4px solid var(--accent);
          background: var(--bg); color: var(--fg);
          box-shadow: 0 6px 24px rgb(0 0 0 / 0.18);
          font: 13px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
          opacity: 0; transform: translateY(8px); pointer-events: none;
          transition: opacity 160ms ease, transform 160ms ease;
          cursor: pointer;
        }
        .card.shown { opacity: 1; transform: none; pointer-events: auto; }
        .title { font-weight: 600; margin: 0 0 2px; }
        .message { margin: 0; color: var(--muted); overflow-wrap: anywhere; }
        @media (prefers-color-scheme: dark) {
          .card { --bg: #231d17; --fg: #f3ece3; --muted: #bfb2a4; --edge: #3a3129; --accent: #f28a3a; }
        }
        @media (prefers-reduced-motion: reduce) { .card { transition: none; } }
      </style>
      <div class="card" role="status" aria-live="polite" title="Dismiss">
        <p class="title"></p>
        <p class="message"></p>
      </div>`;
    document.documentElement.append(host);
    const card = root.querySelector(".card");
    card.addEventListener("mousedown", (event) => {
      event.preventDefault();
      card.classList.remove("shown");
    });
    return { host, card, title: root.querySelector(".title"), message: root.querySelector(".message"), timer: 0 };
  }
})();
