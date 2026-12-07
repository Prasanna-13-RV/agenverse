const form = document.querySelector('#login-form');
form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const message = document.querySelector('#login-message');
  const button = form.querySelector('button');
  button.disabled = true;
  try {
    const response = await fetch('/api/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: document.querySelector('#login-code').value }),
    });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || 'Unable to unlock the office.');
    location.assign('/');
  } catch (error) {
    message.textContent = error.message;
    button.disabled = false;
  }
});
