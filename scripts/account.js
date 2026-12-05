(function () {
  const authPanel = document.getElementById("auth-panel");
  const profilePanel = document.getElementById("profile-panel");
  const message = document.getElementById("account-message");

  function showMessage(text, isError = false) {
    message.textContent = text;
    message.dataset.error = String(isError);
  }

  async function request(path, body) {
    const response = await fetch(`/api/auth/${path}`, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin",
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(result?.message || result?.error || "The request could not be completed.");
    }
    return result;
  }

  function formValues(form) {
    return Object.fromEntries(new FormData(form).entries());
  }

  async function refreshSession() {
    try {
      const session = await request("get-session");
      const user = session?.user;
      authPanel.hidden = Boolean(user);
      profilePanel.hidden = !user;
      if (user) {
        document.getElementById("profile-name").value = user.name || "";
        document.getElementById("profile-email").textContent = user.email || "";
        showMessage(`Signed in as ${user.name || user.email}.`);
      }
    } catch (error) {
      showMessage(error.message, true);
    }
  }

  document.getElementById("sign-in-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await request("sign-in/email", formValues(form));
      form.reset();
      await refreshSession();
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  document.getElementById("sign-up-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await request("sign-up/email", formValues(form));
      form.reset();
      await refreshSession();
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  document.getElementById("profile-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await request("update-user", formValues(event.currentTarget));
      await refreshSession();
      showMessage("Your display name has been saved.");
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  document.getElementById("password-form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      await request("change-password", {
        ...formValues(form),
        revokeOtherSessions: true,
      });
      form.reset();
      showMessage("Your password has been updated. Other sessions were signed out.");
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  document.getElementById("sign-out-button").addEventListener("click", async () => {
    try {
      await request("sign-out", {});
      showMessage("You have signed out.");
      await refreshSession();
    } catch (error) {
      showMessage(error.message, true);
    }
  });

  refreshSession();
})();
