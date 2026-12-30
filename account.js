// Load Google only on request. A blocked script never stops the translator.
function loadGoogle(doc) {
  const api = () => doc.defaultView.google?.accounts?.id;
  if (api()) return Promise.resolve(api());
  return new Promise((resolve, reject) => {
    const script = doc.createElement('script');
    const timer = setTimeout(failed, 15000);
    function failed() {
      clearTimeout(timer);
      script.remove();
      reject(new Error('Sign-in unavailable'));
    }
    script.async = true;
    script.src = 'https://accounts.google.com/gsi/client';
    script.referrerPolicy = 'strict-origin-when-cross-origin';
    script.onerror = failed;
    script.onload = () => {
      clearTimeout(timer);
      if (api()) resolve(api());
      else failed();
    };
    doc.head.append(script);
  });
}

export function setupAccount(doc, load = loadGoogle) {
  const $ = id => doc.getElementById(id);
  const button = $('account');
  const clientId = button?.dataset.clientId;
  if (!clientId || !/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(clientId)) return;
  const dialog = $('account-dialog');
  const target = $('google-button');
  const t = (en, si) => doc.documentElement.lang === 'si' ? si : en;
  const nonce = crypto.randomUUID();
  let profile, timer, api, pending, attempt = 0;

  function status(message = '', retry = false) {
    $('signin-status').textContent = message;
    $('signin-retry').hidden = !retry;
  }

  function display(person) {
    clearTimeout(timer);
    profile = person;
    $('account-label').hidden = !!person;
    $('account-name').hidden = !person;
    $('account-name').textContent = person?.name || person?.email || '';
    $('profile-name').textContent = person?.name || '';
    $('profile-email').textContent = person?.email || '';
    $('signin-title').hidden = $('signin-view').hidden = !!person;
    $('profile-title').hidden = $('profile-view').hidden = !person;
    target.replaceChildren();
    status();
    if (person) expire();
  }

  function signOut() {
    ++attempt;
    dialog.close();
    display(null);
    api?.disableAutoSelect();
  }

  function expire() {
    if (!profile) return;
    const remaining = profile.expires - Date.now();
    if (remaining <= 0) return signOut();
    clearTimeout(timer);
    timer = setTimeout(expire, Math.min(remaining, 2147483647));
  }

  async function receive({credential}) {
    if (!dialog.open || profile || !target.childElementCount) return;
    const id = ++attempt;
    target.replaceChildren();
    status(t('Checking your account…', 'ගිණුම පරීක්ෂා කරමින්…'));
    try {
      const {googleProfile} = await import('./verify.js');
      const person = await googleProfile(credential, clientId, nonce);
      if (id !== attempt || !dialog.open) return;
      display(person);
      dialog.close();
    } catch {
      if (id === attempt && dialog.open) status(t(
        'We couldn’t verify your account. Try again or continue as a guest.',
        'ගිණුම තහවුරු කළ නොහැක. නැවත උත්සාහ කරන්න හෝ පිවිසීමකින් තොරව ඉදිරියට යන්න.'), true);
    }
  }

  async function signIn() {
    const id = ++attempt;
    status(t('Loading Google sign-in…', 'Google පිවිසුම සූදානම් කරමින්…'));
    try {
      pending ??= load(doc);
      const google = await pending;
      if (id !== attempt || !dialog.open) return;
      if (!api) {
        google.initialize({client_id: clientId, nonce, callback: receive, auto_select: false});
        api = google;
      }
      status();
      api.renderButton(target, {
        type: 'standard', theme: 'outline', size: 'large', shape: 'pill',
        text: 'signin_with', locale: doc.documentElement.lang,
        width: Math.min(320, target.clientWidth || 240),
      });
    } catch {
      pending = null;
      if (id === attempt && dialog.open) status(t(
        'Google sign-in couldn’t load. Check your connection or continue as a guest.',
        'Google පිවිසුම සූදානම් කළ නොහැක. අන්තර්ජාල සම්බන්ධතාව පරීක්ෂා කරන්න හෝ පිවිසීමකින් තොරව ඉදිරියට යන්න.'), true);
    }
  }

  button.hidden = false;
  button.onclick = () => {
    expire();
    dialog.showModal();
    if (!profile) return signIn();
  };
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    ++attempt;
    target.replaceChildren();
    status();
  });
  $('signout').onclick = signOut;
  $('signin-retry').onclick = signIn;
  doc.addEventListener('visibilitychange', expire);
  doc.defaultView.addEventListener('pageshow', expire);
}

if (typeof document !== 'undefined') setupAccount(document);
