import { startSettingsForm } from "../renderer/settings-form.js";

const { settings, tables } = globalThis.LaTeXSquiggly;

const enabled = document.getElementById("enabled");
const notices = document.getElementById("notices");
const googleDocs = document.getElementById("google-docs");
const siteList = document.getElementById("sites");
const addForm = document.getElementById("add-form");
const addInput = document.getElementById("add-site");
const addError = document.getElementById("add-error");
const search = document.getElementById("search");
const count = document.getElementById("count");
const symbolsRoot = document.getElementById("symbols");

let config = await settings.load();

document.getElementById("version").textContent = `Version ${chrome.runtime.getManifest().version}`;

// MARK: Welcome

// Opened by the background worker on first install.
const welcome = document.getElementById("welcome");
if (location.hash === "#welcome") welcome.hidden = false;
document.getElementById("welcome-done").addEventListener("click", () => {
  welcome.hidden = true;
  history.replaceState(null, "", location.pathname);
});

// The tour's practice box. The content script does not run on extension pages,
// so this runs the engine itself, on the text before the caret, the way the
// content script does on a page.
const practice = document.getElementById("try");
const practiceResult = document.getElementById("try-result");

// The list of suggestions, in the practice box too, by the same rules as
// on a page.
const { completion, list } = LaTeXSquiggly;
let open = null;
let dismissed = false;

function closePractice() {
  open = null;
  list.hide();
}

function drawPractice() {
  const caret = practice.selectionStart;
  list.show(open.items, open.index, list.fieldBox(practice, caret - open.typed.length - 1, caret));
}

function suggestPractice() {
  const caret = practice.selectionStart;
  const typed = config.suggestions && caret === practice.selectionEnd
    ? completion.partialCommand(practice.value.slice(Math.max(0, caret - 64), caret)) : null;
  if (typed === null) dismissed = false;
  const items = typed === null || dismissed ? [] : completion.items(typed);
  if (items.length === 0) { closePractice(); return; }
  open = { typed, items, index: 0, moved: false };
  drawPractice();
}

function acceptPractice(terminator) {
  const { typed, items, index } = open;
  const caret = practice.selectionStart;
  const change = completion.replacement(items[index], typed,
    practice.value.slice(Math.max(0, caret - 64), caret), terminator);
  const after = /^[A-Za-z]*/.exec(practice.value.slice(caret))[0];
  const rest = completion.remainder(items[index], typed, after);
  closePractice();
  practice.setSelectionRange(caret - change.source.length, caret + rest);
  document.execCommand("insertText", false, change.insert);
  practiceResult.textContent = items[index].structure
    ? `Now fill in the braces, for example \\${items[index].command}{1}{2}, and press space.`
    : `${change.source} became ${change.insert.trim()}. Undo brings it back.`;
  if (!items[index].structure) cheer();
}

practice.addEventListener("input", (event) => {
  if (event.inputType.startsWith("delete")) dismissed = false;
  suggestPractice();
});
practice.addEventListener("blur", closePractice);
practice.addEventListener("pointerdown", closePractice);
addEventListener("scroll", () => { if (open) drawPractice(); }, true);
addEventListener("mousedown", (event) => {
  if (!list.contains(event.target)) return;
  event.preventDefault();
  const row = list.rowAt(event.clientX, event.clientY);
  if (row !== null && open) { open.index = row; acceptPractice(""); }
}, true);

practice.addEventListener("keydown", (event) => {
  if (!open || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
  switch (completion.decide(open, event)) {
    case "moved": drawPractice(); break;
    case "hide": dismissed = true; closePractice(); break;
    case "insert": acceptPractice(""); break;
    case "insert-space": acceptPractice(" "); break;
    default:
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) closePractice();
      return;
  }
  event.preventDefault();
  event.stopImmediatePropagation();
});

practice.addEventListener("keydown", (event) => {
  if (event.key !== " " || event.isComposing || practice.selectionStart !== practice.selectionEnd) return;
  const caret = practice.selectionStart;
  const before = practice.value.slice(Math.max(0, caret - 64), caret);
  const outcome = LaTeXSquiggly.engine.outcome(before, " ");
  if (outcome.kind === "refuse") {
    practiceResult.textContent = `Left as typed: ${outcome.reason}`;
    return;
  }
  if (outcome.kind === "none") return;
  event.preventDefault();
  practice.setSelectionRange(caret - outcome.source.length, caret);
  if (!document.execCommand("insertText", false, outcome.insert)) {
    practice.setRangeText(outcome.insert, caret - outcome.source.length, caret, "end");
  }
  practiceResult.textContent = outcome.notice
    ? `${outcome.source} became ${outcome.insert.trim()}. ${outcome.notice}`
    : `${outcome.source} became ${outcome.insert.trim()}. Undo brings it back.`;
  cheer();
});

// The mascot in the welcome's corner celebrates each conversion in the box.
const mascot = document.getElementById("welcome-mascot");
function cheer() {
  mascot.src = "mascot-celebrate.png";
  mascot.classList.remove("cheer");
  void mascot.offsetWidth;   // restarts the hop
  mascot.classList.add("cheer");
}

// MARK: The shortcut

// As Chrome has it, which the user may have changed or cleared.
const [command] = (await chrome.commands.getAll()).filter((c) => c.name === "toggle-conversion");
if (command?.shortcut) {
  document.getElementById("shortcut-hint").textContent =
    ` ${command.shortcut} does the same from any page; change it at chrome://extensions/shortcuts.`;
  document.getElementById("welcome-shortcut").textContent = command.shortcut;
  document.getElementById("tour-pause").textContent = command.shortcut;
} else {
  document.getElementById("tour-pause").textContent = "the shortcut you set at chrome://extensions/shortcuts";
  document.getElementById("welcome-shortcut").textContent = "A keyboard shortcut, set at chrome://extensions/shortcuts,";
}

// MARK: General

const suggestions = document.getElementById("suggestions");
suggestions.checked = config.suggestions;
suggestions.addEventListener("change", () => settings.save({ suggestions: suggestions.checked }));
enabled.checked = config.enabled;
notices.checked = config.showNotices;
googleDocs.checked = config.googleDocs;
enabled.addEventListener("change", () => settings.save({ enabled: enabled.checked }));
notices.addEventListener("change", () => settings.save({ showNotices: notices.checked }));
googleDocs.addEventListener("change", () => settings.save({ googleDocs: googleDocs.checked }));

// MARK: Renderer

await startSettingsForm(document.getElementById("renderer-settings"));

const [renderCommand] = (await chrome.commands.getAll()).filter((c) => c.name === "open-renderer");
if (renderCommand?.shortcut) {
  document.getElementById("renderer-shortcut").textContent =
    ` ${renderCommand.shortcut} opens it from any page.`;
  document.querySelector("#tour-render-keys kbd").textContent = renderCommand.shortcut;
} else {
  document.getElementById("tour-render-keys").hidden = true;
}

// MARK: Sites

async function saveSites(sites) {
  config.excludedSites = [...new Set(sites)].sort();
  await settings.save({ excludedSites: config.excludedSites });
  renderSites();
}

function renderSites() {
  siteList.replaceChildren();
  if (config.excludedSites.length === 0) {
    const empty = document.createElement("li");
    empty.className = "empty";
    empty.textContent = "No sites. LaTeX Squiggly converts everywhere.";
    siteList.append(empty);
    return;
  }
  for (const site of config.excludedSites) {
    const item = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = site;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "remove";
    remove.textContent = "Remove";
    remove.setAttribute("aria-label", `Remove ${site}`);
    remove.addEventListener("click", () => saveSites(config.excludedSites.filter((s) => s !== site)));
    item.append(name, remove);
    siteList.append(item);
  }
}

addForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const host = settings.normalisedHost(addInput.value);
  if (host === null) {
    addError.hidden = false;
    addError.textContent = "That doesn't look like a site. Try something like overleaf.com.";
    return;
  }
  addError.hidden = true;
  addInput.value = "";
  await saveSites([...config.excludedSites, host]);
});

document.getElementById("restore").addEventListener("click", () =>
  saveSites([...config.excludedSites, ...settings.DEFAULT_SITES]));

// Another window, or the popup, may change the same settings.
chrome.storage.onChanged.addListener(async (_, area) => {
  if (area !== "sync") return;
  config = await settings.load();
  suggestions.checked = config.suggestions;
  enabled.checked = config.enabled;
  notices.checked = config.showNotices;
  googleDocs.checked = config.googleDocs;
  renderSites();
});

renderSites();

// MARK: Symbols

const entries = tables.entries;

function renderSymbols() {
  // A pasted symbol is looked up as it is: lowercased, Δ became δ and found
  // \delta in place of \Delta.
  const pasted = search.value.trim();
  const query = pasted.toLowerCase().replace(/^\\/, "");
  const matching = entries.filter((e) =>
    query === "" ||
    e.command.toLowerCase().includes(query) ||
    e.unicodeName.toLowerCase().includes(query) ||
    e.category.toLowerCase().includes(query) ||
    e.glyph === pasted);

  symbolsRoot.replaceChildren();
  const groups = new Map();
  for (const entry of matching) {
    if (!groups.has(entry.category)) groups.set(entry.category, []);
    groups.get(entry.category).push(entry);
  }
  for (const [category, items] of groups) {
    const heading = document.createElement("h3");
    heading.textContent = category;
    const grid = document.createElement("div");
    grid.className = "grid";
    for (const entry of items) {
      // A button, so a click or Enter copies the symbol.
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "symbol";
      cell.title = `${entry.unicodeName.toLowerCase()}: click to copy`;
      cell.addEventListener("click", () => copySymbol(cell, entry.glyph));
      const glyph = document.createElement("span");
      glyph.className = "glyph";
      glyph.textContent = entry.glyph;
      const command = document.createElement("span");
      command.className = "command";
      command.textContent = "\\" + entry.command;
      cell.append(glyph, command);
      grid.append(cell);
    }
    symbolsRoot.append(heading, grid);
  }
  shownCount = matching.length;
  renderCount();
}

let shownCount = entries.length;
function renderCount() {
  count.textContent = shownCount === entries.length
    ? `${entries.length} symbols. Click one to copy it.`
    : `${shownCount} of ${entries.length} symbols`;
}

// Copies the symbol and says so in its place for a moment.
let copiedCell = null;
let copiedTimer = 0;
async function copySymbol(cell, glyph) {
  try {
    await navigator.clipboard.writeText(glyph);
  } catch {
    return;
  }
  clearTimeout(copiedTimer);
  copiedCell?.classList.remove("copied");
  copiedCell = cell;
  cell.classList.add("copied");
  count.textContent = `Copied ${glyph}`;
  copiedTimer = setTimeout(() => {
    cell.classList.remove("copied");
    renderCount();
  }, 1500);
}

search.addEventListener("input", renderSymbols);
renderSymbols();
