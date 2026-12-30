// Loads the extension into Chromium and works the suggestion list: on a page,
// in the welcome page's practice box, and in Google Docs mode against a
// stand-in. See chrome/README.md for how to run it.
//
// Keys are written as text to type, or as '<Tab>' for a key to press.

const { chromium } = require('playwright');
const path = require('path');
const ext = path.join(__dirname, '..');

const PAGE = `<!doctype html><meta charset=utf-8><body style="font:16px sans-serif;margin:30px">
<textarea id=ta style="width:420px;height:120px;font-size:16px"></textarea><br>
<input id=inp style="width:300px"><input id=pw type=password>
<div id=ce contenteditable style="width:420px;min-height:3em;border:1px solid"></div>
<div class=cm-editor><textarea id=code></textarea></div><input id=chat><p id=sent></p>
<dialog id=dlg><textarea id=dt></textarea></dialog>
<script>
  window.clicks = 0;
  chat.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { sent.textContent += chat.value + '|'; chat.value = ''; }
  });
  document.addEventListener('pointerdown', () => clicks++);
</script>`;

// Google Docs as it is understood to work: a hidden input frame that is
// emptied, text drawn elsewhere, a caret element that moves a moment after the
// key, and one more caret, with a name, for a collaborator.
const docsPage = (caret) => String.raw`<!doctype html><meta charset=utf-8><body style="font:18px Arial;margin:0">
<div style="height:40px"><input id=title></div>
<div id=doc style="position:absolute;left:120px;top:90px;width:600px;height:400px;white-space:pre-wrap"></div>
${caret ? `<div class="kix-cursor" style="position:absolute;left:500px;top:300px">
  <div class="kix-cursor-caret" style="height:20px;border-left:2px solid red"></div><div class="kix-cursor-name">Sam</div></div>
<div class="kix-cursor" id=own style="position:absolute">
  <div class="kix-cursor-caret" style="height:20px;border-left:2px solid"></div><div class="kix-cursor-name"></div></div>` : ''}
<iframe id=input style="position:absolute;left:0;top:-10000px;width:1px;height:1px"></iframe>
<script>
  let model = '';
  const doc = document.getElementById('doc'), own = document.getElementById('own');
  const draw = () => {
    doc.textContent = model;
    if (own) setTimeout(() => {
      const end = document.createElement('span'); end.textContent = '\u200b'; doc.append(end);
      const box = end.getBoundingClientRect(); end.remove();
      own.style.left = box.left + 'px'; own.style.top = box.top + 'px';
    }, 15);
  };
  draw();
  const input = document.getElementById('input').contentDocument;
  input.body.contentEditable = 'true';
  input.addEventListener('keypress', (e) => { model += String.fromCharCode(e.charCode); draw(); e.preventDefault(); });
  input.addEventListener('keydown', (e) => {
    if (e.keyCode === 8) model = e.altKey ? model.replace(/\S*\s*$/, '') : model.slice(0, -1);
    else if (e.keyCode === 13) model += '\n';
    else if (e.keyCode === 9) model += '\t';
    else return;
    draw(); e.preventDefault();
  });
  doc.addEventListener('mousedown', (e) => { e.preventDefault(); input.body.focus(); });
</script>`;

(async () => {
  const context = await chromium.launchPersistentContext('', {
    executablePath: process.env.CHROMIUM_PATH || undefined,
    channel: process.env.CHROMIUM_PATH ? undefined : 'chromium',
    headless: true,
    viewport: { width: 900, height: 640 },
    args: [`--disable-extensions-except=${ext}`, `--load-extension=${ext}`],
  });
  let [sw] = context.serviceWorkers();
  if (!sw) sw = await context.waitForEvent('serviceworker');
  const id = sw.url().split('/')[2];
  let docsCaret = true;
  await context.route('https://**/*', (route) => route.fulfill({
    contentType: 'text/html',
    body: new URL(route.request().url()).hostname === 'docs.google.com' ? docsPage(docsCaret) : PAGE,
  }));
  await new Promise((r) => setTimeout(r, 800));

  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let failed = 0, total = 0;
  const check = (name, got, want) => {
    total++;
    if (got !== want) failed++;
    console.log(got === want ? `PASS  ${name}`
      : `FAIL  ${name}\n      want ${JSON.stringify(want)}\n      got  ${JSON.stringify(got)}`);
  };
  const press = async (keys) => {
    for (const k of keys) {
      if (/^<.+>$/.test(k)) await page.keyboard.press(k.slice(1, -1));
      else await page.keyboard.type(k, { delay: 5 });
    }
  };
  const shown = () => page.evaluate(() => {
    const host = document.querySelector('latex-squiggly-list');
    return !!host && !host.hidden;
  });
  const set = async (values) => {
    await sw.evaluate((v) => chrome.storage.sync.set(v), values);
    await page.waitForTimeout(150);
  };

  // MARK: On a page

  await page.goto('https://www.example.test/');
  await page.waitForTimeout(500);
  const value = (sel) => page.$eval(sel, (e) => ('value' in e ? e.value : e.textContent).replace(/\u00a0/g, ' '));
  const type = async (sel, ...keys) => {
    // Leave the last field first: a list still open could cover this one.
    await page.evaluate(() => document.activeElement?.blur());
    if (await shown()) check(`the list closes when the field loses focus, before ${sel}`, true, false);
    await page.$eval(sel, (e) => { if ('value' in e) e.value = ''; else e.textContent = ''; });
    await page.click(sel);
    await press(keys);
    await page.waitForTimeout(40);
    return value(sel);
  };

  for (const sel of ['#ta', '#inp', '#ce']) {
    check(`${sel}: space`, await type(sel, 'a \\al', ' '), 'a α ');
    check(`${sel}: Tab`, await type(sel, 'a \\al', '<Tab>'), 'a α');
    check(`${sel}: Return`, await type(sel, 'a \\al', '<Enter>'), 'a α');
    check(`${sel}: an everyday name`, await type(sel, 'A \\union B'), 'A ∪ B');
    check(`${sel}: arrows`, await type(sel, '\\in', '<ArrowDown>', '<Enter>'), '∞');
    check(`${sel}: a fraction`, await type(sel, '\\fr', '<Tab>', '1}{2} '), '½ ');
    check(`${sel}: inside a fraction`, await type(sel, '\\frac{\\al', '<Tab>', '}{2} '), 'α∕2 ');
    check(`${sel}: Esc keeps the text`, await type(sel, '\\al', '<Escape>', ' x'), '\\al x');
    check(`${sel}: a finished command after Esc`, await type(sel, '\\al', '<Escape>', 'pha '), 'α ');
    check(`${sel}: scripts`, await type(sel, '\\int_5^6 dx'), '∫₅⁶ dx');
    check(`${sel}: a file path`, await type(sel, 'C:\\Users\\me x'), 'C:\\Users\\me x');
    check(`${sel}: one letter and a space`, await type(sel, 'a\\n b'), 'a\\n b');
    check(`${sel}: nothing matches`, await type(sel, '\\xyz '), '\\xyz ');
    await type(sel, '\\box');
    const before = await shown();
    await press(['<Backspace>']); await page.waitForTimeout(40);
    check(`${sel}: deleting brings the list back`, `${before} ${await shown()}`, 'false true');
    check(`${sel}: a command edited in the middle`,
      await type(sel, '\\alpxha', '<ArrowLeft>', '<ArrowLeft>', '<Backspace>', '<Tab>'), 'α');
  }

  await type('#ta', '\\al', '<Tab>');
  await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+z`);
  check('undo brings the text back', await value('#ta'), '\\al');

  await type('#chat', '\\union', '<Enter>');
  check('chat: the first Return inserts', `${await value('#chat')}/${await page.textContent('#sent')}`, '∪/');
  await page.keyboard.press('Enter');
  check('chat: the second Return sends', await page.textContent('#sent'), '∪|');

  await type('#code', '\\al'); check('code editor: no list', await shown(), false);
  await type('#pw', '\\al'); check('password: no list', await shown(), false);

  await type('#ta', 'Let the angle be \\th'); check('the list shows', await shown(), true);
  await page.mouse.click(5, 5); check('a click elsewhere hides it', await shown(), false);

  await type('#ta', 'one\ntwo A \\union');
  const [left, top] = await page.evaluate(() => {
    const box = ta.getBoundingClientRect(); clicks = 0; return [box.left, box.top];
  });
  await page.mouse.click(left + 90, top + 115);
  check('the mouse picks a row', await value('#ta'), 'one\ntwo A ⋃');
  check('the page does not see that click', await page.evaluate(() => clicks), 0);

  await page.evaluate(() => dlg.showModal());
  await type('#dt', '\\si'); check('above a modal dialog', await shown(), true);
  await page.evaluate(() => dlg.close());

  await set({ suggestions: false });
  await type('#ta', '\\al'); check('switched off: no list', await shown(), false);
  check('switched off: still converts', await type('#ta', '\\alpha '), 'α ');

  // MARK: The settings page

  await page.goto(`chrome-extension://${id}/options/options.html#welcome`);
  await page.waitForTimeout(400);
  check('the switch shows the setting', await page.isChecked('#suggestions'), false);
  await set({ suggestions: true });
  await page.reload(); await page.waitForTimeout(400);
  const practise = async (...keys) => {
    await page.fill('#try', ''); await page.click('#try'); await press(keys);
    return page.inputValue('#try');
  };
  check('practice box: space', await practise('\\al', ' '), 'α ');
  check('practice box: a name and Return', await practise('\\union', '<Enter>'), '∪');
  check('practice box: a fraction', await practise('\\fr', '<Tab>', '1}{2} '), '½ ');
  check('practice box: deleting', await practise('\\alq', '<Backspace>', '<Tab>'), 'α');
  check('practice box: Esc', await practise('\\al', '<Escape>', ' '), '\\al ');

  // MARK: Google Docs

  const openDocs = async (address = '/document/d/x/edit') => {
    await page.goto('https://docs.google.com' + address);
    await page.waitForTimeout(350);
    await page.evaluate(() => document.getElementById('input').contentDocument.body.focus());
  };
  const drawn = () => page.evaluate(() => model);
  const write = async (...keys) => {
    await page.evaluate(() => { model = ''; draw(); });
    await page.click('#doc'); await page.waitForTimeout(60);
    await press(keys);
    await page.waitForTimeout(90);
    return drawn();
  };

  await openDocs();
  await write('A \\union'); check('Docs: the list shows', await shown(), true);
  check('Docs: space', await write('a \\al', ' '), 'a α ');
  check('Docs: Tab', await write('a \\al', '<Tab>'), 'a α');
  check('Docs: Return, then a new line', await write('\\al', '<Enter>', '<Enter>'), 'α\n');
  check('Docs: an everyday name', await write('A \\union', ' ', 'B'), 'A ∪ B');
  check('Docs: arrows', await write('\\in', '<ArrowDown>', '<Enter>'), '∞');
  check('Docs: a fraction', await write('\\fr', '<Tab>', '1}{2} '), '½ ');
  check('Docs: inside a fraction', await write('\\frac{\\al', '<Tab>', '}{2} '), 'α∕2 ');
  check('Docs: Esc keeps the text', await write('\\al', '<Escape>', ' x'), '\\al x');
  check('Docs: one letter and a space', await write('a\\n b'), 'a\\n b');
  check('Docs: a file path', await write('C:\\Users\\me x'), 'C:\\Users\\me x');

  await write('\\box');
  const boxed = await shown();
  await page.keyboard.press('Backspace'); await page.waitForTimeout(80);
  check('Docs: deleting brings the list back', `${boxed} ${await shown()}`, 'false true');
  await write('\\al'); await page.click('#doc'); await page.waitForTimeout(150);
  check('Docs: a click hides it', await shown(), false);
  await write('\\al'); await page.click('#title'); await page.waitForTimeout(150);
  check('Docs: leaving the document hides it', await shown(), false);

  await write('A \\union');
  const row = await page.evaluate(() => {
    const box = own.getBoundingClientRect(); return [box.left + 30, box.bottom + 76];
  });
  await page.mouse.click(...row); await page.waitForTimeout(80);
  check('Docs: the mouse picks a row beside your own caret', await drawn(), 'A ⋃');
  await page.keyboard.type('!'); check('Docs: typing carries on after it', await drawn(), 'A ⋃!');

  check('Docs: Option+Backspace deletes no more than a word',
    await write('foo \\al', '<Alt+Backspace>', 'pha ok '), 'foo pha ok ');

  await write('\\al'); await page.waitForTimeout(4300); await page.keyboard.press('Tab');
  await page.waitForTimeout(60); check('Docs: reading the list takes time', await drawn(), 'α');
  await write('\\al'); await page.waitForTimeout(100);
  await page.evaluate(() => { own.style.left = '400px'; });
  await page.waitForTimeout(4200); await page.keyboard.type('pha ');
  check('Docs: but a moved caret ends the command', await drawn(), '\\alpha ');

  await set({ suggestions: false });
  await write('\\al'); check('Docs: switched off, no list', await shown(), false);
  check('Docs: switched off, still converts', await write('\\alpha '), 'α ');
  await set({ suggestions: true });

  docsCaret = false;
  await openDocs(); await write('\\al');
  check('Docs: with no caret to find, the list still shows', await shown(), true);
  await openDocs('/spreadsheets/d/x/edit'); await page.keyboard.type('\\al'); await page.waitForTimeout(100);
  check('Docs: not in Sheets', await shown(), false);

  check('no page errors', errors.join('\n'), '');
  console.log(`\n${total - failed}/${total} passed`);
  await context.close();
  process.exit(failed ? 1 : 0);
})().catch((error) => { console.error(error); process.exit(1); });
