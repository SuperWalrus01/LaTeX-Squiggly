// Which commands could finish the one being typed, found by command or by
// everyday name. The rules match Sources/InputTracking/CommandCompletion.swift.
// Nothing here listens to anything; it only answers questions.

(() => {
  const ns = (globalThis.LaTeXSquiggly ??= {});
  const { tables, engine } = ns;

  // Ranked ahead of the alphabet, so \al offers alpha before aleph.
  const COMMON = ("alpha beta gamma delta epsilon theta lambda mu pi sigma phi omega infty sum int " +
    "frac sqrt partial nabla pm times cdot leq geq neq approx to rightarrow in subset cup cap " +
    "forall exists Delta Sigma Omega text mathbb").split(" ");
  const ranks = new Map(COMMON.map((command, i) => [command, i]));

  // Structures still need their arguments, so accepting one types the command
  // up to its first brace, and space converts it as usual.
  const STRUCTURES = { frac: "a∕b", sqrt: "√", binom: "C(n, k)", text: "text", mathbb: "ℝ…" };

  // The Unicode name as a person would say it, or null when it only says
  // which letter it is.
  function readableName(entry) {
    const name = entry.unicodeName.toLowerCase();
    if (entry.category.startsWith("Greek") || /letter|double-struck/.test(name)) return null;
    return name.replace(/^n-ary /, "big ").replace(/^mathematical /, "");
  }

  function entry(command, glyph, insert, unicodeName = null) {
    const names = [...(tables.everydayNames[command] ?? []), ...(unicodeName ? [unicodeName] : [])];
    return {
      command, glyph, insert,
      structure: insert.startsWith("\\"),
      rank: ranks.get(command) ?? Infinity,
      // Each name with the text from each of its words on, squashed, so
      // "less than" is found by lessthan and by than.
      names: names.map((name) => {
        const words = name.split(/[^a-z]+/).filter(Boolean);
        return { name, starts: words.map((_, i) => words.slice(i).join("")) };
      }),
    };
  }

  const catalogue = [
    ...tables.entries.map((e) => entry(e.command, e.glyph, e.glyph, readableName(e))),
    ...Object.entries(tables.operators).map(([command, text]) => entry(command, text, text)),
    ...Object.entries(STRUCTURES).map(([command, glyph]) => entry(command, glyph, `\\${command}{`)),
  ];

  // The command being typed at the end of the buffer, "al" for "x = \al", or
  // null when there is none or the run it sits in is a file path.
  function partialCommand(buffer) {
    const run = /\S*$/.exec(buffer)[0];
    const found = /\\([A-Za-z]+)$/.exec(run);
    if (!found || /^([A-Za-z]:\\|\\\\)/.test(run)) return null;
    // Anything after a command nobody defined is the tail of a longer path.
    for (const [, name] of run.slice(0, found.index).matchAll(/\\([A-Za-z]+)/g)) {
      if (!engine.isKnown(name)) return null;
    }
    return found[1];
  }

  // 0 for a whole name, 1 for the start of one, 2 for a later word in one.
  function byName(query, { names }) {
    let best = null;
    for (const { name, starts } of names) {
      starts.forEach((text, i) => {
        if (!text.startsWith(query)) return;
        const quality = i > 0 ? 2 : text === query ? 0 : 1;
        if (!best || quality < best.quality) best = { name, quality };
      });
    }
    return best;
  }

  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

  // Best first: the exact command, commands starting with what was typed, then
  // everyday names. A name typed in full goes ahead of commands that only
  // start the same way.
  function items(typed, limit = 5) {
    const found = catalogue.filter((e) => e.command.startsWith(typed)).sort((a, b) =>
      (b.command === typed) - (a.command === typed) || order(a.rank, b.rank) ||
      a.command.length - b.command.length || order(a.command, b.command));
    // One letter matches the start of too many words to mean anything.
    if (typed.length < 2) return found.slice(0, limit);

    const query = typed.toLowerCase();
    const glyphs = new Set(found.map((e) => e.glyph));
    const named = catalogue.map((e) => ({ e, match: byName(query, e) })).filter((n) => n.match)
      .sort((a, b) => a.match.quality - b.match.quality || order(a.e.rank, b.e.rank) ||
        a.match.name.length - b.match.name.length || order(a.e.command, b.e.command));
    let exact = null;
    for (const { e, match } of named) {
      if (glyphs.has(e.glyph)) continue;
      glyphs.add(e.glyph);
      const item = { ...e, name: match.name };
      if (match.quality === 0 && !exact && found[0]?.command !== typed) exact = item;
      else found.push(item);
    }
    return (exact ? [exact, ...found] : found).slice(0, limit);
  }

  // What to replace, and with what, when an item is accepted. With a space the
  // finished command goes through the usual rules first, so \sqrt\al converts
  // whole, exactly as \sqrt\alpha does.
  function replacement(item, typed, buffer, terminator) {
    const source = `\\${typed}`;
    if (item.structure) return { source, insert: item.insert, notice: null };
    if (terminator) {
      const outcome = engine.outcome(buffer.slice(0, -typed.length) + item.command, terminator);
      if (outcome.kind === "replace") {
        return {
          source: outcome.source.slice(0, -item.command.length) + typed,
          insert: outcome.insert, notice: outcome.notice,
        };
      }
    }
    return { source, insert: item.insert + terminator, notice: null };
  }

  // How many of the letters after the caret belong to the command being
  // replaced: all of them when they carry on spelling it, as in \al|pha, and
  // none otherwise, as when \al is typed in front of another word.
  function remainder(item, typed, after) {
    if (!after) return 0;
    const word = typed + after;
    const spells = item.command.startsWith(word)
      || item.names.some(({ starts }) => starts.some((text) => text.startsWith(word.toLowerCase())));
    return spells ? after.length : 0;
  }

  // What a key does while the list is open. `open` is { typed, items, index,
  // moved }; the arrow keys change it here. Answers "moved", "hide", "insert",
  // "insert-space", or null when the key keeps its usual meaning. Shift does,
  // so Shift+Return is still a new line.
  function decide(open, { key, shiftKey }) {
    if (key === "ArrowDown" || key === "ArrowUp") {
      if (shiftKey) return null;
      const n = open.items.length;
      open.index = (open.index + (key === "ArrowDown" ? 1 : n - 1)) % n;
      open.moved = true;
      return "moved";
    }
    if (key === "Escape") return "hide";
    if (shiftKey) return null;
    if (key === "Tab") return "insert";
    if (key !== " " && key !== "Enter") return null;

    const item = open.items[open.index];
    const exact = !open.moved && item.command === open.typed;
    // A finished command and a space is what the usual rules have always
    // converted, scripts, fractions and all.
    if (key === " " && exact && !item.structure) return null;
    // One letter is not enough to mean a symbol: "\n " is common in code.
    if (open.typed.length < 2 && !open.moved && !exact) return null;
    return key === " " ? "insert-space" : "insert";
  }

  ns.completion = { partialCommand, items, replacement, remainder, decide };
})();
