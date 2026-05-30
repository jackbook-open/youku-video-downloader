function fillPassword(password) {
  if (!password) return false;
  const passwordSelectors = [
    '#kui_layer_password-layer_passwordInput',
    'input[type="password"]',
    'input[placeholder*="密码"]',
    'input[placeholder*="口令"]',
    'input[placeholder*="password"]',
    '.password-input input',
    '.password-modal input',
    '[class*="password"] input',
    '[class*="pwd"] input'
  ];

  for (const selector of passwordSelectors) {
    const inputs = document.querySelectorAll(selector);
    for (const input of inputs) {
      if (input.offsetParent === null) continue;

      const nativeInputValueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype, 'value'
      ).set;
      nativeInputValueSetter.call(input, password);

      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true }));

      const confirmSelectors = [
        'button[class*="confirm"]',
        'button[class*="submit"]',
        'button[class*="sure"]',
        'button[class*="ok"]',
        'a[class*="confirm"]',
        'input[type="submit"]',
        '.kui-passwordlayer-password-option .preLayer-button',
        '.password-modal button',
        '[class*="password"] .preLayer-button',
        '[class*="password"] button'
      ];

      setTimeout(() => {
        for (const btnSelector of confirmSelectors) {
          const btns = document.querySelectorAll(btnSelector);
          for (const btn of btns) {
            if (btn.offsetParent !== null) {
              btn.click();
              return;
            }
          }
        }
      }, 300);

      return true;
    }
  }
  return false;
}

function extractVideoInfo() {
  const titleSelectors = [
    'h1[class*="title"]',
    '.video-title',
    'h1.title',
    '[class*="video-title"]',
    '[class*="VideoTitle"]',
    '#videoTitle',
    'meta[property="og:title"]'
  ];

  let title = '';
  for (const sel of titleSelectors) {
    const el = document.querySelector(sel);
    if (el) {
      title = el.getAttribute('content') || el.textContent.trim();
      if (title) break;
    }
  }

  return { title: title || document.title };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'getVideoInfo') {
    const info = extractVideoInfo();
    sendResponse(info);
    return true;
  }

  if (message.type === 'fillPassword') {
    const result = fillPassword(message.password);
    sendResponse({ success: result });
    return true;
  }
});
