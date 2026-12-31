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

async function copy(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  // Browsers inside other apps often refuse the line above.
  const box = document.createElement("textarea");
  box.value = text;
  box.style.cssText = "position:fixed;top:0;opacity:0";
  document.body.append(box);
  box.select();
  let done = false;
  try { done = document.execCommand("copy"); } catch {}
  box.remove();
  return done;
}

if (phone) {
  const note = document.getElementById("cta-note");
  if (note) note.textContent = "It installs on a computer, so send yourself the link.";
  for (const link of document.querySelectorAll("a[data-send]")) {
    const label = link.dataset.send;
    const url = new URL(link.href);
    if (url.hostname === "chromewebstore.google.com") url.searchParams.set("utm_campaign", "send-to-computer");
    link.textContent = label;
    link.setAttribute("role", "button");
    link.addEventListener("click", async (event) => {
      event.preventDefault();
      if (navigator.share) {
        try {
          await navigator.share({ title: link.dataset.title || "LaTeX Squiggly for Chrome", url: url.href });
          if (note) note.textContent = "Now open that link on your computer.";
          return;
        }
        catch (error) { if (error.name === "AbortError") return; }
      }
      if (await copy(url.href)) {
        link.textContent = "Link copied";
        setTimeout(() => { link.textContent = label; }, 2500);
      } else {
        location.href = url.href;
      }
    });
  }
}
