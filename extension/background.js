// Runs lw's commands, relayed by the claudebrowser native host. The toolbar button connects and disconnects the host.
// It never touches login pages, so the password manager's fields, dropdowns and autofilled values stay out of reach.
let port = null;

const isWeb = url => /^https?:\/\//i.test(url ?? '');

// Only web pages: extension pages (the password manager's vault), about: pages and local files are invisible to lw.
const allTabs = async () =>
  (await browser.tabs.query({})).filter(tab => isWeb(tab.url)).sort((a, b) => a.windowId - b.windowId || a.index - b.index);

const resolveTab = async (selector = '') => {
  const found = (await allTabs()).filter(tab => (/^\d+$/.test(selector) ? tab.id === Number(selector) : tab.url.includes(selector)));
  if (found.length !== 1) throw new Error(`${found.length} tabs match "${selector}"; run: lw tabs`);
  return found[0];
};

const webUrl = url => {
  if (!isWeb(url)) throw new Error('lw only opens http(s) URLs');
  return url;
};

const matches = filter => line => line.toLowerCase().includes(filter.toLowerCase());

// Resolves when the tab that start() creates or navigates finishes loading. Listens first, since a fast page
// can complete before start() returns the tab.
const untilLoaded = start =>
  new Promise((resolve, reject) => {
    let tabId;
    const completed = new Map();
    const finish = (error, tab) => {
      clearTimeout(timer);
      browser.tabs.onUpdated.removeListener(listener);
      error ? reject(error) : resolve(tab);
    };
    const listener = (id, change, tab) => {
      if (change.status !== 'complete' || tab.url === 'about:blank') return;
      id === tabId ? finish(null, tab) : completed.set(id, tab);
    };
    const timer = setTimeout(() => finish(new Error('page did not finish loading within 30s')), 30000);
    browser.tabs.onUpdated.addListener(listener, { properties: ['status'] });
    start().then(tab => {
      tabId = tab.id;
      if (completed.has(tabId)) finish(null, completed.get(tabId));
    }, finish);
  });

// Fields a password manager fills or offers to fill, in this document and its same-origin frames. Cross-origin
// frames are out of reach for lw's scripts anyway.
const loginGuard = `(() => {
  const fields = 'input[type=password i], [autocomplete~="current-password" i], [autocomplete~="new-password" i], [autocomplete~="one-time-code" i], [autocomplete~="username" i], [autocomplete*="cc-" i]';
  const sensitive = document => document.querySelector(fields) !== null || [...document.querySelectorAll('iframe, frame')].some(frame => {
    try { return frame.contentDocument !== null && sensitive(frame.contentDocument); } catch { return false; }
  });
  if (sensitive(document)) throw new Error('login page: it has password, username, one-time-code or payment fields, so lw will not touch it. Ask the user to do this step.');
})()`;

// Every page script runs behind the guard. Scripts that return page data check again afterwards, so a field that
// appears mid-command still withholds the data; actions return no data, so a login form they reveal stops the next
// command instead. Content scripts see the DOM but not page globals, so pages can't tamper with them.
const run = async (tab, expression, { returnsPageData = true } = {}) => {
  try {
    const [value] = await browser.tabs.executeScript(tab.id, {
      code: `(async () => { ${loginGuard}; const value = await (${expression}); ${returnsPageData ? loginGuard : ''}; return typeof value === 'string' ? value : JSON.stringify(value); })()`,
    });
    return value ?? '';
  } catch (error) {
    throw /host permission/i.test(error?.message) ? new Error('lw may not access this site: a browser policy blocks it') : error;
  }
};

const snapshot = `(() => {
  document.querySelectorAll('[data-lw]').forEach(element => element.removeAttribute('data-lw'));
  const selector = 'a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=""],[contenteditable=true],[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[role=combobox],[role=textbox]';
  const visible = element => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== 'hidden';
  };
  const label = element =>
    (element.getAttribute('aria-label') || element.labels?.[0]?.innerText || element.innerText || element.placeholder || element.title || element.getAttribute('alt') || element.name || element.getAttribute('href') || '')
      .trim().replace(/\\s+/g, ' ').slice(0, 80);
  return [...document.querySelectorAll(selector)].filter(visible).map((element, index) => {
    element.setAttribute('data-lw', index);
    const kind = element.getAttribute('role') || (element.tagName === 'INPUT' ? element.type : '');
    const shown = element.type === 'password' ? '•••' : String(element.value).slice(0, 40);
    const value = element.value && element.tagName !== 'BUTTON' ? ' = ' + JSON.stringify(shown) : '';
    const state = [element.disabled && 'disabled', element.checked && 'checked'].filter(Boolean).map(flag => ' (' + flag + ')').join('');
    return '[' + index + '] ' + element.tagName.toLowerCase() + (kind ? ':' + kind : '') + ' "' + label(element) + '"' + value + state;
  });
})()`;

// Text, or a property or attribute, of up to 200 matches, waiting up to 10s for the first one to appear.
const query = (css, attribute) => `new Promise(resolve => {
  const started = Date.now();
  const read = element => {
    if (element.type === 'password') return '•••';
    if (${attribute === undefined}) return element.innerText;
    const property = element[${JSON.stringify(attribute)}];
    return ['string', 'number', 'boolean'].includes(typeof property) ? String(property) : element.getAttribute(${JSON.stringify(attribute)}) ?? '';
  };
  const poll = () => {
    const found = [...document.querySelectorAll(${JSON.stringify(css)})];
    if (found.length === 0 && Date.now() - started < 10000) return setTimeout(poll, 200);
    resolve(found.slice(0, 200).map(element => read(element).trim().replace(/\\s+/g, ' ')));
  };
  poll();
})`;

const element = reference => `(() => {
  const element = document.querySelector('[data-lw="${Number(reference)}"]');
  if (!element) throw new Error('no element [${Number(reference)}]; run lw snap again');
  element.scrollIntoView({ block: 'center' });
  return element;
})()`;

// Synthetic events: pages see isTrusted false, so the default actions are done by hand (click(), requestSubmit()).
const click = reference => `(() => {
  const element = ${element(reference)};
  const fire = (Event, type) => element.dispatchEvent(new Event(type, { bubbles: true, cancelable: true, composed: true }));
  fire(PointerEvent, 'pointerdown');
  fire(MouseEvent, 'mousedown');
  element.focus();
  fire(PointerEvent, 'pointerup');
  fire(MouseEvent, 'mouseup');
  element.click();
  return 'clicked';
})()`;

// insertText goes through the browser's editing path, so frameworks that track input (React) see the change.
const fill = (reference, text) => `(() => {
  const element = ${element(reference)};
  element.focus();
  element.isContentEditable ? getSelection().selectAllChildren(element) : element.select?.();
  if (!document.execCommand('insertText', false, ${JSON.stringify(text)})) {
    element.value = ${JSON.stringify(text)};
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  }
  return 'typed';
})()`;

const press = key => `(() => {
  const element = document.activeElement ?? document.body;
  const options = { key: ${JSON.stringify(key)}, bubbles: true, cancelable: true, composed: true };
  const proceed = element.dispatchEvent(new KeyboardEvent('keydown', options));
  if (proceed && options.key === 'Enter' && element.tagName === 'INPUT' && element.form) element.form.requestSubmit();
  element.dispatchEvent(new KeyboardEvent('keyup', options));
  return 'pressed';
})()`;

const act = (tab, expression) => run(tab, expression, { returnsPageData: false });

const commands = {
  tabs: async ([filter = '']) =>
    (await allTabs())
      .map(tab => `${tab.id} ${tab.url} ${tab.title}`)
      .filter(matches(filter))
      .join('\n'),
  open: async ([url]) => String((await untilLoaded(() => browser.tabs.create({ url: webUrl(url), active: false }))).id),
  go: async ([selector, url]) => {
    const { id } = await resolveTab(selector);
    return (await untilLoaded(() => browser.tabs.update(id, { url: webUrl(url) }))).url;
  },
  close: async ([selector]) => {
    await browser.tabs.remove((await resolveTab(selector)).id);
    return 'closed';
  },
  snap: async ([selector, filter = '']) => {
    const tab = await resolveTab(selector);
    return [tab.title, tab.url, ...JSON.parse(await run(tab, snapshot)).filter(matches(filter))].join('\n');
  },
  text: async ([selector, css = 'body']) =>
    run(await resolveTab(selector), `document.querySelector(${JSON.stringify(css)})?.innerText ?? ${JSON.stringify(`no element matches ${css}`)}`),
  query: async ([selector, css = '', attribute]) => {
    const found = JSON.parse(await run(await resolveTab(selector), query(css, attribute)));
    return found.length ? found.join('\n') : `no element matches ${css}`;
  },
  click: async ([selector, reference]) => act(await resolveTab(selector), click(reference)),
  type: async ([selector, reference, text = '']) => act(await resolveTab(selector), fill(reference, text)),
  key: async ([selector, key]) => act(await resolveTab(selector), press(key)),
  shot: async ([selector]) => {
    const tab = await resolveTab(selector);
    // Checked through a page script, so the login guard and host policy apply to screenshots too.
    await run(tab, "''");
    return (await browser.tabs.captureTab(tab.id)).split(',')[1];
  },
};

const handle = async ({ id, command, args = [] }) => {
  try {
    if (!commands[command]) throw new Error(`unknown command ${command}`);
    return { id, result: await commands[command](args) };
  } catch (error) {
    return { id, error: error?.message ?? String(error) };
  }
};

const show = () => {
  browser.browserAction.setBadgeText({ text: port ? 'on' : '' });
  browser.browserAction.setTitle({ title: port ? 'claudebrowser: Claude can drive this browser. Click to stop.' : 'claudebrowser: off. Click to let Claude drive this browser.' });
};

const connect = () => {
  port = browser.runtime.connectNative('claudebrowser');
  port.onMessage.addListener(async message => port?.postMessage(await handle(message)));
  port.onDisconnect.addListener(() => {
    port = null;
    show();
  });
  show();
};

browser.browserAction.onClicked.addListener(() => {
  if (!port) return connect();
  port.disconnect();
  port = null;
  show();
});

connect();
