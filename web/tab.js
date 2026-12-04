const form = document.getElementById("guest-form");
const nameField = document.getElementById("guest-name");
const emailField = document.getElementById("guest-email");
const submit = document.getElementById("guest-submit");
const status = document.getElementById("guest-status");
const confirmation = document.getElementById("guest-confirmation");
const confirmationTitle = document.getElementById("guest-confirmation-title");
const next = document.getElementById("guest-next");

function newId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),
    value => value.toString(16).padStart(2, "0")).join("");
}

let id = newId();
let saving = false;

function showError(message) {
  status.textContent = message;
  status.hidden = !message;
}

function setSaving(value) {
  saving = value;
  submit.disabled = value;
  nameField.readOnly = value;
  emailField.readOnly = value;
  form.setAttribute("aria-busy", String(value));
  submit.textContent = value ? "Registering…" : "Register";
}

form.addEventListener("submit", async event => {
  event.preventDefault();
  if (saving || form.hidden) return;
  showError("");
  const name = nameField.value.trim();
  const email = emailField.value.trim();
  if (!name) {
    showError("Enter your name.");
    nameField.focus();
    return;
  }
  setSaving(true);
  try {
    const response = await fetch("/api/guests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, name, email }),
    });
    const result = await response.json();
    // The same ID can already be attached if a successful request was retried.
    if (!response.ok && response.status !== 409) {
      throw new Error(result.error || "Could not register. Please try again.");
    }
    form.hidden = true;
    confirmation.hidden = false;
    confirmationTitle.focus({ preventScroll: true });
  } catch (error) {
    showError(error instanceof Error ? error.message : "Could not register. Please try again.");
  } finally {
    setSaving(false);
  }
});

next.addEventListener("click", () => {
  id = newId();
  form.reset();
  showError("");
  confirmation.hidden = true;
  form.hidden = false;
  nameField.focus({ preventScroll: true });
});
