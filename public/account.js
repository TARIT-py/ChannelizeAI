const params = new URLSearchParams(location.search);
const modes = {
  login: ['Sign in', 'Sign In'],
  register: ['Create an account', 'Register'],
  recover: ['Recover your account', 'Send Recovery Email'],
  password: ['Set a new password', 'Update Password'],
};
const action = Object.hasOwn(modes, params.get('mode')) ? params.get('mode') : 'login';
const form = document.getElementById('account-form');
const submit = document.getElementById('account-submit');
const status = document.getElementById('account-feedback');
const email = form.elements.email;
const password = form.elements.password;
document.getElementById('account-heading').textContent = modes[action][0];
document.title = `${modes[action][0]} · ChannelizeAI`;
submit.textContent = modes[action][1];
document.querySelector(`[data-account-mode="${action}"]`)?.setAttribute('aria-current', 'page');
if (action === 'password') {
  email.disabled = true;
  document.getElementById('account-email-field').hidden = true;
}
if (action === 'recover') {
  password.disabled = true;
  document.getElementById('account-password-field').hidden = true;
}
if (action === 'password' || action === 'register') {
  password.minLength = 12;
  password.autocomplete = 'new-password';
}
if (params.has('error')) status.textContent = 'That link is invalid or expired. Request a new link and open it in this browser.';

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  status.dataset.error = 'false';
  status.textContent = 'Working…';
  try {
    const response = await fetch('/auth/' + action, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Object.fromEntries(new FormData(form))),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    if (result.ok) location.replace('/');
    else status.textContent = result.message;
    if (action !== 'login') password.value = '';
  } catch (error) {
    status.dataset.error = 'true';
    status.textContent = error instanceof TypeError ? 'Could not reach the account service. Try again.' : error.message;
  } finally {
    submit.disabled = false;
  }
});
