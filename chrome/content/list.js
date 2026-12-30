// The list of suggestions drawn beside the caret. It shows what it is given
// and says which row is under a point; content.js decides everything else.
// Drawn in a closed shadow root so the page's styles cannot reach it.

(() => {
  const ns = (globalThis.LaTeXSquiggly ??= {});

  const STYLE = `
    :host {
      all: initial; position: fixed !important; inset: auto; margin: 0; padding: 0; border: 0;
      background: none; overflow: visible; z-index: 2147483647;
    }
    :host([hidden]) { display: none !important; }
    .card {
      --bg: #fffdf9; --fg: #2b2118; --muted: #6b5d50; --edge: #e6dccf; --accent: #b84f0c; --on: #fff;
      position: fixed; width: 250px; box-sizing: border-box; padding: 4px; border-radius: 10px;
      border: 1px solid var(--edge); background: var(--bg); color: var(--fg);
      box-shadow: 0 6px 24px rgb(0 0 0 / 0.22);
      font: 14px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif; user-select: none;
    }
    @media (prefers-color-scheme: dark) {
      .card { --bg: #251e18; --fg: #f3ece3; --muted: #bfb2a4; --edge: #3a3129; --accent: #f28a3a; --on: #1b1612; }
    }
    .row { display: flex; align-items: center; gap: 10px; padding: 5px 10px; border-radius: 7px; cursor: pointer; }
    .row[aria-selected="true"] { background: var(--accent); color: var(--on); }
    .words { flex: 1; min-width: 0; }
    .command { font: 13px/1.35 ui-monospace, Menlo, Consolas, monospace; }
    .name { font-size: 12px; opacity: 0.85; }
    .glyph { font-size: 18px; line-height: 1.2; }
    .hint { padding: 4px 10px 3px; color: var(--muted); font-size: 12px; }`;

  // The styles that decide where text falls in a field.
  const MIRRORED = [
    "boxSizing", "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
    "borderStyle", "paddingTop", "paddingRight", "paddingBottom", "paddingLeft", "fontStyle",
    "fontVariant", "fontWeight", "fontStretch", "fontSize", "fontFamily", "lineHeight",
    "letterSpacing", "wordSpacing", "textTransform", "textIndent", "textAlign", "tabSize", "direction",
  ];

  let host = null;
  let root = null;
  let card = null;

  function build() {
    host = document.createElement("latex-squiggly-list");
    root = host.attachShadow({ mode: "closed" });
    const style = document.createElement("style");
    style.textContent = STYLE;
    card = document.createElement("div");
    card.className = "card";
    card.setAttribute("role", "listbox");
    card.setAttribute("aria-label", "LaTeX suggestions");
    root.append(style, card);
    host.hidden = true;
    // The top layer, where the browser has it, so an open dialog cannot
    // cover the list.
    if ("popover" in HTMLElement.prototype) host.setAttribute("popover", "manual");
    document.documentElement.append(host);
  }

  function element(className, text) {
    const div = document.createElement("div");
    div.className = className;
    div.textContent = text;
    return div;
  }

  // `anchor` is the box of the text being typed, in the window's coordinates.
  function show(items, index, anchor) {
    // Rebuilt if the page replaced its document since.
    if (!host?.isConnected) build();
    card.replaceChildren(...items.map((item, i) => {
      const row = element("row", "");
      row.setAttribute("role", "option");
      row.setAttribute("aria-selected", String(i === index));
      row.dataset.index = i;
      const words = element("words", "");
      words.append(element("command", `\\${item.command}`));
      if (item.name) words.append(element("name", item.name));
      row.append(words, element("glyph", item.glyph));
      return row;
    }), element("hint", "Space, Tab or Return inserts"));
    host.hidden = false;
    if (host.showPopover && !host.matches(":popover-open")) host.showPopover();
    place(anchor);
  }

  function place(anchor) {
    const { offsetWidth: width, offsetHeight: height } = card;
    const below = anchor.bottom + 6;
    const top = below + height <= innerHeight ? below : Math.max(4, anchor.top - 6 - height);
    card.style.top = `${top}px`;
    card.style.left = `${Math.max(4, Math.min(anchor.left - 10, innerWidth - width - 4))}px`;
  }

  function hide() {
    if (!host || host.hidden) return;
    if (host.hidePopover && host.matches(":popover-open")) host.hidePopover();
    host.hidden = true;
  }

  // The row at a point in the window, or null.
  function rowAt(x, y) {
    const row = root?.elementFromPoint(x, y)?.closest?.(".row");
    return row ? Number(row.dataset.index) : null;
  }

  const contains = (target) => host !== null && target === host;

  // Where the characters [start, end) of a field are drawn. A field does not
  // say, so the same text is laid out in a copy, inside the list's own root.
  function fieldBox(field, start, end) {
    if (!host?.isConnected) build();
    const style = getComputedStyle(field);
    const single = field instanceof HTMLInputElement;
    const mirror = document.createElement("div");
    for (const name of MIRRORED) mirror.style[name] = style[name];
    Object.assign(mirror.style, {
      position: "fixed", top: "0", left: "0", visibility: "hidden", height: "auto",
      whiteSpace: single ? "pre" : "pre-wrap", overflowWrap: "break-word",
      // clientWidth leaves out a scrollbar, which narrows the lines.
      width: single ? "auto" : `${field.clientWidth + parseFloat(style.borderLeftWidth) + parseFloat(style.borderRightWidth)}px`,
      boxSizing: "border-box",
    });
    const word = document.createElement("span");
    word.textContent = field.value.slice(start, end);
    mirror.append(field.value.slice(0, start), word);
    const shown = !host.hidden;
    host.hidden = false;
    const layer = host.showPopover && !host.matches(":popover-open");
    if (layer) host.showPopover();
    root.append(mirror);
    const at = word.getBoundingClientRect();
    const from = mirror.getBoundingClientRect();
    mirror.remove();
    if (!shown) hide();

    const box = field.getBoundingClientRect();
    const left = box.left + at.left - from.left - field.scrollLeft;
    // An input centres its one line, whatever its height.
    const top = single ? box.top : box.top + at.top - from.top - field.scrollTop;
    const bottom = single ? box.bottom : top + at.height;
    return {
      left: Math.max(box.left, Math.min(left, box.right)),
      top: Math.max(box.top, Math.min(top, box.bottom)),
      bottom: Math.max(box.top, Math.min(bottom, box.bottom)),
    };
  }

  ns.list = { show, hide, rowAt, contains, fieldBox };
})();
