(function () {
  // Static text and <html lang> follow the path's locale (#1480).
  document.documentElement.lang = payLocale();
  document.title = payT('page_title');
  document.getElementById('page-title').textContent = payT('title_membership');
  document.getElementById('consent-label').textContent = payT('consent_checkbox');
  document.getElementById('pay-button').textContent = payT('pay_button');

  var EXPIRED_MSG = payT('expired');

  var errorEl = document.getElementById('error');
  var checkoutEl = document.getElementById('checkout');
  var gymLogoEl = document.getElementById('gym-logo');
  var gymNameEl = document.getElementById('gym-name');
  var memberNameEl = document.getElementById('member-name');
  var pageTitleEl = document.getElementById('page-title');
  var amountRowEl = document.getElementById('amount-row');
  var amountEl = document.getElementById('amount');
  var currencyEl = document.getElementById('currency');
  var consentTextEl = document.getElementById('consent-text');
  var consentEl = document.getElementById('consent');
  var formEl = document.getElementById('payment-form');
  var cardInputEl = document.getElementById('card-input');
  var cardErrorEl = document.getElementById('card-error');
  var payButtonEl = document.getElementById('pay-button');

  var paymentId = null;
  var okUrl = '';
  var koUrl = '';
  var cardInput = null;
  var iframeReady = false;

  function showError(message) {
    checkoutEl.hidden = true;
    errorEl.hidden = false;
    errorEl.textContent = message;
  }

  function redirect(url) {
    if (url) {
      window.location.href = url;
      return;
    }
    window.location.href = payLocale() === PAY_FALLBACK_LOCALE ? '/error.html' : '/' + payLocale() + '/error.html';
  }

  // #489 stage 4: paint the gym's theme colors onto the CSS variables
  // style.css defines. Missing/legacy fields just leave that variable at its
  // stylesheet default, so an old theme (or no theme) renders unchanged.
  function applyThemeColors(colors) {
    if (!colors) return;
    var el = document.documentElement;
    var map = {
      '--bg': colors.pageBackground,
      '--card': colors.cardBackground,
      '--card-border': colors.cardBorder,
      '--text': colors.textColor,
      '--muted': colors.mutedTextColor,
      '--accent': colors.primaryButton,
      '--accent-text': colors.primaryButtonText,
      '--danger': colors.statusError,
      '--border': colors.separatorColor,
      '--input-border': colors.inputBorderColor,
      '--input-bg': colors.inputBackgroundColor,
    };
    for (var name in map) {
      if (map[name]) el.style.setProperty(name, map[name]);
    }
  }

  async function loadToken() {
    var token = getQueryParam('token');
    if (!token) {
      showError(EXPIRED_MSG);
      return;
    }

    var response;
    try {
      response = await fetch('/payment-page/token/' + encodeURIComponent(token));
    } catch (err) {
      showError(EXPIRED_MSG);
      return;
    }

    if (!response.ok) {
      showError(EXPIRED_MSG);
      return;
    }

    var data = await response.json();
    if (!data.paymentId) {
      showError(EXPIRED_MSG);
      return;
    }

    paymentId = data.paymentId;
    okUrl = data.okUrl || '';
    koUrl = data.koUrl || '';

    // #788: the same page either charges a membership fee or verifies a card
    // for nothing, and the server says which — see `purpose` in
    // GET /payment-page/token/:token. A verification shows no amount, because
    // none is taken.
    //
    // #1121 stage 2 adds a third: a one-off product purchase. It shows an
    // amount like a fee, but the consent sentence must not promise a recurring
    // charge "until you cancel your membership" — that is a different
    // authorisation, and the member is buying one locker.
    var isCardUpdate = data.purpose === 'card_update';
    var isPurchase = data.purpose === 'product_purchase';
    var gym = data.gymName || payT('gym_fallback');

    applyThemeColors(data.themeColors);

    if (data.logoUrl) {
      gymLogoEl.src = data.logoUrl;
      gymLogoEl.alt = data.gymName || '';
      gymLogoEl.hidden = false;
    } else {
      gymLogoEl.hidden = true;
    }
    // #2094/#2881 — the tab icon is the one the Admin and Members apps show: the
    // gym's logo symbol when it has one, else its logo (`iconUrl`, decided by the
    // API). An icon that fails to load keeps the default.
    var iconSource = data.iconUrl || data.logoUrl;
    if (iconSource) {
      var iconUrl = null;
      try {
        var parsedIcon = new URL(iconSource, window.location.href);
        if (parsedIcon.protocol === 'https:' || parsedIcon.protocol === 'http:') iconUrl = parsedIcon.href;
      } catch (e) { iconUrl = null; }
      var iconProbe = new Image();
      iconProbe.onload = function () {
        var icon = document.querySelector('link[rel~="icon"]');
        if (!icon) {
          icon = document.createElement('link');
          icon.rel = 'icon';
          document.head.appendChild(icon);
        }
        icon.removeAttribute('type');
        icon.href = iconUrl;
      };
      if (iconUrl) iconProbe.src = iconUrl;
    }
    // The name renders next to the logo unless the logo already contains it.
    gymNameEl.hidden = !!(data.logoUrl && data.logoContainsGymName);
    gymNameEl.textContent = data.gymName || '';
    memberNameEl.textContent = data.memberName || '';
    currencyEl.textContent = '';

    if (isCardUpdate) {
      pageTitleEl.textContent = payT('title_card_update');
      amountRowEl.hidden = true;
      payButtonEl.textContent = payT('save_card_button');
      consentTextEl.textContent = cardUpdateConsent(gym, data.billingInterval);
    } else if (isPurchase) {
      amountRowEl.hidden = false;
      amountEl.textContent = formatAmount(data.amount, data.currency);
      consentTextEl.textContent = payT('consent_purchase', {
        gym: gym,
        amount: formatAmount(data.amount, data.currency),
        item: data.itemName ? payT('consent_purchase_item', { item: data.itemName }) : '',
      });
    } else {
      amountRowEl.hidden = false;
      amountEl.textContent = formatAmount(data.amount, data.currency);
      // #4426: the amount is this payment's own (a prorated first month, say), so
      // it is never worded as what recurs, nor given a frequency.
      consentTextEl.textContent = payT('consent_membership', {
        gym: gym,
        amount: formatAmount(data.amount, data.currency),
      });
    }

    checkoutEl.hidden = false;
  }

  function enableIframe() {
    if (iframeReady || !paymentId || typeof monei === 'undefined') return;
    iframeReady = true;
    cardInputEl.classList.remove('is-disabled');

    cardInput = monei.CardInput({
      paymentId: paymentId,
      language: payLocale(),
      onChange: function (event) {
        if (event.isTouched && event.error) {
          cardInputEl.classList.add('is-invalid');
          cardErrorEl.textContent = event.error;
        } else {
          cardInputEl.classList.remove('is-invalid');
          cardErrorEl.textContent = '';
        }
      },
    });
    cardInput.render(cardInputEl);
    payButtonEl.disabled = false;
  }

  consentEl.addEventListener('change', function () {
    if (consentEl.checked) enableIframe();
  });

  // #2087: asks the API to settle the payment from MONEI's answer. Resolves
  // to the API's status (`completed`, `failed`, `expired`, `pending`) or null
  // when it could not be reached in time — never throws, so a slow or failed
  // confirmation can delay the redirect by at most CONFIRM_TIMEOUT_MS and
  // never block it. The webhook remains the fallback either way.
  var CONFIRM_TIMEOUT_MS = 8000;
  async function confirmWithApi(id) {
    var controller = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = controller ? setTimeout(function () { controller.abort(); }, CONFIRM_TIMEOUT_MS) : null;
    try {
      var response = await fetch('/payment-page/payments/' + encodeURIComponent(id) + '/confirm', {
        method: 'POST',
        signal: controller ? controller.signal : undefined,
      });
      if (!response.ok) return null;
      var body = await response.json();
      return body && typeof body.status === 'string' ? body.status : null;
    } catch (err) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  formEl.addEventListener('submit', async function (event) {
    event.preventDefault();
    if (!consentEl.checked || !cardInput || !paymentId) return;

    payButtonEl.disabled = true;
    cardErrorEl.textContent = '';

    try {
      var submitted = await cardInput.submit();
      if (submitted.error) {
        cardInputEl.classList.add('is-invalid');
        cardErrorEl.textContent = submitted.error;
        payButtonEl.disabled = false;
        return;
      }

      var result = await monei.confirmPayment({
        paymentId: paymentId,
        paymentToken: submitted.token,
      });

      if (result.nextAction && result.nextAction.redirectUrl) {
        window.location.href = result.nextAction.redirectUrl;
        return;
      }

      // #2087: tell the API the payment has finished, so it settles it from
      // MONEI's own answer now rather than waiting for the webhook. The API
      // never takes our word for the outcome — it reads the payment back from
      // MONEI — so its answer decides where to go when it has one, and
      // MONEI's result here is the fallback when it has none.
      var confirmed = await confirmWithApi(paymentId);
      if (confirmed === 'completed') {
        redirect(okUrl);
      } else if (confirmed === 'failed' || confirmed === 'expired') {
        redirect(koUrl);
      } else if (result.status === 'SUCCEEDED') {
        redirect(okUrl);
      } else {
        redirect(koUrl);
      }
    } catch (err) {
      cardErrorEl.textContent = err && err.message ? err.message : payT('payment_failed');
      payButtonEl.disabled = false;
    }
  });

  loadToken();
})();
