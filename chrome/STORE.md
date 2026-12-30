# Publishing to the Chrome Web Store

Everything the Developer Dashboard asks for, in the order it asks. The text in
the boxes is ready to paste.

The text here is for the next upload, 0.4.0, which adds the list of
suggestions. Two boxes change from 0.3.0: the description, and the host
permission justification. The steps are under
[Uploading the next version](#uploading-the-next-version).

## Why this should pass review

The extension is built to what the review checks for:

- **Two permissions**, `storage` for the settings and `contextMenus` for the
  Render selection as image item, neither of which shows the user a warning.
  No `tabs`, no `scripting`, no `activeTab`, no `<all_urls>`.
- **Page access is the content script only**, on `http://*/*` and
  `https://*/*`. It has to run everywhere because typing happens everywhere.
  This is the one thing that triggers a closer manual review, and the
  justification below answers it.
- **No remote code.** Every script is in the package, MathJax included.
  Nothing is fetched, and the extension makes no network requests at all.
  MathJax's `core.js` and `startup.js` each contain
  `new Function("return this")`, a fallback for finding the global object
  that runs only where `globalThis` does not exist, so never in Chrome.
- **Readable code.** The extension's own code is neither minified nor
  obfuscated. MathJax, in `renderer/mathjax/`, is its standard minified
  release, byte for byte; the policy allows minification and forbids only
  obfuscation. Its source is public at <https://github.com/mathjax/MathJax-src>.
- **Disclosure before and after install.** The store description, the privacy
  policy and a welcome page on first install all say what is read and that it
  never leaves the computer. The 2026 policy update requires this even for
  data that is only handled locally, and enforcement started on 1 August 2026.

Expect the first review to take longer than a few days, because of the page
access. Updates that do not add permissions are usually faster.

## Before you start

1. **Push `site/privacy.html`** so the privacy policy is live at
   <https://superwalrus01.github.io/LaTeX-Squiggly/privacy.html>. The dashboard
   will not accept a policy URL that does not load, and the welcome page links
   to it.
2. **Build the package:** `scripts/package-chrome.sh` writes
   `build/LaTeX-Squiggly-<version>-chrome.zip`.
3. **Register as a developer** at
   <https://chrome.google.com/webstore/devconsole> (a one-time US$5 fee) and
   verify the contact email.

## Package

**Items → New item**, then upload the zip.

## Store listing

**Summary**

The line under the name, in search results and at the top of the listing. It
is `description` in `chrome/manifest.json`, at most 132 characters, so the
dashboard cannot edit it: it changes when a package with the new text is
uploaded.

```
Type LaTeX in any text box and get real symbols (\alpha becomes α). Select LaTeX and right-click to copy it as an image.
```

**Description**

The first two lines are what most people read, so they say what it does, one
line for typing and one for the renderer's right-click item. The sections
under them explain the rest, for whoever scrolls, and end with the links. The
store shows the description as plain text, so the links are written out in
full.

```
Type LaTeX in any text box and get real symbols the moment you press space: \alpha becomes α, $x^2$ becomes x².

Select LaTeX on any page, right-click and choose Render selection as image. Copy it as a PNG and paste it into a chat, an email, a slide or a doc.

TYPING
• Suggestions as you type, by command or by name: \al offers α, \union offers ∪
• \alpha → α   $x^2$ → x²   \mathbb{R} → ℝ   \sum_{i=1}^{n} → ∑ᵢ₌₁ⁿ
• 202 symbols, plus superscripts, subscripts, fractions and roots
• The result is ordinary text, so anyone can read, copy and search it
• If something can't be written exactly in plain text, a short note says what it did

RENDERER
• For maths plain text can't hold, like stacked fractions and matrices
• Live preview, command suggestions, colours, braces, a transparent background and a history
• Alt+Shift+E opens it. Ctrl+Enter (Cmd+Enter on a Mac) copies the PNG

WHERE IT WORKS
• Text boxes, comment fields, web chats and Google Docs (not Sheets, Slides or the address bar)
• Stays quiet on Overleaf, other LaTeX sites and code editors. Alt+Shift+L pauses it anywhere

PRIVATE
• Nothing you type is stored or sent, and it makes no network requests

FREE AND OPEN SOURCE
• Mac menu bar app that works in every app, not just Chrome: https://github.com/SuperWalrus01/LaTeX-Squiggly/releases/latest
• Guide: https://superwalrus01.github.io/LaTeX-Squiggly/guide.html
• Source code: https://github.com/SuperWalrus01/LaTeX-Squiggly
• Report a problem: https://github.com/SuperWalrus01/LaTeX-Squiggly/issues
```

**Category:** Productivity (or Tools, whichever the dashboard offers).

**Language:** English.

**Graphics**

| Field | File |
|---|---|
| Store icon (128×128) | `chrome/icons/icon-128.png` |
| Screenshots (1280×800) | `chrome/store/chrome-v2/screenshot-1-type-anywhere.png`, `screenshot-3-right-click.png`, `screenshot-2-renderer.png`, `screenshot-4-paste-anywhere.png`, `screenshot-5-control-privacy.png`, in that order, so right-click to render is second |
| Small promo tile (440×280) | `chrome/store/chrome-v2/promo-small-440x280.png` |
| Marquee promo tile (1400×560), optional | `chrome/store/chrome-v2/promo-marquee-1400x560.png` |
| Promo video, optional | A YouTube link. Upload `build/latex-squiggly-demo.webm` to YouTube (Unlisted is enough) and paste its address. |

The screenshots are real: the extension typing into a page, not a mock-up.
So is the video: 41 seconds at 1080p, recorded from the loaded extension with
Playwright, typing, a notice, the renderer, and its PNG pasted into a message.
The WebM is not committed, because of its size. Once it is on YouTube, the
link is what the listing keeps.
The renderer's two show its actual popup, and the PNG it copied pasted into a
message.
Every image is a 24-bit PNG with no alpha channel, which the store requires.

For holidays, `chrome/store/holidays/` has a set of these images per holiday,
from back to uni to Pi Day, with a themed store icon. Its README says when to
swap each set in and how.

**Homepage URL:** `https://superwalrus01.github.io/LaTeX-Squiggly/`

**Support URL:** `https://github.com/SuperWalrus01/LaTeX-Squiggly/issues`

## Privacy practices

**Single purpose**

```
Write maths anywhere on the web: LaTeX commands typed into web page text fields become the matching Unicode characters when the user presses space, and the popup's renderer turns LaTeX into an image to paste where Unicode cannot show it.
```

**Permission justification: storage**

```
Saves the user's settings: whether conversion is on, whether notices are shown, the list of sites where the extension stays off, and the renderer's image settings. Also keeps, locally, the last LaTeX typed into the popup's renderer, so it is there when the popup reopens, and the LaTeX of the last 10 images the user copied or saved, as a history they can clear. Nothing typed into web pages is stored.
```

**Permission justification: contextMenus**

```
Adds one item, "Render selection as image", to the menu for selected text. It opens the extension's LaTeX renderer with the selected text in it. The text comes from Chrome with the click; no page is read.
```

**Host permission justification** (the content script's `http://*/*` and `https://*/*`)

```
The extension converts LaTeX wherever the user types, which can be any site, so its content script has to run on every page. It only reacts to typing in text fields: it keeps the last 64 typed characters in memory to recognise a command and suggest matching symbols, reads up to 64 characters just before the cursor to confirm or follow an edited command, and replaces it. In Google Docs, whose text it cannot read, it replaces a command by sending Backspace and key events instead, and the user can switch this off. It compares the page's host with the user's list of excluded sites and discards it. It does not read the rest of the page, store anything typed, or make any network request.
```

**Are you using remote code?** No.

```
All JavaScript is included in the package, including MathJax 3.2.2 for the popup's LaTeX renderer, which runs only in the extension's own popup. The extension loads no external scripts and makes no network requests.
```

**Data usage.** Tick these two. The data never leaves the computer, but the
2026 policy asks for local handling to be disclosed too, and declaring it is
what matches the privacy policy.

- [x] **User activity** (keystrokes typed into text fields, used locally to
  recognise LaTeX commands)
- [x] **Website content** (the characters just before the cursor, read locally
  to confirm the command before replacing it)

Leave everything else unticked: no personally identifiable information, health,
financial, authentication, personal communications, location or web history.

Then tick all three certifications:

- [x] I do not sell or transfer user data to third parties, outside of the approved use cases
- [x] I do not use or transfer user data for purposes that are unrelated to my item's single purpose
- [x] I do not use or transfer user data to determine creditworthiness or for lending purposes

**Privacy policy URL:** `https://superwalrus01.github.io/LaTeX-Squiggly/privacy.html`

## Distribution

**Visibility:** Public, or Unlisted to try the store install with a few people
first. Unlisted items go through the same review.

**Regions:** All regions.

## Uploading the next version

The next version is **0.4.0**: the list of suggestions, click to copy on the
settings page, and fixes. It adds no permission, so nobody is asked anything
when it updates. The file is `build/LaTeX-Squiggly-0.4.0-chrome.zip`.

**Before uploading**

1. Rebuild the zip, so it has every change made since it was last built:

   ```
   scripts/package-chrome.sh
   ```

2. The privacy policy says that the extension suggests symbols and reads the
   text before the cursor to do it. It deploys when `main` is pushed, and the
   reviewer compares it with what the extension does.
3. Load the unpacked extension and try by hand what the browser tests cannot:
   the list in a real Google document, in Gmail and in a chat app, where the
   first Return must insert the symbol and only the second send.

**In the dashboard** (<https://chrome.google.com/webstore/devconsole>, then
LaTeX Squiggly)

1. **Package → Upload new package**, and choose the 0.4.0 zip.
2. **Store listing**: paste the description above.
3. **Privacy**: paste the host permission justification above. Everything else
   stays as it is.
4. **Submit for review**. 0.3.0 stays live until 0.4.0 is approved.

**After uploading**, tag it: `git tag v0.4.0 && git push origin v0.4.0`. From
then on 0.4.0 is fixed, and the next change goes into 0.4.1.

A permission that Chrome shows a warning for disables the extension for every
existing user until they accept it, so add one only if a feature cannot work
without it.
