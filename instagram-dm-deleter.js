// Instagram DM Deleter 2.0
(() => {
  'use strict';

  // english and czech interface
  const PATTERNS = {
    unsend: /^(unsend|zrušit odeslání)$/i,
    blocked: /try again later|couldn.t unsend|something went wrong|we limit|zkuste to (znovu )?později|něco se pokazilo|nepodařilo|omezujeme/i,
    removeReaction: /select to remove|odebr|odstran/i,
    reactionsTitle: /reactions|reakce/i,
  };

  const SELECTORS = {
    messageList: '[data-pagelet="IGDMessagesList"]',
    message: '[role="article"][aria-labelledby]',
    content: '[dir="auto"], img, video, [role="slider"]',
    moreButton: '[role="button"][aria-haspopup="menu"]',
    closeButton: '[aria-label="Close"], [aria-label="Zavřít"]',
  };

  const STORAGE_KEY = 'deleter';
  const BUTTON_ID = 'deleter-open';
  const DEFAULT_PAUSE = 250;
  const BACKOFF_MINUTES = [5, 15, 30, 60];
  const MAX_LOG_LINES = 300;

  const state = { stopRequested: false, running: false, ui: null };
  const logLines = [];
  const backup = [];

  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const jitter = (ms) => sleep(ms + Math.random() * 150);

  const log = (...args) => {
    const text = args.join(' ');
    console.log('[Deleter]', text);
    logLines.push(text);
    if (logLines.length > MAX_LOG_LINES) logLines.shift();
    if (!state.ui) return;
    state.ui.log.textContent = logLines.join('\n');
    state.ui.log.scrollTop = state.ui.log.scrollHeight;
  };

  // ---------- dates ----------
  const WEEKDAYS = [['sun', 'ned'], ['mon', 'pon'], ['tue', 'úte'], ['wed', 'stř'], ['thu', 'čtv'], ['fri', 'pát'], ['sat', 'sob']];
  const MONTHS_EN = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
  const MONTHS_CZ = ['led', 'úno', 'bře', 'dub', 'kvě', 'čvn', 'čvc', 'srp', 'zář', 'říj', 'lis', 'pro'];

  const monthIndex = (word) => {
    if (word.startsWith('červenc')) return 6;
    if (word.startsWith('červ')) return 5;
    const prefix = word.slice(0, 3);
    return MONTHS_EN.includes(prefix) ? MONTHS_EN.indexOf(prefix) : MONTHS_CZ.indexOf(prefix);
  };

  // returns day precision date or null
  const parseDate = (raw, now = new Date()) => {
    const text = raw.toLowerCase().replace(/\s+/g, ' ');
    const daysAgo = (n) => new Date(now.getFullYear(), now.getMonth(), now.getDate() - n);
    const withoutYear = (month, day) => {
      const date = new Date(now.getFullYear(), month, day);
      if (date > now) date.setFullYear(date.getFullYear() - 1);
      return date;
    };

    let match = text.match(/(\d{1,2})\. ?(\d{1,2})\.(?: ?(\d{4}))?/);
    if (match) {
      const [, day, month, year] = match;
      return year ? new Date(+year, month - 1, +day) : withoutYear(month - 1, +day);
    }

    match = text.match(/(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (match) {
      const [, month, day, year] = match;
      return new Date(year.length === 2 ? 2000 + +year : +year, month - 1, +day);
    }

    const words = text.match(/\p{L}+/gu) || [];
    const monthName = words.find((w) => w.length > 2 && monthIndex(w) >= 0);
    if (monthName) {
      const rest = text.replace(/\d{1,2}:\d{2}/, '');
      const day = rest.match(/\b\d{1,2}\b/);
      const year = rest.match(/\b20\d{2}\b/);
      if (day) {
        return year
          ? new Date(+year[0], monthIndex(monthName), +day[0])
          : withoutYear(monthIndex(monthName), +day[0]);
      }
    }

    if (/yesterday|včera/.test(text)) return daysAgo(1);
    if (/today|dnes/.test(text) || /^\d{1,2}:\d{2}( ?[ap]\.?m\.?)?$/.test(text)) return daysAgo(0);

    const weekday = WEEKDAYS.findIndex((prefixes) =>
      words.some((w) => prefixes.some((p) => w.startsWith(p))));
    if (weekday >= 0) return daysAgo((now.getDay() - weekday + 7) % 7 || 7);

    return null;
  };

  const parseInputDate = (value) => {
    if (!value) return null;
    const [year, month, day] = value.split('-').map(Number);
    return new Date(year, month - 1, day);
  };

  const dateRange = ({ from, to, olderThan }) => {
    const start = parseInputDate(from);
    let end = parseInputDate(to);
    if (olderThan !== undefined) {
      const limit = new Date();
      limit.setHours(0, 0, 0, 0);
      limit.setDate(limit.getDate() - olderThan - 1);
      if (!end || limit < end) end = limit;
    }
    return {
      start,
      active: Boolean(start || end),
      excludes: (date) => Boolean((start && date < start) || (end && date > end)),
    };
  };

  // ---------- dom ----------
  const waitFor = async (predicate, timeout = 1500) => {
    const deadline = Date.now() + timeout;
    for (;;) {
      const result = predicate();
      if (result || Date.now() > deadline) return result;
      await sleep(20);
    }
  };

  const dispatchMouse = (element, types) => types.forEach((type) =>
    element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, view: window })));
  const hoverIn = (element) => dispatchMouse(element, ['pointerover', 'mouseover', 'mouseenter', 'mousemove']);
  const hoverOut = (element) => dispatchMouse(element, ['pointerout', 'mouseout', 'mouseleave']);

  const findByText = (root, regex) => [...root.querySelectorAll('span, div, button')]
    .reverse()
    .find((e) => regex.test(e.textContent.trim()));

  const click = (element) =>
    (element.closest('button, [role="button"], [role="menuitem"]') || element).click();

  const pressEscape = () => document.body.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, bubbles: true }));

  const getDialogs = () => [...document.querySelectorAll('[role="dialog"]')];

  const isBlocked = () => [...getDialogs(), ...document.querySelectorAll('[role="alert"]')]
    .some((e) => PATTERNS.blocked.test(e.textContent));

  const findScrollPane = () => {
    const list = document.querySelector(SELECTORS.messageList);
    return [...(list?.querySelectorAll('div') || [])].find((e) =>
      e.scrollHeight > e.clientHeight + 20 && /auto|scroll/.test(getComputedStyle(e).overflowY));
  };

  // ---------- messages ----------
  const getText = (row) => [...row.querySelectorAll('[dir="auto"]')]
    .filter((e) => !e.parentElement.closest('[dir="auto"]') && e.textContent.trim())
    .pop()?.textContent || '';

  const getKey = (row) => row.textContent + [...row.querySelectorAll('img, video, [role="slider"]')]
    .map((e) => e.getAttribute('src') || e.getAttribute('aria-valuemax'))
    .join();

  const getType = (row) => {
    if (row.querySelector('[role="slider"]')) return 'voice';
    const hasMedia = [...row.querySelectorAll('img, video')]
      .some((e) => e.tagName === 'VIDEO' || e.getBoundingClientRect().width > 48);
    if (hasMedia) return 'media';
    if (/https?:\/\/|www\./i.test(getText(row)) || row.querySelector('a[href^="http"]')) return 'link';
    return 'text';
  };

  const splitWords = (value) => (value || '')
    .toLowerCase()
    .split(',')
    .map((w) => w.trim())
    .filter(Boolean);

  const findTime = (root) => [...(root?.querySelectorAll('span, div') || [])]
    .find((e) => !e.children.length && e.textContent.length < 40 && /\d{1,2}:\d{2}/.test(e.textContent))
    ?.textContent.trim();

  const findMenuTime = (menuItem) => {
    for (let e = menuItem, depth = 0; e && depth < 7; depth++, e = e.parentElement) {
      const time = findTime(e);
      if (time) return time;
    }
    return '';
  };

  const findReaction = (row, group) => [...group.querySelectorAll('[role="button"]')].find((b) =>
    !row.contains(b) &&
    !b.closest('[aria-label="Message actions"]') &&
    !b.getAttribute('aria-label') &&
    /\p{Extended_Pictographic}/u.test(b.textContent));

  const findReactionDialog = () => getDialogs()
    .find((d) => PATTERNS.reactionsTitle.test(d.querySelector('h2')?.textContent || ''));

  const closeDialog = async (dialog) => {
    if (!dialog.isConnected) return;
    const closeButton = dialog.querySelector(SELECTORS.closeButton);
    if (closeButton) click(closeButton);
    else pressEscape();
    await waitFor(() => !dialog.isConnected, 800);
  };

  const dismissMenu = async () => {
    pressEscape();
    await sleep(100);
  };

  // ---------- runner ----------
  async function run(options, onCount) {
    const { account, type, emoji, dry, what } = options;
    const max = options.max ?? Infinity;
    const keep = options.keep ?? 0;
    const include = splitWords(options.include);
    const exclude = splitWords(options.exclude);
    const range = dateRange(options);
    const chatPath = location.pathname;

    const pane = findScrollPane();
    if (!pane) {
      log('Chat not found. Open a conversation and wait for it to load.');
      return;
    }

    const processed = new WeakMap();
    const kept = new Set();
    const counts = { messages: 0, reactions: 0 };
    let pause = options.pause ?? DEFAULT_PAUSE;
    let failures = 0;
    let backoffs = 0;
    let tooOld = 0;
    let idle = 0;

    // stops when user switches chats
    const isActive = () => !state.stopRequested && location.pathname === chatPath;
    const getRows = () => [...pane.querySelectorAll(SELECTORS.message)];
    const countByKey = (key) => getRows().filter((r) => getKey(r) === key).length;
    const isProcessed = (row) => processed.get(row) === row.textContent;
    const isVisible = (row) => {
      const a = row.getBoundingClientRect();
      const b = pane.getBoundingClientRect();
      return a.bottom > b.top && a.top < b.bottom;
    };

    const matchesFilters = (row) => {
      const text = getText(row).toLowerCase();
      if (include.length && !include.some((w) => text.includes(w))) return false;
      if (exclude.some((w) => text.includes(w))) return false;
      return type === 'all' || getType(row) === type;
    };

    const isTheirs = (sender, target) => {
      if (sender) return !sender.endsWith(account);
      const box = target.getBoundingClientRect();
      const area = pane.getBoundingClientRect();
      return box.width > 0 && box.left - area.left < area.right - box.right;
    };

    const scrollUp = async () => {
      const { scrollTop, scrollHeight } = pane;
      pane.scrollBy(0, -pane.clientHeight * 0.7);
      await sleep(400);
      const moved = pane.scrollTop !== scrollTop || pane.scrollHeight !== scrollHeight;
      idle = moved ? 0 : idle + 1;
    };

    const readDate = async (target, getMore) => {
      hoverIn(target);
      const more = await waitFor(getMore, 500);
      if (!more) return undefined;
      click(more);
      const time = await waitFor(() =>
        findTime([...document.querySelectorAll('[role="menu"], [role="dialog"]')].pop()));
      const date = time ? parseDate(time) : null;
      pressEscape();
      await sleep(150);
      return date;
    };

    const removeReaction = async (row, group, target, getMore) => {
      if (what === 'messages') return;
      const badge = findReaction(row, group);
      if (!badge || (emoji && !badge.textContent.includes(emoji))) return;

      if (range.active) {
        const date = await readDate(target, getMore);
        if (date === null) log('Unknown message date, keeping the reaction.');
        if (!date || range.excludes(date)) return;
      }

      click(badge);
      const dialog = await waitFor(findReactionDialog, 2500);
      if (!dialog) {
        pressEscape();
        return;
      }

      const own = await waitFor(() => [...dialog.querySelectorAll('[role="button"]')]
        .find((b) => PATTERNS.removeReaction.test(b.textContent)));
      if (own && isActive()) {
        const text = getText(row);
        if (!dry) click(own);
        counts.reactions++;
        log(`${dry ? '[dry run] Would remove reaction on:' : 'Removed reaction on:'} ${text || '(no text)'}`);
        if (!dry) {
          backup.push(`reaction removed\t${text}`);
          await jitter(pause);
        }
      }
      await closeDialog(dialog);
    };

    const handleFailure = async (row) => {
      const explicit = isBlocked();
      pressEscape();
      processed.delete(row); // retry
      if (++failures < 2 && !explicit) {
        await sleep(5000);
        return;
      }
      const minutes = BACKOFF_MINUTES[Math.min(backoffs++, BACKOFF_MINUTES.length - 1)];
      pause = Math.min(Math.max(pause * 2, 1000), 15000);
      log(`Instagram seems to be blocking. Waiting ${minutes} min, then pausing ${pause} ms between messages.`);
      for (let i = 0; i < minutes * 60 && isActive(); i++) await sleep(1000);
      failures = 0;
    };

    const unsendMessage = async (row, target, getMore) => {
      if (what === 'reactions') return;
      const key = getKey(row);
      if (kept.has(key)) return;

      hoverIn(target);
      let more = await waitFor(getMore, 300);
      if (!more) {
        hoverIn(target);
        more = await waitFor(getMore, 500);
      }
      if (!more?.getAttribute('aria-label')?.endsWith(account)) return;

      click(more);
      const unsend = await waitFor(() => findByText(document.body, PATTERNS.unsend));
      if (!unsend) {
        pressEscape();
        return;
      }

      const time = findMenuTime(unsend);
      if (range.active) {
        const date = parseDate(time);
        if (!date) log(`Unknown date "${time}", keeping the message.`);
        tooOld = date && range.start && date < range.start ? tooOld + 1 : 0;
        if (!date || range.excludes(date)) {
          await dismissMenu();
          return;
        }
      }

      if (kept.size < keep) {
        kept.add(key);
        await dismissMenu();
        return;
      }

      const label = `${time} ${getText(row) || `(${getType(row)})`}`.trim();
      if (dry) {
        counts.messages++;
        log(`[dry run] Would unsend: ${label}`);
        await dismissMenu();
        return;
      }

      const before = countByKey(key);
      click(unsend);
      const confirmButton = await waitFor(() => {
        const dialog = getDialogs().pop();
        const button = dialog && findByText(dialog, PATTERNS.unsend);
        return button !== unsend && button;
      }, 2000);
      if (!confirmButton || !isActive()) {
        pressEscape();
        return;
      }
      click(confirmButton);

      const gone = await waitFor(() => isBlocked() || countByKey(key) < before, 5000);
      await sleep(800); // blocked messages can reappear

      if (!gone || isBlocked() || countByKey(key) >= before) {
        await handleFailure(row);
        return;
      }

      counts.messages++;
      failures = 0;
      backoffs = 0;
      backup.push(`unsent\t${label}`);
      log(`Unsent ${counts.messages}: ${label}`);
      await jitter(pause);
    };

    const processRow = async (row) => {
      let target;
      try {
        processed.set(row, row.textContent);
        const group = row.closest('[role="group"]');
        if (!group || !matchesFilters(row)) return; // no group means system notice

        row.scrollIntoView({ block: 'nearest' });
        target = row.querySelector(SELECTORS.content) || row;
        const getMore = () => group.querySelector(SELECTORS.moreButton);
        const sender = getMore()?.getAttribute('aria-label');

        if (isTheirs(sender, target)) await removeReaction(row, group, target, getMore);
        else await unsendMessage(row, target, getMore);
      } catch (error) {
        log('Skipping a message:', error.message);
        pressEscape();
        await sleep(1000);
      } finally {
        if (target) hoverOut(target);
      }
    };

    while (isActive() && counts.messages + counts.reactions < max && idle < 25 && tooOld < 3) {
      onCount(counts.messages, counts.reactions);
      const row = getRows().reverse().find((r) => !isProcessed(r) && isVisible(r));
      if (row) {
        idle = 0;
        await processRow(row);
      } else {
        await scrollUp();
      }
    }

    onCount(counts.messages, counts.reactions);
    log(`Done. ${dry ? 'Would unsend' : 'Unsent'} ${counts.messages} messages, ${counts.reactions} reactions.`);
  }

  // ---------- ui ----------
  const STYLES = `
    .back { position: fixed; inset: 0; z-index: 2147483647; pointer-events: none;
      display: flex; align-items: center; justify-content: flex-start;
      background: linear-gradient(90deg, rgba(0,0,0,.65) 0, rgba(0,0,0,.45) 520px, transparent 720px);
      font: 14px -apple-system, "Segoe UI", Roboto, sans-serif; }
    .box { pointer-events: auto; width: 420px; max-width: 92vw; max-height: 92vh; overflow: auto;
      border-radius: 12px; background: var(--bg); color: var(--fg); box-shadow: 0 8px 32px rgba(0,0,0,.35); }
    h2 { margin: 0; padding: 12px; font-size: 16px; text-align: center; border-bottom: 1px solid var(--line); }
    .body { padding: 14px 16px; display: grid; gap: 9px; }
    label { display: grid; gap: 4px; font-weight: 600; min-width: 0; }
    label.check { display: flex; gap: 8px; align-items: center; }
    .two { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    input:not([type=checkbox]), select { min-width: 0; padding: 7px 10px; border-radius: 8px; font: inherit;
      border: 1px solid var(--line); background: var(--field); color: var(--fg); }
    .count { font-weight: 700; text-align: center; }
    pre { margin: 0; height: 100px; overflow: auto; white-space: pre-wrap; font-size: 12px;
      padding: 8px; border-radius: 8px; background: var(--field); }
    button { border: 0; border-top: 1px solid var(--line); background: none; color: var(--fg);
      padding: 11px; width: 100%; font: inherit; cursor: pointer; }
    button.main { color: #0095f6; font-weight: 700; }
    button.danger { color: #ed4956; font-weight: 700; }`;

  const THEMES = {
    dark: '--bg:#262626;--fg:#f5f5f5;--line:#3c3c3c;--field:#121212;color-scheme:dark',
    light: '--bg:#fff;--fg:#000;--line:#dbdbdb;--field:#fafafa',
  };

  const createElement = (tag, props = {}, ...children) => {
    const node = Object.assign(document.createElement(tag), props);
    node.append(...children);
    return node;
  };
  const input = (type, value = '', placeholder = '') => createElement('input', { type, value, placeholder });
  const select = (options) => createElement('select', {},
    ...options.map(([value, text]) => createElement('option', { value }, text)));
  const labeled = (name, node) => createElement('label', {}, name, node);
  const columns = (left, right) => createElement('div', { className: 'two' }, left, right);

  const loadSettings = () => {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    } catch {
      return {};
    }
  };

  const saveSettings = ({ account, pause }) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ account, pause }));
    } catch {
      // storage unavailable
    }
  };

  const createFields = () => {
    const saved = loadSettings();
    const detected = document.querySelector('[aria-label="Thread list"] h2')?.textContent.trim();
    return {
      account: input('text', detected || saved.account || ''),
      what: select([['messages', 'My messages'], ['reactions', 'My reactions'], ['both', 'Messages and reactions']]),
      type: select([['all', 'Any type'], ['text', 'Text only'], ['media', 'Photos, videos, posts'], ['voice', 'Voice messages'], ['link', 'Links']]),
      include: input('text', '', 'word, another word'),
      exclude: input('text', '', 'word, another word'),
      emoji: input('text', '', 'any'),
      keep: input('number', '', '0'),
      from: input('date'),
      to: input('date'),
      olderThan: input('number'),
      max: input('number', '', 'no limit'),
      pause: input('number', saved.pause || DEFAULT_PAUSE),
      dry: createElement('input', { type: 'checkbox', checked: true }),
    };
  };

  const readOptions = (fields) => {
    const number = ({ value }) => (value === '' ? undefined : Math.max(0, Number(value)));
    return {
      account: fields.account.value.trim(),
      what: fields.what.value,
      type: fields.type.value,
      include: fields.include.value,
      exclude: fields.exclude.value,
      emoji: fields.emoji.value.trim(),
      keep: number(fields.keep),
      from: fields.from.value,
      to: fields.to.value,
      olderThan: number(fields.olderThan),
      max: number(fields.max),
      pause: number(fields.pause),
      dry: fields.dry.checked,
    };
  };

  const downloadBackup = () => {
    if (!backup.length) {
      log('Nothing has been deleted yet.');
      return;
    }
    const url = URL.createObjectURL(new Blob([backup.join('\n')], { type: 'text/plain' }));
    createElement('a', { href: url, download: 'deleted-messages.txt' }).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const openPanel = () => {
    if (state.ui) return;

    const textColor = getComputedStyle(document.querySelector('h2, h1') || document.body).color;
    const isDark = (textColor.match(/\d+/g) || [0])[0] > 128;

    const host = createElement('div');
    const root = host.attachShadow({ mode: 'open' });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(STYLES);
    root.adoptedStyleSheets = [sheet];

    const fields = createFields();
    const counter = createElement('div', { className: 'count', textContent: '0 messages · 0 reactions' });
    const logBox = createElement('pre', { textContent: logLines.join('\n') });
    const startButton = createElement('button', { className: 'main' });
    const stopButton = createElement('button', { className: 'danger', textContent: 'Stop' });
    const backupButton = createElement('button', { textContent: 'Download backup of deleted items' });
    const closeButton = createElement('button', { textContent: 'Close' });

    let armed = false;
    const refresh = () => {
      armed = false;
      startButton.textContent = fields.dry.checked ? 'Test run (deletes nothing)' : 'Delete';
      startButton.className = fields.dry.checked ? 'main' : 'danger';
      startButton.hidden = state.running;
      stopButton.hidden = !state.running;
    };

    const updateCounter = (messages, reactions) => {
      if (state.ui) state.ui.counter.textContent = `${messages} messages · ${reactions} reactions`;
    };

    startButton.onclick = async () => {
      const options = readOptions(fields);
      if (!options.account) {
        log('Enter your username.');
        return;
      }
      if (!options.dry && !armed) {
        armed = true;
        startButton.textContent = 'Are you sure? This cannot be undone. Click again.';
        return;
      }

      saveSettings(options);
      state.running = true;
      state.stopRequested = false;
      logLines.length = 0;
      refresh();
      log('Starting…');
      try {
        await run(options, updateCounter);
      } catch (error) {
        log('Error:', error.message);
      }
      state.running = false;
      state.ui?.refresh();
    };

    stopButton.onclick = () => {
      state.stopRequested = true;
      log('Stopping…');
    };
    backupButton.onclick = downloadBackup;
    fields.dry.onchange = refresh;

    const box = createElement('div', { className: 'box' },
      createElement('h2', { textContent: 'DM Deleter' }),
      createElement('div', { className: 'body' },
        labeled('Your username', fields.account),
        columns(labeled('Delete', fields.what), labeled('Message type', fields.type)),
        labeled('Only if it contains', fields.include),
        labeled('Never if it contains', fields.exclude),
        columns(labeled('Only this reaction', fields.emoji), labeled('Keep my newest', fields.keep)),
        columns(labeled('From', fields.from), labeled('To', fields.to)),
        columns(labeled('Older than (days)', fields.olderThan), labeled('Max items', fields.max)),
        labeled('Pause between deletions (ms)', fields.pause),
        createElement('label', { className: 'check' }, fields.dry, 'Test run'),
        counter,
        logBox),
      startButton, stopButton, backupButton, closeButton);
    box.style.cssText = isDark ? THEMES.dark : THEMES.light;

    const backdrop = createElement('div', { className: 'back' }, box);
    ['keydown', 'keyup', 'keypress'].forEach((type) =>
      backdrop.addEventListener(type, (e) => e.stopPropagation()));
    root.append(backdrop);
    document.body.append(host);

    // left gap matches top gap
    const alignBox = () => { backdrop.style.paddingLeft = `${box.offsetTop}px`; };
    const observer = window.ResizeObserver && new ResizeObserver(alignBox);
    observer?.observe(box);
    observer?.observe(backdrop);
    alignBox();

    // a run keeps going after close
    closeButton.onclick = () => {
      observer?.disconnect();
      host.remove();
      state.ui = null;
    };

    state.ui = { log: logBox, counter, refresh };
    refresh();
  };

  // ---------- launcher ----------
  const LAUNCHER_STYLE = 'background:rgba(128,128,128,.2);color:inherit;border:0;border-radius:8px;' +
    'height:32px;padding:0 16px;margin-right:8px;font:600 14px/18px -apple-system,BlinkMacSystemFont,' +
    '"Segoe UI",Roboto,Helvetica,Arial,sans-serif;cursor:pointer;white-space:nowrap;flex-shrink:0;align-self:center';
  const FLOATING_STYLE = ';position:fixed;top:12px;right:12px;z-index:2147483646';

  const addLauncher = () => {
    const existing = document.getElementById(BUTTON_ID);
    if (!location.pathname.startsWith('/direct/')) {
      existing?.remove();
      return;
    }

    const anchor =
      document.querySelector('svg[aria-label="Conversation information"]')?.closest('[role="button"]') ||
      [...document.querySelectorAll('[data-pagelet^="IGDInboxHeader"] [role="button"]')].pop();
    if (existing && (existing.dataset.floating !== '1' || !anchor)) return;
    existing?.remove();

    const button = createElement('button', { id: BUTTON_ID, type: 'button', textContent: 'Open Deleter' });
    button.style.cssText = LAUNCHER_STYLE;
    button.onmouseenter = () => { button.style.background = 'rgba(128,128,128,.32)'; };
    button.onmouseleave = () => { button.style.background = 'rgba(128,128,128,.2)'; };
    button.onclick = openPanel;

    if (anchor) {
      anchor.before(button);
      return;
    }
    button.dataset.floating = '1';
    button.style.cssText += FLOATING_STYLE;
    document.body.append(button);
  };

  new MutationObserver(addLauncher).observe(document.documentElement, { childList: true, subtree: true });
  addLauncher();
  console.log('[Deleter] DM Deleter 2.0 loaded');
})();
