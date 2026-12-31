// Two small jobs for the Chrome Web Store links. Nothing is recorded or sent
// from here. Without this script every link still goes to the store.

// 1. A visitor who arrived from a tagged link (?utm_source=ig) keeps that tag
//    on the way to the store, so its figures say Instagram and not "website".
const arrived = new URLSearchParams(location.search).get("utm_source") || "";
const source = /^[\w.-]{1,40}$/.test(arrived) ? (arrived === "ig" ? "instagram" : arrived) : "";
if (source) {
  for (const link of document.querySelectorAll('a[href*="chromewebstore.google.com"]')) {
    const url = new URL(link.href);
    url.searchParams.set("utm_source", source);
    if (source === "instagram") url.searchParams.set("utm_medium", "social");
    link.href = url;
  }
}

// 2. A phone can't install any of these, so there the buttons send the link to
//    a computer instead. An iPad calls itself a Mac, but has touch.
const phone = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);

// Copies at once, inside the tap: a browser that has just shown (or refused) a
// share menu no longer allows it. The older way goes first because it works in
// the browsers inside other apps, which often refuse the newer one.
async function copy(text) {
  const box = document.createElement("textarea");
  box.value = text;
  box.readOnly = true; // keeps the phone's keyboard down
  box.style.cssText = "position:fixed;top:0;opacity:0;font-size:16px";
  document.body.append(box);
  box.focus({ preventScroll: true });
  box.setSelectionRange(0, text.length);
  let done = false;
  try { done = document.execCommand("copy"); } catch {}
  box.remove();
  if (done) return true;
  try { await navigator.clipboard.writeText(text); return true; } catch { return false; }
}

if (phone) {
  const note = document.getElementById("cta-note");
  const barNote = document.getElementById("bar-note");
  const tell = (text) => { for (const place of [note, barNote]) if (place) place.textContent = text; };
  if (note) note.textContent = "It runs on your computer. Send yourself the link now, install it later.";

  // The second button starts an email with the link in it, to send to yourself.
  const second = document.getElementById("hero-second");
  const main = document.getElementById("hero-get");
  if (second && main) {
    const url = new URL(main.href);
    url.searchParams.set("utm_campaign", "send-to-computer");
    url.searchParams.set("utm_content", "email");
    second.textContent = "Email it to myself";
    second.href = "mailto:?subject=" + encodeURIComponent("Install LaTeX Squiggly (free)")
      + "&body=" + encodeURIComponent("Open this on your computer and press Add to Chrome:\n\n" + url.href
        + "\n\nMac and Windows apps:\nhttps://latexsquiggly.keenanjusak.com/#get\n");
  }
  for (const link of document.querySelectorAll("a[data-send]")) {
    const label = link.dataset.send;
    const url = new URL(link.href);
    if (url.hostname === "chromewebstore.google.com") url.searchParams.set("utm_campaign", "send-to-computer");
    link.textContent = label;
    link.setAttribute("role", "button");
    link.addEventListener("click", async (event) => {
      event.preventDefault();
      const copying = copy(url.href).then((done) => {
        if (!done) return false;
        link.textContent = "Link copied";
        tell("Link copied. Paste it somewhere you'll see on your computer.");
        setTimeout(() => { link.textContent = label; }, 2500);
        return true;
      });
      if (navigator.share) {
        try {
          await navigator.share({ title: link.dataset.title || "LaTeX Squiggly for Chrome", url: url.href });
          tell("Now open it on your computer.");
          return;
        } catch (error) { if (error.name === "AbortError") return; }
      }
      if (!await copying) location.href = url.href;
    });
  }
}

// 3. The bar at the bottom of a phone screen. It steps aside while another
//    download button is in view, and while somebody is typing in the demo.
const bar = document.getElementById("getbar");
if (bar && "IntersectionObserver" in window) {
  const inView = new Set();
  let typing = false;
  const update = () => { bar.hidden = typing || inView.size > 0; };
  const watcher = new IntersectionObserver((entries) => {
    for (const entry of entries) entry.isIntersecting ? inView.add(entry.target) : inView.delete(entry.target);
    update();
  });
  for (const place of document.querySelectorAll("#hero-get, #tried, .get")) watcher.observe(place);
  const box = document.getElementById("compose");
  if (box) {
    box.addEventListener("focus", () => { typing = true; update(); });
    box.addEventListener("blur", () => { typing = false; update(); });
  }
}
