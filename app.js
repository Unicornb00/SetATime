(() => {
  "use strict";

  /* ==========================================================================
     SetATime front end.
     - api-supabase.js provides the data (accounts, groups, hangouts, chat).
     - This file draws the screens and reacts to clicks.
     ========================================================================== */

  const CONFIG = window.SETATIME_CONFIG || {};
  const configured = Boolean(
    CONFIG.supabaseUrl &&
    CONFIG.supabaseAnonKey &&
    !CONFIG.supabaseUrl.includes("YOUR_") &&
    !CONFIG.supabaseAnonKey.includes("YOUR_"),
  );
  let api = null;

  const $ = (s, root = document) => root.querySelector(s);
  const $$ = (s, root = document) => [...root.querySelectorAll(s)];

  const DEFAULT_AVATAR = "assets/default-avatar.svg";
  const DEFAULT_THEME = { bg: "#0e0c14", accent: "#a47cff" };
  const DAYS = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
  ];
  const SHORT_DAYS = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"];
  const PAGES = {
    home: "Home",
    agenda: "Agenda",
    groups: "Groups",
    hangouts: "Hangouts",
    friends: "Friends",
    chats: "Chats",
  };
  const BASIC_COLORS = [
    ["Black", "#000000"],
    ["White", "#ffffff"],
  ];
  const GROUPS_SETUP_MSG =
    "Group management needs a database update. Run supabase-groups-update.sql in your Supabase SQL Editor, then reload this page.";
  const MOMENTS_SETUP_MSG =
    "Asking friends for a moment needs a database update. Run supabase-moments-update.sql in your Supabase SQL Editor, then reload this page.";
  const COMMENTS_SETUP_MSG =
    "Comments on hangout answers need a database update. Run supabase-comments-update.sql in your Supabase SQL Editor, then reload this page.";
  const INVITES_SETUP_MSG =
    "Hangout invitations need a database update. Run supabase-invites-update.sql in your Supabase SQL Editor, then reload this page.";
  const AGENDA_SETUP_MSG =
    "Hangouts need a database update. Run supabase-agenda-update.sql in your Supabase SQL Editor, then reload this page.";
  const DAYS_SETUP_MSG =
    "The planner needs a database update. Run supabase-monthplanner-update.sql in your Supabase SQL Editor, then reload this page.";
  const SOCIAL_SETUP_MSG =
    "Friends and chat need the latest database update. Run the new supabase-setup.sql in your Supabase SQL Editor, then reload this page.";

  /* Everything that belongs to the signed-in person. Wiped on sign-out so nothing leaks to the next account. */
  const blank = () => ({
    user: null,
    profile: null,
    groups: [],
    hangouts: [],
    spots: {}, // hangout id -> {going, hangout_full, day_full} for hangouts we are invited to
    fullDays: {}, // friend id -> Set of dates that reached their max guests
    availability: [],
    availDraft: null,
    profiles: {},
    friendships: [],
    conversations: [],
    messages: [],
    socialError: "",
    moments: [],
    momentsError: "",
    momentAvail: {},
    availDays: {},
    friendPlanner: null,
    agendaFriend: null,
    activeChat: null,
    chatMessages: [],
    page: "home",
  });
  const state = Object.assign(blank(), { authMode: "signin" });

  let toastTimer = null,
    modalOnClose = null,
    modalKind = "";
  let unsubscribe = null,
    pollTimer = null,
    syncTimer = null,
    syncRun = null,
    syncAgain = false;

  /* ---------- small helpers ---------- */
  const me = () => state.user.id;
  const t = (iso) => Date.parse(iso) || 0;
  const plural = (n, word) =>
    `${n} ${n === 1 ? word : word === "person" ? "people" : word + "s"}`;
  const initials = (name) =>
    String(name || "")
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((x) => x[0] || "")
      .join("")
      .toUpperCase() || "?";
  const firstName = (name) =>
    String(name || "")
      .trim()
      .split(/\s+/)[0] || "";
  const validHex = (v) =>
    /^#[0-9a-f]{6}$/i.test(v || "") ? v.toLowerCase() : null;

  function escapeHTML(value) {
    return String(value ?? "").replace(
      /[&<>"']/g,
      (c) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[c],
    );
  }
  // Only allow image addresses we expect (stops odd values saved by other people from being loaded).
  function safeUrl(u) {
    const s = String(u || "");
    return /^(https?:\/\/|data:image\/(png|jpe?g|webp|gif);base64,|assets\/)/i.test(
      s,
    )
      ? s
      : "";
  }
  const avatarSrc = (p) => safeUrl(p && p.avatar_url) || DEFAULT_AVATAR;
  const avatarImg = (p, cls = "avatar") =>
    `<img class="${cls}" src="${escapeHTML(avatarSrc(p))}" alt="">`;

  function errMsg(err, fallback) {
    const m = String((err && err.message) || "");
    if (/infinite recursion/i.test(m)) return AGENDA_SETUP_MSG;
    if (/bg_image_url/.test(m))
      return "Background pictures need a database update. Run supabase-background-update.sql in your Supabase SQL Editor, then reload this page.";
    if (
      /open_group_chat/.test(m) &&
      /could not find|schema cache|does not exist/i.test(m)
    )
      return "Group chats for friend groups need a database update. Run supabase-groupchat-update.sql in your Supabase SQL Editor, then reload this page.";
    if (
      /moment_requests|request_moment|respond_moment_request/.test(m) &&
      /could not find|schema cache|does not exist/i.test(m)
    )
      return MOMENTS_SETUP_MSG;
    if (
      /p_comment|respond_to_hangout\(/.test(m) &&
      /could not find|schema cache/i.test(m)
    )
      return COMMENTS_SETUP_MSG;
    if (
      /invite_to_hangout|respond_to_hangout|hangout_guests/.test(m) &&
      /could not find|schema cache|does not exist/i.test(m)
    )
      return INVITES_SETUP_MSG;
    if (
      /add_group_members|remove_group_member|unblock_group_member|group_blocks|remove_chat_member|delete_group_chat/.test(
        m,
      ) &&
      /could not find|schema cache|does not exist/i.test(m)
    )
      return GROUPS_SETUP_MSG;
    if (
      /could not find the (function|table)|schema cache|relation .* does not exist/i.test(
        m,
      )
    )
      return SOCIAL_SETUP_MSG;
    if (
      /availability_days|available_from/.test(m) &&
      /could not find|schema cache|does not exist/i.test(m)
    )
      return DAYS_SETUP_MSG;
    return m || fallback || "Something went wrong. Please try again.";
  }
  function toast(message) {
    const el = $("#toast");
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 3200);
  }

  const clockFmt = new Intl.DateTimeFormat([], {
    hour: "2-digit",
    minute: "2-digit",
  });
  const clock = (d) => clockFmt.format(d);
  function dayHeading(d) {
    const now = new Date(),
      yest = new Date(Date.now() - 864e5);
    if (d.toDateString() === now.toDateString()) return "Today";
    if (d.toDateString() === yest.toDateString()) return "Yesterday";
    return d.toLocaleDateString("en", {
      weekday: "short",
      day: "numeric",
      month: "short",
    });
  }
  const stamp = (iso) => {
    const d = new Date(iso);
    return d.toDateString() === new Date().toDateString()
      ? clock(d)
      : d.toLocaleDateString("en", { day: "numeric", month: "short" });
  };

  /* ---------- theme (background + accent colour) ---------- */
  function luminance(hex) {
    const c = [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) =>
        v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4),
      );
    return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  }
  function applyTheme(bg, accent, image) {
    bg = validHex(bg) || DEFAULT_THEME.bg;
    accent = validHex(accent) || DEFAULT_THEME.accent;
    const root = document.documentElement;
    root.style.setProperty("--bg", bg);
    root.style.setProperty("--accent", accent);
    root.style.setProperty(
      "--on-accent",
      luminance(accent) > 0.32 ? "#17121f" : "#ffffff",
    );
    root.dataset.mode = luminance(bg) > 0.18 ? "light" : "dark";
    // optional background picture (only plain image addresses are accepted)
    const okImage =
      typeof image === "string" &&
      /^(https?:\/\/|data:image\/|blob:)[^"'()\s\\]+$/i.test(image);
    if (okImage) root.style.setProperty("--bg-image", `url("${image}")`);
    else root.style.removeProperty("--bg-image");
    root.classList.toggle("has-bg-image", okImage);
    const meta = $('meta[name="theme-color"]');
    if (meta) meta.content = bg;
  }

  /* ---------- colour wheel (Settings) ---------- */
  function hsvToRgb(h, s, v) {
    const f = (n) => {
      const k = (n + h / 60) % 6;
      return v - v * s * Math.max(0, Math.min(k, 4 - k, 1));
    };
    return [f(5), f(3), f(1)].map((x) => Math.round(x * 255));
  }
  const hsvToHex = (h, s, v) =>
    "#" +
    hsvToRgb(h, s, v)
      .map((x) => x.toString(16).padStart(2, "0"))
      .join("");
  function hexToHsv(hex) {
    const [r, g, b] = [1, 3, 5].map(
      (i) => parseInt(hex.slice(i, i + 2), 16) / 255,
    );
    const max = Math.max(r, g, b),
      d = max - Math.min(r, g, b);
    let h = 0;
    if (d) {
      if (max === r) h = ((g - b) / d + 6) % 6;
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h, s: max ? d / max : 0, v: max };
  }
  /* Draws a hue/saturation wheel plus a brightness slider inside `panel`.
     Works with mouse, finger and pen (pointer events). */
  function setupWheel(panel, getHex, onPick) {
    const box = panel.querySelector(".wheel-box");
    const canvas = panel.querySelector(".wheel-canvas");
    const dot = panel.querySelector(".wheel-dot");
    const slider = panel.querySelector(".wheel-bright");
    const SIZE = 360,
      R = SIZE / 2;
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext("2d");
    const img = ctx.createImageData(SIZE, SIZE);
    for (let y = 0; y < SIZE; y++) {
      for (let x = 0; x < SIZE; x++) {
        const dx = (x + 0.5 - R) / R,
          dy = (y + 0.5 - R) / R,
          d = Math.hypot(dx, dy);
        if (d > 1) continue;
        const hue = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
        const [r, g, b] = hsvToRgb(hue, d, 1);
        const i = (y * SIZE + x) * 4;
        img.data[i] = r;
        img.data[i + 1] = g;
        img.data[i + 2] = b;
        img.data[i + 3] = d > 0.985 ? Math.round(((1 - d) / 0.015) * 255) : 255;
      }
    }
    ctx.putImageData(img, 0, 0);

    let hsv = hexToHsv(getHex());
    const update = () => {
      const a = (hsv.h * Math.PI) / 180;
      dot.style.left = 50 + Math.cos(a) * hsv.s * 50 + "%";
      dot.style.top = 50 + Math.sin(a) * hsv.s * 50 + "%";
      dot.style.background = hsvToHex(hsv.h, hsv.s, hsv.v);
      slider.value = Math.round(hsv.v * 100);
      slider.style.setProperty("--wheel-to", hsvToHex(hsv.h, hsv.s, 1));
    };
    const pick = (e, fresh) => {
      const r = canvas.getBoundingClientRect();
      const dx = ((e.clientX - r.left) / r.width) * 2 - 1,
        dy = ((e.clientY - r.top) / r.height) * 2 - 1;
      hsv.h = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
      hsv.s = Math.min(1, Math.hypot(dx, dy));
      if (fresh && hsv.v < 0.05) hsv.v = 1; // coming from black: show real colours
      update();
      onPick(hsvToHex(hsv.h, hsv.s, hsv.v));
    };
    let dragging = false;
    box.addEventListener("pointerdown", (e) => {
      dragging = true;
      try {
        box.setPointerCapture(e.pointerId);
      } catch (_) {}
      e.preventDefault();
      pick(e, true);
    });
    box.addEventListener("pointermove", (e) => {
      if (dragging) pick(e, false);
    });
    const stop = () => (dragging = false);
    box.addEventListener("pointerup", stop);
    box.addEventListener("pointercancel", stop);
    slider.addEventListener("input", () => {
      hsv.v = slider.value / 100;
      update();
      onPick(hsvToHex(hsv.h, hsv.s, hsv.v));
    });
    update();
    return {
      // keep the remembered hue when the colour is still the same one
      sync() {
        const hex = getHex();
        if (hsvToHex(hsv.h, hsv.s, hsv.v) !== hex) hsv = hexToHsv(hex);
        update();
      },
    };
  }

  /* ---------- images ---------- */
  async function resizeImage(file, max) {
    if (!file.type.startsWith("image/"))
      throw new Error("Please choose an image file.");
    if (file.size > 10 * 1024 * 1024)
      throw new Error("Please choose an image smaller than 10 MB.");
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch (e) {
      throw new Error("Could not read that image. Try a JPG or PNG.");
    }
    const scale = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#2a2236";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve, reject) =>
      canvas.toBlob(
        (b) =>
          b ? resolve(b) : reject(new Error("Could not process that image.")),
        "image/jpeg",
        0.86,
      ),
    );
  }

  /* ---------- modal ---------- */
  function showModal(html, opts = {}) {
    $("#modalBody").innerHTML = html;
    $(".modal").classList.toggle("modal-wide", Boolean(opts.wide));
    modalOnClose = opts.onClose || null;
    modalKind = opts.kind || "";
    $("#modalLayer").classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }
  function closeModal() {
    if ($("#modalLayer").classList.contains("hidden")) return;
    $("#modalLayer").classList.add("hidden");
    $("#modalBody").innerHTML = "";
    document.body.style.overflow = "";
    const cb = modalOnClose;
    modalOnClose = null;
    modalKind = "";
    if (cb) cb();
  }
  $("#modalClose").addEventListener("click", closeModal);
  $("#modalLayer").addEventListener("click", (e) => {
    if (e.target.id === "modalLayer") closeModal();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closeModal();
  });

  // Runs a form's handler with its buttons disabled (no double submits) and shows any error as a toast.
  function onSubmit(form, handler) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const buttons = $$("button", form).filter((b) => b.type === "submit");
      buttons.forEach((b) => {
        b.disabled = true;
      });
      try {
        await handler(new FormData(form));
      } catch (err) {
        console.error(err);
        toast(errMsg(err));
      } finally {
        buttons.forEach((b) => {
          b.disabled = false;
        });
      }
    });
  }

  /* ==========================================================================
     SIGN IN / SIGN UP
     ========================================================================== */
  // Did the person arrive from a "reset your password" email? (read before Supabase clears the address)
  const linkText = `${window.location.hash}&${window.location.search}`;
  let recoveryPending = /type=recovery/.test(linkText);
  const linkProblem = /error_code=otp_expired|error=access_denied/.test(
    linkText,
  );

  function setAuthMode(mode) {
    state.authMode = mode;
    const signup = mode === "signup";
    const forgotPassword = $(".forgot-password");
    if (forgotPassword) {
      forgotPassword.classList.toggle("hidden", signup);
    }
    $("#authTitle").textContent = signup
      ? "Create your SetATime account"
      : "Make time for your people.";
    $("#authSubtitle").textContent = signup
      ? "Start bringing your friend groups together."
      : "Sign in to see what everyone is planning.";
    $("#nameField").classList.toggle("hidden", !signup);
    $("#authName").required = signup;
    $("#authPassword").autocomplete = signup
      ? "new-password"
      : "current-password";
    $("#authSubmit").textContent = signup ? "Create account" : "Sign in";
    $("#authSwitchText").textContent = signup
      ? "Already have an account?"
      : "New to SetATime?";
    $("#authSwitch").textContent = signup ? "Sign in" : "Create an account";
    $("#authNote").textContent =
      "Your account and groups are securely stored in your SetATime project.";
    renderEmailHint();
  }
  function showAuthMessage(text, kind = "error") {
    let el = $("#authMessage");
    if (!el) {
      el = document.createElement("p");
      el.id = "authMessage";
      $("#authForm").append(el);
    }
    el.className = kind === "error" ? "error-text" : "success-text";
    el.textContent = text;
  }
  const clearAuthMessage = () => {
    const el = $("#authMessage");
    if (el) el.remove();
  };

  /* ---------- password recovery ---------- */
  function showPasswordResetModal() {
    if (modalKind === "password-reset") return;
    showModal(
      `
    <h2>Choose a new password</h2>
    <p class="modal-sub">
      Create a new password for your SetATime account.
    </p>

    <form id="passwordResetForm">
      <label class="field">
        <span>New password</span>
        <input
          name="password"
          type="password"
          minlength="8"
          autocomplete="new-password"
          placeholder="At least 8 characters"
          required
        >
      </label>

      <label class="field">
        <span>Confirm new password</span>
        <input
          name="confirmPassword"
          type="password"
          minlength="8"
          autocomplete="new-password"
          placeholder="Enter your new password again"
          required
        >
      </label>

      <div class="modal-actions">
        <button class="btn btn-primary" type="submit">
          Save new password
        </button>
      </div>
    </form>
  `,
      { kind: "password-reset" },
    );

    onSubmit($("#passwordResetForm"), async (f) => {
      const password = String(f.get("password"));
      const confirmation = String(f.get("confirmPassword"));

      if (password.length < 8) {
        throw new Error("Your password must contain at least 8 characters.");
      }

      if (password !== confirmation) {
        throw new Error("Your passwords do not match.");
      }

      const user = await api.updatePassword(password);
      state.user = user || (await api.getSession());

      closeModal();
      showView("app");
      await enterApp();

      toast("Your password has been updated successfully!");
    });
  }

  function showView(name) {
    $("#splash").classList.add("hidden");
    $("#authView").classList.toggle("hidden", name !== "auth");
    $("#appView").classList.toggle("hidden", name !== "app");
  }

  const forgotPasswordButton = $("#forgotPassword");

  if (forgotPasswordButton) {
    forgotPasswordButton.addEventListener("click", async () => {
      clearAuthMessage();

      const emailInput = $("#authEmail");
      const email = emailInput.value.trim();

      if (!email || !emailInput.checkValidity()) {
        showAuthMessage(
          "Type your email address above first, then press this again.",
        );
        emailInput.reportValidity();
        emailInput.focus();
        return;
      }

      forgotPasswordButton.disabled = true;

      try {
        const redirectTo = window.location.origin + window.location.pathname;

        await api.sendPasswordReset(email, redirectTo);

        showAuthMessage(
          "If an account exists for that email address, you'll receive a password reset link. Please check your inbox.",
          "success",
        );
      } catch (err) {
        console.error(err);
        showAuthMessage(
          errMsg(err, "Could not send the password reset email."),
        );
      } finally {
        forgotPasswordButton.disabled = false;
      }
    });
  }

  $("#authSwitch").addEventListener("click", () => {
    clearAuthMessage();
    setAuthMode(state.authMode === "signup" ? "signin" : "signup");
  });

  /* ---------- does this email already have an account? ---------- */
  // known: true (has account), false (new), null (not checked / could not check)
  const emailCheck = { email: "", known: null, timer: null, seq: 0 };
  function renderEmailHint() {
    const el = $("#emailHint");
    if (!el) return;
    const email = $("#authEmail").value.trim();
    const signup = state.authMode === "signup";
    let text = "",
      cls = "";
    if (
      email &&
      emailCheck.email === email.toLowerCase() &&
      emailCheck.known === true
    ) {
      text = signup
        ? "This email already has an account. Sign in instead."
        : "Welcome back! Enter your password to sign in.";
      cls = "ok";
    } else if (
      email &&
      emailCheck.email === email.toLowerCase() &&
      emailCheck.known === false
    ) {
      text = signup
        ? "New here. Pick a name and password to create your account."
        : "There's no account with this email yet. Create one below.";
      cls = "new";
    }
    el.textContent = text;
    el.className = "email-hint " + cls;
    el.classList.toggle("hidden", !text);
  }
  async function checkEmail() {
    const input = $("#authEmail");
    const email = input.value.trim();
    if (!email || !input.checkValidity()) {
      emailCheck.email = "";
      emailCheck.known = null;
      renderEmailHint();
      return;
    }
    const key = email.toLowerCase();
    if (emailCheck.email === key && emailCheck.known !== null) return;
    const seq = ++emailCheck.seq;
    let known = null;
    try {
      known = await api.emailHasAccount(email);
    } catch (e) {
      known = null;
    }
    if (seq !== emailCheck.seq) return; // they kept typing
    emailCheck.email = key;
    emailCheck.known = known;
    if (known === true && state.authMode === "signup") setAuthMode("signin");
    else if (known === false && state.authMode === "signin")
      setAuthMode("signup");
    else renderEmailHint();
  }
  $("#authEmail").addEventListener("input", () => {
    clearTimeout(emailCheck.timer);
    emailCheck.known = null;
    renderEmailHint();
    emailCheck.timer = setTimeout(checkEmail, 450);
  });
  $("#authEmail").addEventListener("blur", () => {
    clearTimeout(emailCheck.timer);
    checkEmail();
  });
  $("#authForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    clearAuthMessage();
    const email = $("#authEmail").value.trim(),
      password = $("#authPassword").value,
      name = $("#authName").value.trim();
    $("#authSubmit").disabled = true;
    try {
      if (state.authMode === "signup") {
        const res = await api.signUp({ email, password, name });
        if (res.needsConfirmation) {
          setAuthMode("signin");
          showAuthMessage(
            "Check your email to confirm your account, then sign in.",
            "success",
          );
          return;
        }
        state.user = res.user;
      } else {
        state.user = await api.signIn({ email, password });
      }
      await enterApp();
    } catch (err) {
      console.error(err);
      showAuthMessage(errMsg(err, "Something went wrong. Please try again."));
    } finally {
      $("#authSubmit").disabled = false;
    }
  });

  // Back to a clean signed-out screen. Used on sign-out and when the session ends elsewhere.
  function leaveApp() {
    stopRealtime();
    clearInterval(state.hangoutTimer);
    closeModal();
    Object.assign(state, blank());
    applyTheme();
    $("#authForm").reset();
    clearAuthMessage();
    setAuthMode("signin");
    [
      "#homeEvents",
      "#allEvents",
      "#pastEvents",
      "#groupsGrid",
      "#friendRequests",
      "#friendsList",
      "#chatList",
      "#chatThread",
      "#gettingStarted",
    ].forEach((s) => {
      $(s).innerHTML = "";
    });
    $("#chatLayout").classList.remove("thread-open");
    navigate("home");
    showView("auth");
  }
  async function signOut() {
    closeModal();
    state.user = null;
    try {
      await api.signOut();
    } catch (e) {
      console.error(e);
    }
    leaveApp();
  }

  /* ==========================================================================
     LOADING DATA
     ========================================================================== */
  function normalizeHangout(h) {
    const group = state.groups.find((g) => g.id === h.group_id);
    return {
      ...h,
      _start: new Date(h.starts_at),
      _end: new Date(h.ends_at),
      group_name: group ? group.name : "Your friends",
    };
  }
  async function loadCore() {
    const d = await api.loadCore(me());
    state.groups = d.groups;
    state.availability = d.availability;
    state.availDays = daysMap(d.availabilityDays);
    state.hangouts = d.hangouts.map(normalizeHangout);
    state.hangoutsError = d.hangoutsError || null;
    const ids = state.hangouts
      .filter((h) => h.host_id !== me() && h._end >= new Date())
      .map((h) => h.id);
    try {
      state.spots = ids.length ? await api.hangoutSpots(ids) : {};
    } catch (e) {
      state.spots = {};
    }
  }
  async function refreshProfiles(extraIds = []) {
    const ids = new Set(extraIds);
    ids.add(me());
    state.friendships.forEach((f) => {
      ids.add(f.requester_id);
      ids.add(f.addressee_id);
    });
    state.conversations.forEach((c) =>
      c.members.forEach((m) => ids.add(m.user_id)),
    );
    state.groups.forEach((g) =>
      (g.group_members || []).forEach((m) => ids.add(m.user_id)),
    );
    state.hangouts.forEach((h) => {
      if (h.host_id) ids.add(h.host_id);
    });
    state.moments.forEach((m) => {
      ids.add(m.requester_id);
      ids.add(m.recipient_id);
    });
    state.messages.forEach((m) => {
      if (m.sender_id) ids.add(m.sender_id);
    });
    state.chatMessages.forEach((m) => {
      if (m.sender_id) ids.add(m.sender_id);
    });
    const found = new Map(
      (await api.getProfiles([...ids])).map((p) => [p.id, p]),
    );
    // People whose profile is private to us stay in the list as a neutral placeholder.
    ids.forEach((id) => {
      state.profiles[id] = found.get(id) || {
        id,
        display_name: "SetATime member",
        avatar_url: null,
        hidden: true,
      };
    });
  }
  async function loadSocial() {
    const [friendships, conversations, messages] = await Promise.all([
      api.listFriendships(me()),
      api.listConversations(),
      api.listRecentMessages(),
    ]);
    state.friendships = friendships;
    state.conversations = conversations;
    state.messages = messages;
    await refreshProfiles();
  }

  async function enterApp() {
    clearAuthMessage();
    state.profile = await api.getOwnProfile(state.user);
    applyTheme(
      state.profile.bg_color,
      state.profile.accent_color,
      state.profile.bg_image_url,
    );
    await loadCore();
    try {
      await loadSocial();
      await loadMoments();
      state.socialError = "";
    } catch (err) {
      console.error("Friends/chat unavailable", err);
      state.socialError = SOCIAL_SETUP_MSG;
    }
    state.profiles[me()] = state.profile;
    // Always start fresh on Home.
    state.page = "home";
    state.activeChat = null;
    state.chatMessages = [];
    state.availDraft = null;
    $("#chatLayout").classList.remove("thread-open");
    renderAll();
    navigate("home");
    showView("app");
    startRealtime();
    // Every 30s, move hangouts that have just ended from "upcoming" to "previous".
    clearInterval(state.hangoutTimer);
    state.hangoutTimer = setInterval(() => {
      if (!state.user) return;
      renderStats();
      renderEvents("#homeEvents");
      renderEvents("#allEvents");
      renderEvents("#pastEvents", true);
    }, 30000);
    if (state.hangoutsError) toast(errMsg({ message: state.hangoutsError }));
  }

  /* ---------- live updates ---------- */
  function startRealtime() {
    stopRealtime();
    if (state.socialError) return;
    try {
      unsubscribe = api.subscribe(me(), scheduleSync, scheduleGroupSync);
    } catch (e) {
      console.warn("Live updates unavailable", e);
    }
    pollTimer = setInterval(() => {
      if (!document.hidden || DESKTOP.allowed()) syncSocial();
    }, 25000); // safety net
  }
  function stopRealtime() {
    if (unsubscribe) {
      try {
        unsubscribe();
      } catch (e) {
        /* ignore */
      }
      unsubscribe = null;
    }
    clearInterval(pollTimer);
    clearTimeout(syncTimer);
  }
  let groupSyncTimer = null;
  function scheduleGroupSync() {
    clearTimeout(groupSyncTimer);
    groupSyncTimer = setTimeout(async () => {
      if (!state.user) return;
      try {
        await reloadGroups();
        if (modalKind === "group") {
          const g = state.groups.find((x) => x.id === openGroupId);
          if (g) showGroup(g);
          else closeModal();
        }
      } catch (e) {
        console.warn("Group refresh failed", e);
      }
    }, 300);
  }
  function scheduleSync() {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncSocial, 200);
  }
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && state.user && !state.socialError) {
      syncSocial();
      maybeMarkRead();
    }
  });

  // One sync at a time; if something changes while syncing we simply run once more.
  function syncSocial() {
    if (!state.user || state.socialError) return Promise.resolve();
    if (syncRun) {
      syncAgain = true;
      return syncRun;
    }
    syncRun = (async () => {
      try {
        do {
          syncAgain = false;
          await doSync();
        } while (syncAgain && state.user);
      } catch (e) {
        console.error("Sync failed", e);
      } finally {
        syncRun = null;
      }
    })();
    return syncRun;
  }
  /* ---------- desktop notifications (this device only) ---------- */
  const DESKTOP = {
    supported: "Notification" in window,
    enabled() {
      try {
        return localStorage.getItem("setatime.desktopNotify") !== "off";
      } catch (e) {
        return true;
      }
    },
    setEnabled(on) {
      try {
        localStorage.setItem("setatime.desktopNotify", on ? "on" : "off");
      } catch (e) {
        /* ignore */
      }
    },
    allowed() {
      return (
        this.supported &&
        Notification.permission === "granted" &&
        this.enabled()
      );
    },
    // Only pop up when the person is not already looking at SetATime.
    away() {
      return document.hidden || !document.hasFocus();
    },
    show(title, body, tag, onClick, force) {
      if (!this.allowed() || (!force && !this.away())) return;
      try {
        const n = new Notification(title, {
          body,
          tag,
          icon: "assets/default-avatar.svg",
        });
        n.onclick = () => {
          window.focus();
          n.close();
          if (onClick) onClick();
        };
      } catch (e) {
        console.warn("Desktop notification failed", e);
      }
    },
    async ask() {
      if (!this.supported) return "unsupported";
      let result = Notification.permission;
      if (result === "default") result = await Notification.requestPermission();
      if (result === "granted") this.setEnabled(true);
      return result;
    },
  };

  function notifyAboutNew(before) {
    if (!DESKTOP.allowed() || !DESKTOP.away()) return;
    incoming()
      .filter((f) => !before.requests.has(f.id))
      .forEach((f) =>
        DESKTOP.show(
          "New friend request",
          `${person(f.requester_id).display_name} wants to be your friend.`,
          "friend-" + f.id,
          () => navigate("friends"),
        ),
      );
    // One pop-up per chat, newest message wins. Ignore old messages that only
    // appear because we just joined a chat.
    const latest = new Map();
    state.messages.forEach((m) => {
      if (before.messages.has(m.id) || m.sender_id === me()) return;
      if (Date.now() - new Date(m.created_at).getTime() > 5 * 60 * 1000) return;
      const prev = latest.get(m.conversation_id);
      if (!prev || new Date(m.created_at) > new Date(prev.created_at))
        latest.set(m.conversation_id, m);
    });
    latest.forEach((m, cid) => {
      const c = conv(cid);
      if (!c) return;
      const who = person(m.sender_id).display_name;
      DESKTOP.show(
        c.kind === "group" ? chatTitle(c) : who,
        (c.kind === "group" ? who + ": " : "") + String(m.body).slice(0, 120),
        "chat-" + cid,
        () => openChat(cid),
      );
    });
  }

  async function doSync() {
    const before = {
      requests: new Set(state.friendships.map((f) => f.id)),
      messages: new Set(state.messages.map((m) => m.id)),
    };
    const mBefore = momentSnapshot();
    await loadSocial();
    if (!state.user) return;
    await loadMoments();
    await refreshProfiles();
    notifyAboutNew(before);
    notifyMoments(mBefore);
    renderMoments();
    if (state.activeChat) {
      if (!conv(state.activeChat)) closeThread();
      else await syncActiveThread();
    }
    renderFriends();
    renderAgendaFriends();
    renderChatList();
    renderBadges();
    renderStats();
    renderChecklist();
    if (
      state.agendaFriend &&
      !friends().some((f) => f.id === state.agendaFriend)
    )
      showAgendaMain();
    if (modalKind === "notifications") showNotifications();
  }

  /* ==========================================================================
     NAVIGATION
     ========================================================================== */
  function navigate(page) {
    if (!PAGES[page]) page = "home";
    state.page = page;
    $$(".page").forEach((p) =>
      p.classList.toggle("active", p.id === "page-" + page),
    );
    $$(".nav-link[data-page], .tab[data-page]").forEach((b) =>
      b.classList.toggle("active", b.dataset.page === page),
    );
    window.scrollTo(0, 0);
    if (page === "chats") maybeMarkRead();
    if (page === "agenda") showAgendaMain();
  }

  /* ==========================================================================
     RENDERING: profile, home, agenda, hangouts, groups
     ========================================================================== */
  function renderProfile() {
    const p = state.profile || {};
    const name =
      p.display_name ||
      (state.user && state.user.email.split("@")[0]) ||
      "Friend";
    $("#sideName").textContent = name;
    $("#sideEmail").textContent = (state.user && state.user.email) || "";
    $("#helloName").textContent = firstName(name);
    const src = avatarSrc(p);
    $("#sideAvatar").src = src;
    $("#topAvatar").src = src;
  }

  // Hangouts I'm invited to and haven't answered yet.
  const pendingInvites = () =>
    state.hangouts.filter(
      (h) =>
        h.host_id !== me() &&
        h._end >= new Date() &&
        (h.hangout_invites || []).some(
          (i) => i.user_id === me() && i.status === "invited",
        ),
    );
  const upcoming = () =>
    state.hangouts
      .filter((h) => h._end >= new Date())
      .sort((a, b) => a._start - b._start);
  // The 3 most recent hangouts that are already over (newest first)
  const previous = () =>
    state.hangouts
      .filter((h) => h._end < new Date())
      .sort((a, b) => b._start - a._start)
      .slice(0, 3);
  const availableDays = () =>
    state.availability.filter((a) => a.status !== "not_available").length;

  function renderStats() {
    $("#statHangouts").textContent = upcoming().length;
    $("#statGroups").textContent = state.groups.length;
    $("#statDays").textContent = plural(availableDays(), "day");
    $("#statFriends").textContent = friends().length;
  }

  function renderChecklist() {
    const items = [
      {
        done: availableDays() > 0,
        label: "Set your weekly availability",
        hint: "Let friends know when you're free",
        attr: 'data-page="agenda"',
      },
      {
        done: state.friendships.length > 0,
        label: "Add a friend",
        hint: "Send an invite by email",
        attr: 'data-action="add-friend"',
      },
      {
        done: state.groups.length > 0,
        label: "Create a friend group",
        hint: "Bring one of your circles together",
        attr: 'data-action="new-group"',
      },
      {
        done: state.hangouts.length > 0,
        label: "Plan your first hangout",
        hint: "Pick a day, a time and who can join",
        attr: 'data-action="new-hangout"',
      },
    ];
    const done = items.filter((i) => i.done).length;
    const el = $("#gettingStarted");
    el.classList.toggle("hidden", done === items.length);
    if (done === items.length) {
      el.innerHTML = "";
      return;
    }
    el.innerHTML =
      `<div class="panel-head"><div><h2>Let's get you started</h2><p>${done} of ${items.length} done</p></div></div>` +
      items
        .map(
          (i) =>
            `<button class="check-row ${i.done ? "done" : ""}" ${i.attr}><span class="check-dot">${i.done ? "✓" : ""}</span><span><strong>${i.label}</strong><small>${i.hint}</small></span><span class="event-arrow">›</span></button>`,
        )
        .join("");
  }

  function renderAvailability(keepEditor) {
    const today = (new Date().getDay() + 6) % 7;
    const byDay = (rows) =>
      Array.from(
        { length: 7 },
        (_, i) =>
          rows.find((a) => Number(a.day_of_week) === i) || {
            day_of_week: i,
            status: "not_available",
            guest_limit: 0,
          },
      );
    const editing = byDay(state.availDraft || state.availability);
    const saved = byDay(state.availability);
    if (!keepEditor)
      $("#availabilityEditor").innerHTML = editing
        .map(
          (a, i) => `
      <div class="availability-row has-from" data-day="${i}">
        <div class="day-label"><strong>${DAYS[i]}</strong></div>
        <select aria-label="${DAYS[i]} status" data-status>
          <option value="not_available" ${a.status === "not_available" ? "selected" : ""}>Not available</option>
          <option value="available" ${a.status === "available" || a.status === "after_work" ? "selected" : ""}>Available</option>
            <option value="private" ${a.status === "private" ? "selected" : ""}>Private / invite only</option>
        </select>
        <label class="avail-lim" title="Most friends who can join. Leave empty for no limit."><span>Max guests</span><input aria-label="${DAYS[i]} maximum guests" data-limit type="number" inputmode="numeric" min="0" max="30" placeholder="No limit" value="${Number(a.guest_limit) || ""}"></label>
        <label class="avail-from" title="Friends can only ask to hang out from this time. Leave empty for any time."><span>Asks from</span><input aria-label="${DAYS[i]}: friends can ask from" data-from type="time" value="${escapeHTML(a.available_from || "")}"></label>
      </div>`,
        )
        .join("");
    const n = saved.filter((a) => a.status !== "not_available").length;
    $("#homeAvailability").innerHTML = `<div class="week-mini">${saved
      .map(
        (a, i) =>
          `<div><small>${SHORT_DAYS[i]}</small><span class="week-dot ${a.status === "not_available" ? "off" : ""}">${a.status === "not_available" ? "×" : "✓"}</span></div>`,
      )
      .join("")}</div>
      <div class="availability-summary"><i></i><span>${n ? `${plural(n, "day")} marked available each week` : "No days set yet. Head to your agenda to add some."}</span></div>`;
  }
  function readEditor() {
    return Array.from({ length: 7 }, (_, i) => {
      const row = $(`.availability-row[data-day="${i}"]`);
      return {
        day_of_week: i,
        status: row.querySelector("[data-status]").value,
        guest_limit: Math.max(
          0,
          Math.min(30, Number(row.querySelector("[data-limit]").value) || 0),
        ),
        available_from: row.querySelector("[data-from]").value || null,
      };
    });
  }
  // The usual week saves itself a moment after every change.
  let availTimer = null;
  const setAvailStatus = (msg) => {
    const el = $("#availStatus");
    if (el) el.textContent = msg;
  };
  async function saveAvailNow() {
    clearTimeout(availTimer);
    try {
      state.availability = await api.saveAvailability(readEditor(), me());
      state.availDraft = null;
      renderStats();
      renderChecklist();
      renderAvailability(true); // keep the editor as it is, so typing isn't interrupted
      renderMyPlanner();
      setAvailStatus("All changes saved");
    } catch (e) {
      console.error(e);
      setAvailStatus("Couldn't save");
      toast(errMsg(e, "Could not save availability."));
    }
  }
  $("#availabilityEditor").addEventListener("change", () => {
    state.availDraft = readEditor();
    setAvailStatus("Saving…");
    clearTimeout(availTimer);
    availTimer = setTimeout(saveAvailNow, 400);
  });

  function eventLabel(h) {
    if (h.host_id === me())
      return h.privacy === "private" ? "Invite only" : "Planned";
    const mine = (h.hangout_invites || []).find((i) => i.user_id === me());
    if (!mine) return "Friend's hangout";
    return mine.status === "going"
      ? "Going"
      : mine.status === "declined"
        ? "Declined"
        : "Invited";
  }
  function renderEvents(target, past = false) {
    const items = past ? previous() : upcoming();
    if (!items.length) {
      $(target).innerHTML = past
        ? '<div class="empty-state">No previous hangouts yet. Finished hangouts show up here.</div>'
        : '<div class="empty-state">No hangouts yet. Create one when you are ready.</div>';
      return;
    }
    $(target).innerHTML = items
      .map((h) => {
        const d = h._start;
        return `<article class="event-card"><div class="date-tile"><strong>${d.getDate()}</strong><span>${d.toLocaleString("en", { month: "short" }).toUpperCase()}</span></div>
        <div class="event-copy"><div class="event-title-line"><h3>${escapeHTML(h.title)}</h3><span class="event-status ${h.privacy === "private" || h.host_id !== me() ? "private" : ""}">${eventLabel(h)}</span></div>
        <p>${d.toLocaleString("en", { weekday: "short" })} · ${clock(h._start)} – ${clock(h._end)} · ${escapeHTML(h.group_name)}${h.host_id && h.host_id !== me() ? ` · Hosted by ${escapeHTML(person(h.host_id).display_name)}` : ""}</p></div>
        <button class="icon-btn event-arrow" data-event-id="${escapeHTML(h.id)}" aria-label="View ${escapeHTML(h.title)}">›</button></article>`;
      })
      .join("");
  }
  function renderGroups() {
    if (!state.groups.length) {
      $("#groupsGrid").innerHTML =
        '<div class="empty-state">No groups yet. Create your first friend group.</div>';
      return;
    }
    $("#groupsGrid").innerHTML = state.groups
      .map((g) => {
        const img = safeUrl(g.image_url);
        return `<article class="group-card"><div class="group-cover">${img ? `<img src="${escapeHTML(img)}" alt="">` : "✦"}</div>
        <div class="group-content"><h3>${escapeHTML(g.name)}</h3><p>${plural(Number(g.member_count) || 1, "member")} · Your friend circle</p>
        <div class="group-bottom"><small>Private group</small><button class="text-link" data-group-id="${escapeHTML(g.id)}">Details ↗</button></div></div></article>`;
      })
      .join("");
  }

  /* ==========================================================================
     FRIENDS
     ========================================================================== */
  const person = (id) =>
    state.profiles[id] || {
      id,
      display_name: "SetATime member",
      avatar_url: null,
      hidden: true,
    };
  const otherId = (f) =>
    f.requester_id === me() ? f.addressee_id : f.requester_id;
  const incoming = () =>
    state.friendships.filter(
      (f) => f.status === "pending" && f.addressee_id === me(),
    );
  const outgoing = () =>
    state.friendships.filter(
      (f) => f.status === "pending" && f.requester_id === me(),
    );
  const friends = () =>
    state.friendships
      .filter((f) => f.status === "accepted")
      .map((f) => ({ fid: f.id, id: otherId(f) }))
      .sort((a, b) =>
        person(a.id).display_name.localeCompare(person(b.id).display_name),
      );

  function personRow(id, actions = "") {
    const p = person(id);
    return `<div class="person-row">${avatarImg(p, "avatar avatar-lg")}<div class="person-copy"><strong>${escapeHTML(p.display_name)}</strong><small>${escapeHTML(p.bio || "")}</small></div><div class="person-actions">${actions}</div></div>`;
  }

  function renderFriends() {
    if (state.socialError) {
      $("#friendRequests").innerHTML = "";
      $("#friendsCount").textContent = "Not available yet";
      $("#friendsList").innerHTML =
        `<div class="empty-state">${escapeHTML(state.socialError)}</div>`;
      return;
    }
    const inc = incoming(),
      out = outgoing(),
      list = friends();
    let html = "";
    if (inc.length) {
      html +=
        `<section class="panel mb"><div class="panel-head"><div><h2>Friend requests</h2><p>${plural(inc.length, "person")} wants to be your friend</p></div></div><div class="people-list">` +
        inc
          .map((f) =>
            personRow(
              f.requester_id,
              `<button class="btn btn-primary btn-sm" data-accept="${escapeHTML(f.id)}">Accept</button><button class="btn btn-secondary btn-sm" data-decline="${escapeHTML(f.id)}">Decline</button>`,
            ),
          )
          .join("") +
        "</div></section>";
    }
    if (out.length) {
      html +=
        `<section class="panel mb"><div class="panel-head"><div><h2>Invites you sent</h2><p>Waiting for a reply</p></div></div><div class="people-list">` +
        out
          .map(
            (f) =>
              `<div class="person-row"><div class="avatar avatar-lg avatar-fallback">✉</div><div class="person-copy"><strong>${escapeHTML(f.invited_email || "Pending invite")}</strong><small>Waiting for a reply</small></div><div class="person-actions"><button class="btn btn-secondary btn-sm" data-cancel-request="${escapeHTML(f.id)}">Cancel</button></div></div>`,
          )
          .join("") +
        "</div></section>";
    }
    $("#friendRequests").innerHTML = html;
    $("#friendsCount").textContent = list.length
      ? plural(list.length, "friend")
      : "No friends yet";
    $("#friendsList").innerHTML = list.length
      ? list
          .map((f) =>
            personRow(
              f.id,
              `<button class="btn btn-secondary btn-sm" data-profile="${escapeHTML(f.id)}">Profile</button><button class="btn btn-primary btn-sm" data-friend-chat="${escapeHTML(f.id)}">Message</button>`,
            ),
          )
          .join("")
      : '<div class="empty-state">No friends yet. Tap “Add friend” and enter their email to send an invite.</div>';
  }

  function addFriendModal() {
    showModal(`<h2>Add a friend</h2><p class="modal-sub">Enter the email address they use for SetATime. They'll get your invite in their notifications.</p>
      <form id="friendForm"><label class="field"><span>Friend's email</span><input name="email" type="email" placeholder="friend@example.com" autocomplete="off" required></label>
      <p class="error-text hidden" id="friendMsg"></p>
      <div class="modal-actions"><button class="btn btn-secondary" type="button" data-close>Cancel</button><button class="btn btn-primary">Send invite</button></div></form>`);
    onSubmit($("#friendForm"), async (f) => {
      const result = await api.sendRequest(String(f.get("email")).trim());
      const inline = {
        self: "That's your own email address.",
        already_friends: "You're already friends with this person.",
        already_pending: "You already sent this person an invite.",
      };
      if (inline[result]) {
        const el = $("#friendMsg");
        el.textContent = inline[result];
        el.classList.remove("hidden");
        return;
      }
      closeModal();
      await syncSocial();
      toast(
        result === "accepted"
          ? "You're now friends!"
          : "Invite sent. If that email has a SetATime account, they'll see it.",
      );
    });
  }

  async function respondRequest(id, accept) {
    await api.respond(id, accept);
    await syncSocial();
    toast(accept ? "Friend added." : "Request declined.");
  }
  async function cancelRequest(id) {
    await api.removeFriendship(id);
    await syncSocial();
    toast("Invite cancelled.");
  }
  async function removeFriend(fid) {
    const f = state.friendships.find((x) => x.id === fid);
    const name = f ? person(otherId(f)).display_name : "this friend";
    if (!confirm(`Remove ${name} from your friends?`)) return;
    await api.removeFriendship(fid);
    closeModal();
    await syncSocial();
    toast("Friend removed.");
  }

  /* ==========================================================================
     PLANNER: one agenda as a week or a month (yours, or a friend's)
     A day shows its own setting if you made one, otherwise your usual week.
     Hangouts are shown on the day they start. Week and month use the same data.
     ========================================================================== */
  const PLANNER_STATUS = {
    not_available: "Not available",
    available: "Available",
    private: "Private / invite only",
  };
  const plannerView = { mode: "month", cursor: new Date() };
  const startOfWeek = (d) => {
    const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    x.setDate(x.getDate() - ((x.getDay() + 6) % 7));
    return x;
  };
  const daysMap = (rows) =>
    Object.fromEntries(
      (rows || []).map((r) => [
        String(r.day).slice(0, 10),
        {
          status: r.status,
          guest_limit: Number(r.guest_limit) || 0,
          available_from: r.available_from || null,
        },
      ]),
    );
  function dayInfo(d, template, days) {
    const ymd = localYmd(d);
    const own = days && days[ymd];
    if (own)
      return {
        ymd,
        status: own.status === "after_work" ? "available" : own.status,
        guest_limit: Number(own.guest_limit) || 0,
        available_from: own.available_from || null,
        custom: true,
      };
    const row = (template || []).find(
      (a) => Number(a.day_of_week) === (d.getDay() + 6) % 7,
    );
    return {
      ymd,
      status: row
        ? row.status === "after_work"
          ? "available"
          : row.status
        : "not_available",
      guest_limit: row ? Number(row.guest_limit) || 0 : 0,
      available_from: row ? row.available_from || null : null,
      custom: false,
    };
  }
  const hangsOn = (list, ymd) =>
    list
      .filter((h) => localYmd(h._start) === ymd)
      .sort((a, b) => a._start - b._start);
  const asPlannerHang = (h) => ({
    ...h,
    _start: new Date(h.starts_at),
    _end: new Date(h.ends_at),
  });
  // everything of yours that belongs on the planner: hangouts you host or have not declined
  const myPlannerHangouts = () =>
    state.hangouts.filter((h) => {
      if (h.host_id === me()) return true;
      const inv = (h.hangout_invites || []).find((i) => i.user_id === me());
      return Boolean(inv) && inv.status !== "declined";
    });
  const plannerKind = (h) => (h.privacy === "private" ? "private" : "open");
  function plannerTag(h) {
    const inv = (h.hangout_invites || []).find((i) => i.user_id === me());
    if (h.host_id !== me() && inv)
      return inv.status === "going" ? "Going" : "Invited";
    return h.privacy === "private"
      ? "Invite only"
      : h.privacy === "group"
        ? "Group"
        : "Open";
  }
  const dayLong = (d) =>
    d.toLocaleDateString("en", {
      weekday: "long",
      day: "numeric",
      month: "long",
    });
  const statusOptions = (current) =>
    Object.entries(PLANNER_STATUS)
      .map(
        ([v, l]) =>
          `<option value="${v}" ${current === v ? "selected" : ""}>${l}</option>`,
      )
      .join("");
  const myPlannerCfg = () => ({
    owner: me(),
    template: state.availability,
    days: state.availDays,
    hangs: myPlannerHangouts(),
    editable: true,
  });

  function weekRowHTML(cfg, d) {
    const info = dayInfo(d, cfg.template, cfg.days);
    const ymd = info.ymd;
    const todayYmd = localYmd(new Date());
    const hs = hangsOn(cfg.hangs, ymd);
    const hangs = hs.length
      ? hs
          .map(
            (h) =>
              `<span class="pl-chip wide ${plannerKind(h)}" ${cfg.editable && h.id ? `data-event-id="${escapeHTML(h.id)}"` : ""}><em>${clock(h._start)}–${clock(h._end)}</em> ${escapeHTML(h.title)} <small>${plannerTag(h)}</small></span>`,
          )
          .join("")
      : '<span class="pl-none">No hangouts</span>';
    const control = cfg.editable
      ? `<select aria-label="${dayLong(d)} status" data-pl-status="${ymd}">${statusOptions(info.status)}</select><label class="pl-lim" title="Most friends who can join. Leave empty for no limit."><span>Max guests</span><input type="number" inputmode="numeric" min="0" max="30" placeholder="No limit" value="${info.guest_limit || ""}" data-pl-limit="${ymd}" aria-label="${dayLong(d)} maximum guests"></label><label class="pl-from" title="Friends can only ask from this time. Leave empty for any time."><span>Asks from</span><input type="time" data-pl-from="${ymd}" value="${escapeHTML(info.available_from || "")}" aria-label="${dayLong(d)}: friends can ask from"></label>`
      : `<span class="pl-row-status">${PLANNER_STATUS[info.status] || ""}${info.status !== "not_available" && info.available_from ? ` · asks from ${escapeHTML(info.available_from)}` : ""}${info.guest_limit ? ` · up to ${plural(info.guest_limit, "guest")}` : ""}</span>`;
    const actions = cfg.editable
      ? `${info.custom ? `<button type="button" class="link-button" data-pl-reset="${ymd}">Back to usual</button>` : ""}<button type="button" class="link-button" data-pl-day="${escapeHTML(cfg.owner)}|${ymd}">Day overview</button><button type="button" class="link-button" data-pl-plan="${ymd}">＋ Hangout</button>`
      : ymd >= todayYmd
        ? `<button type="button" class="btn btn-secondary btn-sm" data-pl-day="${escapeHTML(cfg.owner)}|${ymd}">Ask</button>`
        : "";
    return `<div class="pl-row st-${info.status} ${ymd === todayYmd ? "today" : ""} ${info.custom ? "custom" : ""}" data-pl-row="${ymd}" ${!cfg.editable && ymd >= todayYmd ? `data-pl-day="${escapeHTML(cfg.owner)}|${ymd}"` : ""}>
      <div class="pl-row-day" ${cfg.editable ? `data-pl-day="${escapeHTML(cfg.owner)}|${ymd}" role="button" tabindex="0" title="See requests, invites and hangouts"` : ""}><b>${d.toLocaleDateString("en", { weekday: "short" })}</b><span>${d.getDate()} ${d.toLocaleDateString("en", { month: "short" })}</span>${cfg.editable && dayTodo(ymd) ? `<span class="pl-todo">${dayTodo(ymd)} to answer</span>` : ""}</div>
      <div class="pl-row-main"><div class="pl-row-ctl">${control}</div><div class="pl-row-hangs">${hangs}</div></div>
      <div class="pl-row-act">${actions}</div></div>`;
  }

  function plannerHTML(cfg) {
    const mode = plannerView.mode,
      cur = plannerView.cursor,
      todayYmd = localYmd(new Date());
    let title, body;
    if (mode === "month") {
      title = cur.toLocaleDateString("en", { month: "long", year: "numeric" });
      const first = new Date(cur.getFullYear(), cur.getMonth(), 1);
      const inMonth = new Date(
        cur.getFullYear(),
        cur.getMonth() + 1,
        0,
      ).getDate();
      const weeks = Math.ceil((((first.getDay() + 6) % 7) + inMonth) / 7);
      const start = startOfWeek(first);
      const head = SHORT_DAYS.map(
        (s) => `<div class="pl-dow">${s[0]}${s.slice(1).toLowerCase()}</div>`,
      ).join("");
      const cells = Array.from({ length: weeks * 7 }, (_, i) => {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        const info = dayInfo(d, cfg.template, cfg.days);
        const hs = hangsOn(cfg.hangs, info.ymd);
        const chips =
          hs
            .slice(0, 2)
            .map(
              (h) =>
                `<span class="pl-chip ${plannerKind(h)}" title="${escapeHTML(h.title)}"><em>${clock(h._start)}</em> ${escapeHTML(h.title)}</span>`,
            )
            .join("") +
          (hs.length > 2
            ? `<span class="pl-more">+${hs.length - 2}</span>`
            : "");
        const cls = [
          "pl-cell",
          `st-${info.status}`,
          d.getMonth() !== cur.getMonth() ? "out" : "",
          info.ymd === todayYmd ? "today" : "",
          info.ymd < todayYmd ? "past" : "",
        ].join(" ");
        return `<button type="button" class="${cls}" ${!cfg.editable && info.ymd < todayYmd ? "disabled" : ""} data-pl-day="${escapeHTML(cfg.owner)}|${info.ymd}" aria-label="${dayLong(d)}: ${PLANNER_STATUS[info.status]}${hs.length ? ", " + plural(hs.length, "hangout") : ""}"><span class="pl-num">${d.getDate()}</span>${cfg.editable && dayTodo(info.ymd) ? `<span class="pl-todo" title="${plural(dayTodo(info.ymd), "thing")} to answer">${dayTodo(info.ymd)}</span>` : ""}<span class="pl-chips">${chips}</span></button>`;
      }).join("");
      body = `<div class="pl-grid">${head}${cells}</div>`;
    } else {
      // your own planner runs Monday to Sunday; a friend's starts today, so tomorrow is always in view
      let ws = startOfWeek(cur);
      if (!cfg.editable) {
        const c0 = new Date(cur.getFullYear(), cur.getMonth(), cur.getDate());
        const t0 = new Date(`${todayYmd}T00:00`);
        ws = c0 > t0 ? c0 : t0;
      }
      const we = new Date(ws);
      we.setDate(ws.getDate() + 6);
      const mon = (d) => d.toLocaleDateString("en", { month: "short" });
      title = `${ws.getDate()} ${mon(ws)} – ${we.getDate()} ${mon(we)} ${we.getFullYear()}`;
      body = `<div class="pl-rows">${Array.from({ length: 7 }, (_, i) => {
        const d = new Date(ws);
        d.setDate(ws.getDate() + i);
        return weekRowHTML(cfg, d);
      }).join("")}</div>`;
    }
    return `<div class="pl-bar">
        <div class="pl-seg" role="group" aria-label="View"><button type="button" data-pl-mode="week" class="${mode === "week" ? "on" : ""}" aria-pressed="${mode === "week"}">Week</button><button type="button" data-pl-mode="month" class="${mode === "month" ? "on" : ""}" aria-pressed="${mode === "month"}">Month</button></div>
        <div class="pl-nav"><button type="button" class="pl-arrow" data-pl-nav="-1" aria-label="Previous">‹</button><strong>${title}</strong><button type="button" class="pl-arrow" data-pl-nav="1" aria-label="Next">›</button><button type="button" class="link-button" data-pl-nav="0">Today</button></div>
      </div>
      ${cfg.note ? `<p class="hint">${escapeHTML(cfg.note)}</p>` : ""}
      ${body}
      <p class="hint">${cfg.editable ? "Tap a day to see its requests, invites and hangouts, answer them, or change the day. Changes are saved automatically and your friends see this planner too." : "Tap any day to ask for a moment."}</p>`;
  }
  function renderMyPlanner() {
    const el = $("#plannerMine");
    if (el && state.user) el.innerHTML = plannerHTML(myPlannerCfg());
  }
  function renderFriendPlanner() {
    const el = $("#faPlanner"),
      fp = state.friendPlanner;
    if (!el || !fp) return;
    el.innerHTML = plannerHTML({
      owner: fp.id,
      template: fp.template,
      days: fp.days,
      hangs: fp.hangs,
      editable: false,
      note: fp.hidden
        ? "Nothing to show yet. Their availability may not be shared with you, or they haven't set it yet."
        : "",
    });
  }
  function renderPlanners() {
    renderMyPlanner();
    renderFriendPlanner();
  }

  // Saves one date. row = {status, guest_limit}, or null to go back to the usual week.
  async function saveDay(ymd, row, fromWeekRow) {
    const before = state.availDays[ymd];
    const apply = () => {
      if (fromWeekRow) {
        const el = $(`[data-pl-row="${ymd}"]`);
        if (el) {
          const tmp = document.createElement("div");
          tmp.innerHTML = weekRowHTML(myPlannerCfg(), new Date(`${ymd}T12:00`));
          el.replaceWith(tmp.firstElementChild);
        }
      } else renderMyPlanner();
      if (modalKind === "daysheet") renderDaySheet(ymd);
    };
    if (row) state.availDays[ymd] = row;
    else delete state.availDays[ymd];
    apply();
    setDayStatus("Saving…");
    try {
      await api.saveAvailabilityDay(ymd, row, me());
      setDayStatus("All changes saved");
    } catch (e) {
      console.error(e);
      if (before) state.availDays[ymd] = before;
      else delete state.availDays[ymd];
      apply();
      setDayStatus("Couldn't save");
      toast(errMsg(e, "Could not save that day."));
    }
  }
  const setDayStatus = (msg) => {
    const el = $("#saveStatus");
    if (el && modalKind === "daysheet") el.textContent = msg;
  };
  // What happened (or will happen) on one day: requests, invites, guests, hangouts.
  let daySheetYmd = null;
  const dsGuests = {}; // hangout id -> guest list, so re-drawing the sheet doesn't flicker
  const dsHangouts = (ymd) =>
    state.hangouts
      .filter((h) => {
        if (localYmd(h._start) !== ymd) return false;
        if (h.host_id === me()) return true;
        return (h.hangout_invites || []).some((i) => i.user_id === me());
      })
      .sort((a, b) => a._start - b._start);
  // Why can't I join this hangout? "" when I can (or I'm the host / already going).
  const fullReason = (h) => {
    if (h.host_id === me()) return "";
    const inv = (h.hangout_invites || []).find((i) => i.user_id === me());
    if (inv && inv.status === "going") return "";
    const sp = state.spots[h.id];
    if (!sp) return "";
    return sp.hangout_full
      ? "This hangout is full."
      : sp.day_full
        ? "This day is full."
        : "";
  };
  const dayTodo = (ymd) =>
    state.moments.filter(
      (m) =>
        m.status === "pending" &&
        m.proposed_by !== me() &&
        localYmd(new Date(m.starts_at)) === ymd,
    ).length +
    state.hangouts.filter(
      (h) =>
        h.host_id !== me() &&
        h._end >= new Date() &&
        localYmd(h._start) === ymd &&
        (h.hangout_invites || []).some(
          (i) => i.user_id === me() && i.status === "invited",
        ),
    ).length;
  const dsMoments = (ymd) =>
    state.moments
      .filter(
        (m) =>
          (m.status === "pending" || m.status === "declined") &&
          localYmd(new Date(m.starts_at)) === ymd,
      )
      .sort((a, b) => t(a.starts_at) - t(b.starts_at));
  function dsGuestsHTML(h) {
    const list = dsGuests[h.id];
    if (!list) return '<p class="hint">Loading guests…</p>';
    if (!list.length) return '<p class="hint">Nobody invited yet.</p>';
    const by = (st) => list.filter((g) => g.status === st);
    const part = (title, arr) =>
      arr.length
        ? `<div class="ds-group"><small>${title} · ${arr.length}</small><div class="ds-people">${arr
            .map((g) => {
              const p = person(g.user_id);
              return `<span class="ds-person" data-profile="${escapeHTML(g.user_id)}">${avatarImg(p)}${escapeHTML(p.display_name)}${g.comment ? `<em>“${escapeHTML(g.comment)}”</em>` : ""}</span>`;
            })
            .join("")}</div></div>`
        : "";
    return (
      part("Want to come", by("going")) +
      part("Invited, no answer yet", by("invited")) +
      part("Can't make it", by("declined"))
    );
  }
  function dsHangoutCard(h) {
    const past = h._end < new Date();
    const mine = h.host_id === me();
    const inv = (h.hangout_invites || []).find((i) => i.user_id === me());
    const host = escapeHTML(person(h.host_id).display_name);
    let role = "",
      actions = "",
      extra = "";
    const rsvp = (st, label, primary) =>
      `<button type="button" class="btn ${primary ? "btn-primary" : "btn-secondary"} btn-sm" data-rsvp="${escapeHTML(h.id)}:${st}">${label}</button>`;
    if (mine) {
      role = past ? "You hosted this" : "You're hosting";
      extra = `<div class="ds-guests" data-ds-guests="${escapeHTML(h.id)}">${dsGuestsHTML(h)}</div>`;
    } else if (inv && inv.status === "invited") {
      role = past
        ? `${host} invited you`
        : `${host} invited you. Will you come?`;
      const full = past ? "" : fullReason(h);
      if (!past && full)
        actions = `<p class="hint full-note">${full} You can join if someone cancels.</p><div class="moment-actions">${rsvp("declined", "Decline", false)}</div>`;
      else if (!past)
        actions = `<input class="rsvp-comment" maxlength="200" placeholder="Add a comment (optional)" aria-label="Optional comment"><div class="moment-actions">${rsvp("going", "Accept", true)}${rsvp("declined", "Decline", false)}</div>`;
    } else if (inv && inv.status === "going") {
      role = past
        ? `You went. Hosted by ${host}`
        : `You're going. Hosted by ${host}`;
      if (!past)
        actions = `<div class="moment-actions">${rsvp("declined", "Can't make it", false)}</div>`;
    } else if (inv && inv.status === "declined") {
      role = `You said no. Hosted by ${host}`;
      const full = past ? "" : fullReason(h);
      if (!past && full)
        actions = `<p class="hint full-note">${full} You can join if someone cancels.</p>`;
      else if (!past)
        actions = `<div class="moment-actions">${rsvp("going", "Actually, I'll come", true)}</div>`;
    }
    const tag = past
      ? "Past"
      : mine
        ? plannerTag(h)
        : inv && inv.status === "going"
          ? "Going"
          : inv && inv.status === "declined"
            ? "Declined"
            : "Invited";
    return `<div class="moment-item ds-card ${past ? "past" : ""}"><div class="moment-head"><div class="moment-copy"><strong>${escapeHTML(h.title)}</strong><span>${clock(h._start)} – ${clock(h._end)} · ${role}</span></div><span class="moment-badge">${tag}</span></div>${extra}${actions}<button type="button" class="link-button ds-open" data-event-id="${escapeHTML(h.id)}">Open details ›</button>${mine && !past ? `<button type="button" class="link-button ds-cancel" data-cancel-hangout="${escapeHTML(h.id)}">Cancel hangout</button>` : ""}</div>`;
  }
  async function dsLoadGuests(ymd) {
    const hosted = dsHangouts(ymd).filter(
      (h) => h.host_id === me() && !dsGuests[h.id],
    );
    for (const h of hosted) {
      try {
        const list = (await api.listGuests(h.id)) || [];
        await refreshProfiles(list.map((g) => g.user_id));
        dsGuests[h.id] = list;
      } catch (e) {
        console.warn("Could not load guests", e);
        dsGuests[h.id] = [];
      }
      if (modalKind !== "daysheet" || daySheetYmd !== ymd) return;
      const el = $(`[data-ds-guests="${h.id}"]`);
      if (el) el.innerHTML = dsGuestsHTML(h);
    }
  }
  function renderDaySheet(ymd) {
    const box = $("#daySheet");
    if (!box) return;
    daySheetYmd = ymd;
    const d = new Date(`${ymd}T12:00`);
    const info = dayInfo(d, state.availability, state.availDays);
    const past = ymd < localYmd(new Date());
    const hs = dsHangouts(ymd);
    const ms = dsMoments(ymd);
    const toAnswer = dayTodo(ymd);
    const bits = [];
    if (toAnswer) bits.push(`${plural(toAnswer, "thing")} to answer`);
    if (hs.length) bits.push(plural(hs.length, "hangout"));
    $("#daySub").textContent = bits.length
      ? bits.join(" · ")
      : "Nothing planned on this day.";
    const requests = ms.length
      ? `<div class="detail-panel"><strong>Requests</strong><div class="moment-list" style="margin-top:12px">${ms.map(momentCard).join("")}</div></div>`
      : "";
    const hangouts = hs.length
      ? `<div class="detail-panel"><strong>Hangouts</strong><div class="moment-list" style="margin-top:12px">${hs.map(dsHangoutCard).join("")}</div></div>`
      : "";
    const empty =
      !ms.length && !hs.length
        ? `<div class="empty-state">No requests, invites or hangouts on this day.</div>`
        : "";
    const settings = past
      ? ""
      : `<div class="detail-panel"><strong>Your availability this day</strong><p class="hint" style="margin:6px 0 12px">${info.custom ? "Set just for this day." : "Following your usual week. Change it to set this day only."}</p>
      <div class="form-row"><label class="field"><span>Status</span><select data-ds-status>${statusOptions(info.status)}</select></label><label class="field"><span>Maximum guests</span><input type="number" inputmode="numeric" data-ds-limit min="0" max="30" placeholder="No limit" value="${info.guest_limit || ""}"></label></div>
      <label class="field"><span>Friends can ask from (optional)</span><input type="time" data-ds-from value="${escapeHTML(info.available_from || "")}"></label>
      ${info.custom ? `<button type="button" class="link-button" data-pl-reset="${ymd}">Back to my usual week</button>` : ""}</div>`;
    box.innerHTML = requests + hangouts + empty + settings;
    dsLoadGuests(ymd);
  }
  function openDaySheet(ymd) {
    const d = new Date(`${ymd}T12:00`);
    const past = ymd < localYmd(new Date());
    Object.keys(dsGuests).forEach((k) => delete dsGuests[k]); // fresh guest lists each time it opens
    showModal(
      `<h2>${dayLong(d)}</h2><p class="modal-sub" id="daySub"></p><div id="daySheet"></div>
      <div class="modal-actions"><span class="save-status" id="saveStatus" role="status" aria-live="polite">${past ? "" : "Changes are saved automatically"}</span>${past ? "" : `<button type="button" class="btn btn-secondary" data-pl-plan="${ymd}">Plan a hangout</button>`}<button type="button" class="btn btn-primary" data-close>Done</button></div>`,
      { kind: "daysheet" },
    );
    renderDaySheet(ymd);
    $("#daySheet").addEventListener("change", (e) => {
      if (!e.target.closest("[data-ds-status],[data-ds-limit],[data-ds-from]"))
        return; // not a comment box
      const box = $("#daySheet");
      const status = $("[data-ds-status]", box).value;
      const limit = Math.max(
        0,
        Math.min(30, Number($("[data-ds-limit]", box).value) || 0),
      );
      saveDay(
        ymd,
        {
          status,
          guest_limit: limit,
          available_from: $("[data-ds-from]", box).value || null,
        },
        false,
      );
    });
  }
  // editing a row in the week view
  $("#plannerMine").addEventListener("change", (e) => {
    const row = e.target.closest("[data-pl-row]");
    if (
      !row ||
      !e.target.closest("[data-pl-status],[data-pl-limit],[data-pl-from]")
    )
      return;
    const limit = Math.max(
      0,
      Math.min(30, Number($("[data-pl-limit]", row).value) || 0),
    );
    saveDay(
      row.dataset.plRow,
      {
        status: $("[data-pl-status]", row).value,
        guest_limit: limit,
        available_from: $("[data-pl-from]", row).value || null,
      },
      true,
    );
  });

  const AVAIL_LABEL = {
    available: "Available",
    after_work: "Available",
    private: "Invite only",
  };
  async function loadAgendaInto(id, T) {
    let avail = [],
      hangs = [],
      hangErr = null;
    try {
      avail = await api.getAvailabilityOf(id);
    } catch (e) {
      console.warn("Could not load availability", e);
    }
    try {
      hangs = await api.listHangoutsOf(id);
    } catch (e) {
      console.warn("Could not load hangouts", e);
      hangErr = e;
    }
    let dayRows = [];
    if (T.planner) {
      try {
        dayRows = await api.getAvailabilityDaysOf(id);
      } catch (e) {
        console.warn("Could not load planner days", e);
      }
    }
    let fullSet = new Set(); // this friend's days that reached their max guests
    if (T.moment) {
      try {
        const end = new Date();
        end.setDate(end.getDate() + 13);
        fullSet = new Set(
          await api.fullDaysOf(id, localYmd(new Date()), localYmd(end)),
        );
      } catch (e) {
        console.warn("Could not load full days", e);
      }
      state.fullDays[id] = fullSet;
    }
    if (!T.live()) return; // the person closed or switched pages meanwhile
    const dmap = daysMap(dayRows);
    if (T.planner && $(T.planner)) {
      state.friendPlanner = {
        id,
        template: avail,
        days: dmap,
        hangs: hangs.map(asPlannerHang),
        hidden: !avail.length && !dayRows.length,
      };
      renderFriendPlanner();
    }
    const rows = Array.from(
      { length: 7 },
      (_, i) =>
        avail.find((a) => Number(a.day_of_week) === i) || {
          day_of_week: i,
          status: "not_available",
          guest_limit: 0,
        },
    );
    $(T.agenda).innerHTML = avail.length
      ? `<div class="agenda-week">${rows
          .map((a, i) => {
            const off = a.status === "not_available";
            const limit = Number(a.guest_limit) || 0;
            return `<div class="agenda-day ${off ? "" : "on"}"><b>${SHORT_DAYS[i]}</b><span>${off ? "Not available" : escapeHTML(AVAIL_LABEL[a.status] || "Available")}${!off && a.available_from ? ` · asks from ${escapeHTML(a.available_from)}` : ""}${!off && limit ? ` · up to ${plural(limit, "guest")}` : ""}</span></div>`;
          })
          .join("")}</div>`
      : id === me()
        ? "<p>Nothing yet. Set your weekly availability on the Agenda page.</p>"
        : "<p>Nothing to show. Their weekly availability may not be shared with you, or they haven't set it yet.</p>";
    if (T.moment && $(T.moment)) {
      state.momentAvail[id] = Object.fromEntries(
        rows.map((a, i) => [i, a.status]),
      );
      const hasAgenda = avail.length > 0;
      $(T.moment).innerHTML = `<div class="day-chips">${Array.from(
        { length: 14 },
        (_, i) => {
          const d = new Date();
          d.setDate(d.getDate() + i);
          const idx = (d.getDay() + 6) % 7;
          const st = dayInfo(d, avail, dmap).status;
          const off = hasAgenda && st === "not_available";
          const full = !off && fullSet.has(localYmd(d));
          const label = full ? "Full" : !hasAgenda ? "" : off ? "Busy" : "Free";
          return `<button type="button" class="day-chip ${off || full ? "off" : ""}" data-moment-day="${escapeHTML(id)}|${localYmd(d)}" title="${full ? "This day reached its maximum guests" : off ? "Marked as not available" : "Ask for this day"}"><b>${i === 0 ? "Today" : d.toLocaleDateString("en", { weekday: "short" })}</b><span>${d.getDate()} ${d.toLocaleDateString("en", { month: "short" })}</span><small>${label}</small></button>`;
        },
      ).join("")}</div>`;
    }
    $(T.hangouts).innerHTML = hangErr
      ? `<p>${escapeHTML(errMsg(hangErr, "Couldn't load hangouts."))}</p>`
      : hangs.length
        ? `<div class="profile-hangouts">${hangs
            .map((h) => {
              const d = new Date(h.starts_at),
                e = new Date(h.ends_at);
              const grp = state.groups.find((g) => g.id === h.group_id);
              return `<article class="event-card"><div class="date-tile"><strong>${d.getDate()}</strong><span>${d.toLocaleString("en", { month: "short" }).toUpperCase()}</span></div>
              <div class="event-copy"><div class="event-title-line"><h3>${escapeHTML(h.title)}</h3>${h.privacy === "private" ? '<span class="event-status private">Invite only</span>' : ""}</div>
              <p>${d.toLocaleString("en", { weekday: "short" })} · ${clock(d)} – ${clock(e)}${grp ? ` · ${escapeHTML(grp.name)}` : ""}${h.host_id && h.host_id !== id ? ` · hosted by ${h.host_id === me() ? "you" : escapeHTML(person(h.host_id).display_name)}` : ""}</p></div></article>`;
            })
            .join("")}</div>`
        : id === me()
          ? "<p>No upcoming hangouts yet.</p>"
          : "<p>No upcoming hangouts you can see.</p>";
  }

  const loadProfileAgenda = (id, kind) =>
    loadAgendaInto(id, {
      live: () => modalKind === kind,
      agenda: "#profileAgenda",
      hangouts: "#profileHangouts",
      moment: null,
    });

  /* ---------- Agenda page: your friends' agendas (sub pages) ---------- */
  function renderAgendaFriends() {
    const box = $("#agendaPeople");
    if (!box || !state.user) return;
    const list = state.socialError ? [] : friends();
    const chip = (attr, id, p, label, active, badge) =>
      `<button type="button" class="agenda-person ${active ? "active" : ""}" ${attr}="${escapeHTML(id)}" aria-pressed="${active}">${avatarImg(p, "avatar avatar-lg")}<span>${escapeHTML(label)}</span>${badge ? `<i class="agenda-badge">${badge}</i>` : ""}</button>`;
    box.innerHTML =
      chip(
        "data-agenda-back",
        me(),
        person(me()),
        "You",
        !state.agendaFriend,
        0,
      ) +
      list
        .map((f) => {
          const open = state.moments.filter(
            (m) => m.status === "pending" && momentOther(m) === f.id,
          ).length;
          return chip(
            "data-friend-agenda",
            f.id,
            person(f.id),
            person(f.id).display_name,
            state.agendaFriend === f.id,
            open,
          );
        })
        .join("") +
      (list.length
        ? ""
        : '<p class="agenda-empty">Add friends to see their agendas here.</p>');
  }
  function showAgendaMain() {
    state.agendaFriend = null;
    state.friendPlanner = null;
    $("#agendaMine").classList.remove("hidden");
    $("#agendaFriendView").classList.add("hidden");
    renderAgendaFriends();
  }
  function renderFriendRequests() {
    const id = state.agendaFriend;
    const el = $("#faRequests");
    if (!id || !el) return;
    const list = state.moments
      .filter(
        (m) =>
          momentOther(m) === id &&
          (m.status === "pending" ||
            (m.status === "declined" &&
              Date.now() - t(m.updated_at) < 14 * 864e5)),
      )
      .sort((a, b) => t(b.updated_at) - t(a.updated_at));
    $("#faRequestsPanel").classList.toggle("hidden", !list.length);
    el.innerHTML = list.map(momentCard).join("");
  }
  async function openFriendAgenda(id) {
    if (!friends().some((f) => f.id === id)) return;
    state.agendaFriend = id;
    navigate("agenda");
    state.agendaFriend = id; // navigate() resets to your own agenda
    const p = person(id);
    $("#agendaMine").classList.add("hidden");
    const view = $("#agendaFriendView");
    view.classList.remove("hidden");
    renderAgendaFriends();
    view.innerHTML = `<div class="page-intro"><div><p class="eyebrow">A FRIEND'S AGENDA</p><h1>${escapeHTML(p.display_name)}</h1><p class="muted">When ${escapeHTML(p.display_name)} is free, and what's planned. Pick a day to ask for a moment.</p></div><div style="display:flex;gap:8px"><button class="btn btn-secondary" data-profile="${escapeHTML(id)}">Profile</button><button class="btn btn-primary" data-friend-chat="${escapeHTML(id)}">Message</button></div></div>
      <section class="panel"><div class="panel-head"><div><h2>Ask for a moment</h2><p>Tap any day, this week or any month ahead. ${escapeHTML(p.display_name)} can accept, decline or suggest another time.</p></div></div><div id="faPlanner" class="planner"><p>Loading…</p></div></section>
      <section class="panel"><div class="panel-head"><div><h2>Usual week</h2></div></div><div id="faAgenda"><p>Loading…</p></div></section>
      <section class="panel"><div class="panel-head"><div><h2>Upcoming hangouts</h2><p>The ones you can see.</p></div></div><div id="faHangouts"><p>Loading…</p></div></section>
      <section class="panel hidden" id="faRequestsPanel"><div class="panel-head"><div><h2>Your requests with ${escapeHTML(p.display_name)}</h2></div></div><div id="faRequests" class="moment-list"></div></section>`;
    renderFriendRequests();
    loadAgendaInto(id, {
      live: () => state.agendaFriend === id && state.page === "agenda",
      agenda: "#faAgenda",
      hangouts: "#faHangouts",
      planner: "#faPlanner",
    });
  }
  async function showProfile(id) {
    const [fresh] = await api.getProfiles([id]);
    if (fresh) state.profiles[id] = fresh;
    const p = person(id),
      self = id === me();
    const fr = friends().find((f) => f.id === id);
    const kind = "profile:" + id;
    showModal(
      `<div class="profile-head">${avatarImg(p, "avatar avatar-xl")}<h2>${escapeHTML(p.display_name)}</h2>
      <p class="modal-sub">${escapeHTML(p.bio || (p.hidden ? "This profile is private." : self ? "You haven't written a short bio yet." : ""))}</p></div>
      ${self ? `<p class="hint" style="margin:0 0 14px;text-align:center;font-size:11px;line-height:1.55;color:var(--soft)">This is what others see when they open your profile.<br>Profile: ${state.profile && state.profile.profile_visibility === "everyone" ? "everyone on SetATime" : "friends only"} · Friends list: ${state.profile && state.profile.friends_visibility === "everyone" ? "everyone who can see your profile" : "friends only"} · Weekly availability: ${state.profile && state.profile.agenda_visibility === "only_me" ? "only you" : "friends only"}</p>` : ""}
      <div class="detail-panel"><strong>Weekly availability</strong><div id="profileAgenda"><p>Loading…</p></div></div>
      ${fr && !self ? `<div class="detail-panel"><strong>Ask for a moment</strong><p class="hint" style="margin:6px 0 10px">Open ${escapeHTML(p.display_name)}'s agenda page to pick a day and ask. ${escapeHTML(p.display_name)} can accept, decline or suggest another time.</p><button class="btn btn-primary btn-sm" data-friend-agenda="${escapeHTML(id)}">Open their agenda</button></div>` : ""}
      <div class="detail-panel"><strong>Upcoming hangouts</strong><div id="profileHangouts"><p>Loading…</p></div></div>
      <div class="detail-panel"><strong>Friends</strong><div id="profileFriends"><p>Loading…</p></div></div>
      <div class="modal-actions">${
        self
          ? '<button class="btn btn-secondary" data-action="open-settings">Edit profile</button>'
          : fr
            ? `<button class="btn btn-danger" data-remove-friend="${escapeHTML(fr.fid)}">Remove friend</button><button class="btn btn-primary" data-friend-chat="${escapeHTML(id)}">Message</button>`
            : ""
      }
        <button class="btn btn-secondary" data-close>Close</button></div>`,
      { kind },
    );
    if (p.hidden && !self) {
      $("#profileAgenda").innerHTML = $("#profileHangouts").innerHTML =
        "<p>This person keeps their profile private.</p>";
      $("#profileFriends").innerHTML =
        "<p>This person keeps their friends list private.</p>";
      return;
    }
    loadProfileAgenda(id, kind);
    const ids = (await api.listFriendIds(id)).filter((x) => x !== id);
    await refreshProfiles(ids);
    if (modalKind !== kind) return; // the person closed or switched dialogs meanwhile
    $("#profileFriends").innerHTML = ids.length
      ? `<p>${plural(ids.length, "friend")}</p><div class="chip-row">${ids.map((x) => `<span class="chip">${avatarImg(person(x))}${escapeHTML(person(x).display_name)}</span>`).join("")}</div>`
      : id === me()
        ? "<p>No friends yet. Add someone from the Friends page.</p>"
        : "<p>Nothing to show here. Their friends list may be private, or they may not have added anyone yet.</p>";
  }

  /* ==========================================================================
     MOMENT REQUESTS (ask a friend for a time, they accept / decline / suggest another)
     ========================================================================== */
  const pad2 = (n) => String(n).padStart(2, "0");
  const localYmd = (d) =>
    `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const momentOther = (m) =>
    m.requester_id === me() ? m.recipient_id : m.requester_id;
  const awaitingMe = () =>
    state.moments.filter(
      (m) => m.status === "pending" && m.proposed_by !== me(),
    );
  const momentSlot = (m) => {
    const a = new Date(m.starts_at),
      b = new Date(m.ends_at);
    return `${a.toLocaleDateString("en", { weekday: "short", day: "numeric", month: "short" })} · ${clock(a)} – ${clock(b)}`;
  };
  const momentSnapshot = () =>
    new Map(state.moments.map((m) => [m.id, m.updated_at]));

  async function loadMoments() {
    try {
      state.moments = (await api.listMomentRequests()) || [];
      state.momentsError = "";
    } catch (e) {
      console.warn("Moment requests unavailable", e);
      state.moments = [];
      state.momentsError = errMsg(e);
    }
  }
  function notifyMoments(before) {
    if (!DESKTOP.allowed() || !DESKTOP.away()) return;
    state.moments.forEach((m) => {
      if (before.get(m.id) === m.updated_at) return;
      if (Date.now() - t(m.updated_at) > 5 * 60 * 1000) return;
      const who = person(momentOther(m)).display_name;
      if (m.status === "pending" && m.proposed_by !== me()) {
        const counter = m.created_at !== m.updated_at;
        DESKTOP.show(
          counter ? "New time suggested" : "Moment request",
          `${who}: ${m.title} · ${momentSlot(m)}`,
          "moment-" + m.id,
          () => showNotifications(),
        );
      } else if (
        (m.status === "accepted" || m.status === "declined") &&
        m.proposed_by === me()
      ) {
        DESKTOP.show(
          m.status === "accepted" ? "Moment accepted" : "Moment declined",
          `${who} ${m.status === "accepted" ? "accepted" : "declined"} ${m.title} · ${momentSlot(m)}`,
          "moment-" + m.id,
          () => navigate("hangouts"),
        );
      }
    });
  }
  async function syncMomentsNow() {
    const before = momentSnapshot();
    await loadMoments();
    await refreshProfiles();
    notifyMoments(before);
    renderMoments();
    renderBadges();
    if (modalKind === "notifications") showNotifications();
    else if (modalKind === "daysheet" && daySheetYmd)
      renderDaySheet(daySheetYmd);
  }

  function momentCard(m) {
    const other = momentOther(m),
      p = person(other);
    const mine = m.proposed_by === me();
    let line,
      actions = "",
      badge = "";
    if (m.status === "pending" && !mine) {
      line = `${escapeHTML(p.display_name)} ${m.created_at === m.updated_at ? "asks for a moment" : "suggests another time"}`;
      actions = `<button class="btn btn-primary btn-sm" data-moment-accept="${escapeHTML(m.id)}">Accept</button><button class="btn btn-secondary btn-sm" data-moment-counter="${escapeHTML(m.id)}">Other time</button><button class="btn btn-secondary btn-sm" data-moment-decline="${escapeHTML(m.id)}">Decline</button>`;
    } else if (m.status === "pending") {
      line = `Waiting for ${escapeHTML(p.display_name)} to answer`;
      actions = `<button class="btn btn-secondary btn-sm" data-moment-cancel="${escapeHTML(m.id)}">Cancel request</button>`;
    } else {
      line = `With ${escapeHTML(p.display_name)}`;
      badge = `<span class="moment-badge ${m.status}">${m.status === "accepted" ? "Accepted" : m.status === "declined" ? "Declined" : "Cancelled"}</span>`;
    }
    return `<div class="moment-item"><div class="moment-head">${avatarImg(p)}<div class="moment-copy"><strong>${escapeHTML(m.title)}</strong><span>${line}</span></div>${badge}</div>
      <p class="moment-slot">${escapeHTML(momentSlot(m))}</p>${m.note ? `<p class="moment-note">“${escapeHTML(m.note)}”</p>` : ""}${actions ? `<div class="moment-actions">${actions}</div>` : ""}</div>`;
  }
  function renderMoments() {
    const panel = $("#momentPanel");
    if (!panel) return;
    const open = state.moments
      .filter((m) => m.status === "pending")
      .sort(
        (a, b) =>
          (a.proposed_by === me()) - (b.proposed_by === me()) ||
          t(a.starts_at) - t(b.starts_at),
      );
    // Accepted requests become a hangout and leave this list; cancelled ones are gone too.
    const done = state.moments
      .filter(
        (m) =>
          m.status === "declined" && Date.now() - t(m.updated_at) < 14 * 864e5,
      )
      .sort((a, b) => t(b.updated_at) - t(a.updated_at))
      .slice(0, 8);
    panel.classList.toggle("hidden", !open.length && !done.length);
    $("#momentList").innerHTML = [...open, ...done].map(momentCard).join("");
    renderAgendaFriends();
    renderFriendRequests();
  }
  async function afterMomentChange(message) {
    await loadCore();
    await syncMomentsNow();
    renderEvents("#homeEvents");
    renderEvents("#allEvents");
    renderStats();
    renderChecklist();
    renderMyPlanner();
    toast(message);
  }

  function momentDialog(kind, heading, sub, v, onDone) {
    const today = localYmd(new Date());
    showModal(
      `<h2>${heading}</h2><p class="modal-sub">${sub}</p>
      <form id="momentForm">${v.askTitle ? `<label class="field"><span>What would you like to do?</span><input name="title" maxlength="70" placeholder="Coffee, a walk, game night…"></label>` : ""}
      <div class="form-row"><label class="field"><span>Date</span><input name="date" type="date" min="${today}" value="${v.date}" required></label></div>
      <div class="form-row"><label class="field"><span>From</span><input name="start_time" type="time" value="${v.start}" required></label><label class="field"><span>Until</span><input name="end_time" type="time" value="${v.end}" required></label></div>
      <label class="field"><span>Message (optional)</span><input name="note" maxlength="200" placeholder="${escapeHTML(v.placeholder)}"></label>
      <p class="hint" id="momentHint">${v.hint || ""}</p>
      <div class="modal-actions"><button class="btn btn-secondary" type="button" data-close>Cancel</button><button class="btn btn-primary">${v.button}</button></div></form>`,
      { kind },
    );
    if (v.minFor)
      $("#momentForm input[name=date]").addEventListener("change", (e) => {
        const m = v.minFor(e.target.value);
        $("#momentHint").textContent = m
          ? `${v.who} takes requests from ${m} on this day.`
          : v.hint
            ? ""
            : "";
      });
    onSubmit($("#momentForm"), async (f) => {
      const start = new Date(`${f.get("date")}T${f.get("start_time")}`);
      let end = new Date(`${f.get("date")}T${f.get("end_time")}`);
      if (!(end > start)) end = new Date(end.getTime() + 864e5); // ends after midnight
      const minFrom = v.minFor ? v.minFor(f.get("date")) : null;
      if (minFrom && f.get("start_time") < minFrom)
        throw new Error(
          `${v.who} only takes requests from ${minFrom} on that day.`,
        );
      await onDone({
        title: v.askTitle ? String(f.get("title") || "").trim() : undefined,
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
        note: String(f.get("note") || "").trim(),
      });
    });
  }
  function askMoment(id, ymd) {
    const p = person(id);
    const idx = (new Date(`${ymd}T12:00`).getDay() + 6) % 7;
    const fp = state.friendPlanner;
    const off =
      fp && fp.id === id
        ? dayInfo(new Date(`${ymd}T12:00`), fp.template, fp.days).status ===
          "not_available"
        : state.momentAvail &&
          state.momentAvail[id] &&
          state.momentAvail[id][idx] === "not_available";
    const dayFrom = (day) => {
      if (!fp || fp.id !== id) return null;
      const di = dayInfo(new Date(`${day}T12:00`), fp.template, fp.days);
      return di.status === "not_available" ? null : di.available_from || null;
    };
    const from0 = dayFrom(ymd);
    momentDialog(
      "moment-new",
      `Ask ${escapeHTML(p.display_name)} for a moment`,
      `Pick the day and time. ${escapeHTML(p.display_name)} can accept, decline or suggest another time.`,
      {
        askTitle: true,
        date: ymd,
        start: from0 && from0 > "18:00" ? from0 : "18:00",
        end:
          from0 && from0 >= "18:00"
            ? `${String(Math.min(23, Number(from0.slice(0, 2)) + 2)).padStart(2, "0")}:${from0.slice(3)}`
            : "20:00",
        minFor: dayFrom,
        who: p.display_name,
        placeholder: "Anything you want to add",
        button: "Send request",
        hint: off
          ? `${escapeHTML(p.display_name)} marked this day as not available, but you can still ask.`
          : from0
            ? `${escapeHTML(p.display_name)} takes requests from ${from0} on this day.`
            : "",
      },
      async (rec) => {
        await api.requestMoment({ ...rec, recipient_id: id });
        closeModal();
        await syncMomentsNow();
        toast(`Request sent to ${p.display_name}.`);
      },
    );
  }
  function counterMoment(mid) {
    const m = state.moments.find((x) => x.id === mid);
    if (!m) return;
    const a = new Date(m.starts_at),
      b = new Date(m.ends_at);
    const hm = (d) => `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    momentDialog(
      "moment-counter",
      "Suggest another time",
      `${escapeHTML(person(momentOther(m)).display_name)} asked for ${escapeHTML(momentSlot(m))}. Pick the day and time that suits you better.`,
      {
        date: localYmd(a),
        start: hm(a),
        end: hm(b),
        placeholder: "For example: Tuesday works better for me",
        button: "Send suggestion",
      },
      async (rec) => {
        await api.respondMoment(mid, "counter", rec);
        closeModal();
        await syncMomentsNow();
        toast("Suggestion sent.");
      },
    );
  }

  /* ==========================================================================
     CHATS
     ========================================================================== */
  const conv = (id) => state.conversations.find((c) => c.id === id);
  function chatInfo(c) {
    const msgs = state.messages.filter((m) => m.conversation_id === c.id);
    const last = msgs.reduce(
      (a, m) => (!a || t(m.created_at) > t(a.created_at) ? m : a),
      null,
    );
    const mine = c.members.find((m) => m.user_id === me());
    const readAt = t(mine && mine.last_read_at);
    const unread = msgs.filter(
      (m) => m.sender_id !== me() && t(m.created_at) > readAt,
    ).length;
    return { last, unread };
  }
  const totalUnread = () =>
    state.conversations.reduce((n, c) => n + chatInfo(c).unread, 0);
  function chatTitle(c) {
    if (c.kind === "group") return c.title || "Group chat";
    const o = c.members.find((m) => m.user_id !== me());
    return o ? person(o.user_id).display_name : "Chat";
  }
  function chatAvatar(c) {
    if (c.kind === "group")
      return `<div class="avatar avatar-lg group-avatar">${escapeHTML(initials(c.title))}</div>`;
    const o = c.members.find((m) => m.user_id !== me());
    return avatarImg(o ? person(o.user_id) : null, "avatar avatar-lg");
  }

  function renderBadges() {
    const req = incoming().length,
      unread = state.socialError ? 0 : totalUnread();
    const set = (sel, n) =>
      $$(sel).forEach((b) => {
        b.textContent = n > 9 ? "9+" : n;
        b.classList.toggle("hidden", !n);
      });
    set(".js-friends-badge", req);
    set(".js-chats-badge", unread);
    $("#notificationDot").classList.toggle(
      "on",
      req + unread + pendingInvites().length + awaitingMe().length > 0,
    );
  }

  const groupAvatar = (g) =>
    g.image_url
      ? `<img class="avatar avatar-lg" src="${escapeHTML(g.image_url)}" alt="">`
      : `<div class="avatar avatar-lg group-avatar">${escapeHTML(initials(g.name))}</div>`;
  // Your friend groups, always one click away from the Chats page.
  function renderChatGroups() {
    const box = $("#chatGroups");
    if (!box) return;
    const gs = state.socialError ? [] : state.groups;
    box.innerHTML = gs.length
      ? `<p class="chat-groups-title">Friend groups</p>${gs
          .map(
            (g) =>
              `<button type="button" class="chat-group-row" data-group-chat="${escapeHTML(g.id)}">${groupAvatar(g)}<span class="chat-item-copy"><strong>${escapeHTML(g.name)}</strong><small>Open group chat</small></span></button>`,
          )
          .join("")}`
      : "";
  }
  function renderChatList() {
    renderChatGroups();
    const el = $("#chatList");
    if (state.socialError) {
      el.innerHTML = `<div class="empty-state">${escapeHTML(state.socialError)}</div>`;
      return;
    }
    const rows = state.conversations
      .map((c) => ({ c, ...chatInfo(c) }))
      .sort(
        (a, b) =>
          t(b.last ? b.last.created_at : b.c.created_at) -
          t(a.last ? a.last.created_at : a.c.created_at),
      );
    if (!rows.length) {
      el.innerHTML =
        '<div class="empty-state">No chats yet. Tap “New chat” to message a friend.</div>';
      return;
    }
    el.innerHTML = rows
      .map(({ c, last, unread }) => {
        const who =
          last && c.kind === "group" && last.sender_id !== me()
            ? firstName(person(last.sender_id).display_name) + ": "
            : "";
        const preview = last
          ? (last.sender_id === me() ? "You: " : who) + last.body
          : "No messages yet";
        return `<button class="chat-item ${c.id === state.activeChat ? "active" : ""} ${unread ? "unread" : ""}" data-chat-id="${escapeHTML(c.id)}">
        ${chatAvatar(c)}<span class="chat-item-copy"><strong>${escapeHTML(chatTitle(c))}</strong><small>${escapeHTML(preview)}</small></span>
        <span class="chat-item-meta"><span>${last ? stamp(last.created_at) : ""}</span>${unread ? `<b class="badge" style="margin:0">${unread > 9 ? "9+" : unread}</b>` : ""}</span></button>`;
      })
      .join("");
  }

  function emptyThread() {
    $("#chatThread").innerHTML =
      '<div class="thread-empty"><div class="empty-state">Pick a chat on the left, or start a new one.</div></div>';
  }
  function renderThreadShell() {
    const c = conv(state.activeChat);
    if (!c) {
      emptyThread();
      return;
    }
    const other = c.members.find((m) => m.user_id !== me());
    $("#chatThread").innerHTML = `<header class="thread-head">
        <button class="icon-btn thread-back" data-action="chat-back" aria-label="Back to chats">‹</button>
        ${chatAvatar(c)}
        <div class="thread-title"><strong>${escapeHTML(chatTitle(c))}</strong><small>${c.kind === "group" ? plural(c.members.length, "person") : "Friend"}</small></div>
        ${
          c.kind === "group"
            ? '<button class="btn btn-secondary btn-sm" data-action="chat-info">Members</button>'
            : other
              ? `<button class="btn btn-secondary btn-sm" data-profile="${escapeHTML(other.user_id)}">Profile</button>`
              : ""
        }
        <button class="btn btn-secondary btn-sm" data-action="chat-remove">Remove chat</button>
      </header>
      <div class="chat-messages" id="chatMessages" aria-live="polite"></div>
      <form class="composer" id="composer"><textarea id="composerInput" rows="1" maxlength="2000" placeholder="Write a message…" aria-label="Message"></textarea><button class="btn btn-primary" type="submit">Send</button></form>`;
  }

  function messageHTML(m, prev, c) {
    const mine = m.sender_id === me();
    const d = new Date(m.created_at);
    const newDay =
      !prev || new Date(prev.created_at).toDateString() !== d.toDateString();
    const showName =
      c.kind === "group" &&
      !mine &&
      (newDay || !prev || prev.sender_id !== m.sender_id);
    return (
      (newDay
        ? `<div class="day-sep">${escapeHTML(dayHeading(d))}</div>`
        : "") +
      `<div class="msg ${mine ? "mine" : "theirs"}">${showName ? `<small class="msg-name">${escapeHTML(person(m.sender_id).display_name)}</small>` : ""}` +
      `<div class="bubble">${escapeHTML(m.body).replace(/\n/g, "<br>")}</div><time class="msg-time" datetime="${escapeHTML(m.created_at)}">${clock(d)}</time></div>`
    );
  }
  function renderMessages() {
    const box = $("#chatMessages"),
      c = conv(state.activeChat);
    if (!box || !c) return;
    box.innerHTML = state.chatMessages.length
      ? state.chatMessages
          .map((m, i) => messageHTML(m, state.chatMessages[i - 1], c))
          .join("")
      : '<div class="empty-state" style="margin:auto">No messages yet. Say hi!</div>';
    box.scrollTop = box.scrollHeight;
  }
  function appendMessages(fresh) {
    const box = $("#chatMessages"),
      c = conv(state.activeChat);
    if (!box || !c) return;
    const nearBottom =
      box.scrollHeight - box.scrollTop - box.clientHeight < 140;
    const placeholder = box.querySelector(".empty-state");
    if (placeholder) placeholder.remove();
    fresh.forEach((m) => {
      const i = state.chatMessages.findIndex((x) => x.id === m.id);
      box.insertAdjacentHTML(
        "beforeend",
        messageHTML(m, state.chatMessages[i - 1], c),
      );
    });
    if (nearBottom || fresh.some((m) => m.sender_id === me()))
      box.scrollTop = box.scrollHeight;
  }

  async function openChat(cid) {
    if (!conv(cid)) {
      toast("That chat isn't available any more.");
      return;
    }
    navigate("chats");
    state.activeChat = cid;
    state.chatMessages = [];
    $("#chatLayout").classList.add("thread-open");
    renderThreadShell();
    renderChatList();
    renderMessages();
    const list = await api.listMessages(cid, 100);
    if (state.activeChat !== cid) return;
    state.chatMessages = list;
    await refreshProfiles();
    renderMessages();
    maybeMarkRead();
    const input = $("#composerInput");
    if (input && window.matchMedia("(min-width:821px)").matches) input.focus();
  }
  function closeThread() {
    state.activeChat = null;
    state.chatMessages = [];
    $("#chatLayout").classList.remove("thread-open");
    emptyThread();
    renderChatList();
  }
  async function syncActiveThread() {
    const cid = state.activeChat;
    const list = await api.listMessages(cid, 100);
    if (cid !== state.activeChat) return;
    const known = new Set(state.chatMessages.map((m) => m.id));
    const fresh = list.filter((m) => !known.has(m.id));
    if (!fresh.length) return;
    state.chatMessages = list;
    await refreshProfiles();
    appendMessages(fresh);
    maybeMarkRead();
  }
  function maybeMarkRead() {
    const cid = state.activeChat;
    if (!cid || state.page !== "chats" || document.hidden) return;
    const c = conv(cid),
      mine = c && c.members.find((m) => m.user_id === me());
    if (!mine || !chatInfo(c).unread) return;
    mine.last_read_at = new Date().toISOString();
    renderChatList();
    renderBadges();
    api.markRead(cid).catch((e) => console.error(e));
  }

  // Composer: Enter sends, Shift+Enter makes a new line.
  const thread = $("#chatThread");
  thread.addEventListener("submit", async (e) => {
    if (e.target.id !== "composer") return;
    e.preventDefault();
    const input = $("#composerInput"),
      cid = state.activeChat;
    const body = input.value.trim();
    if (!body || !cid) return;
    const button = $("#composer button");
    input.disabled = button.disabled = true;
    try {
      const m = await api.sendMessage(cid, body, me());
      if (cid === state.activeChat) {
        input.value = "";
        input.style.height = "";
        if (!state.chatMessages.some((x) => x.id === m.id))
          state.chatMessages.push(m);
        if (!state.messages.some((x) => x.id === m.id)) state.messages.push(m);
        appendMessages([m]);
        renderChatList();
      }
    } catch (err) {
      console.error(err);
      toast(errMsg(err, "Could not send your message."));
    } finally {
      input.disabled = button.disabled = false;
      input.focus();
    }
  });
  thread.addEventListener("keydown", (e) => {
    if (
      e.target.id === "composerInput" &&
      e.key === "Enter" &&
      !e.shiftKey &&
      !e.isComposing
    ) {
      e.preventDefault();
      $("#composer").requestSubmit();
    }
  });
  thread.addEventListener("input", (e) => {
    if (e.target.id === "composerInput") {
      e.target.style.height = "auto";
      e.target.style.height = Math.min(e.target.scrollHeight, 120) + "px";
    }
  });

  async function startChatWith(friendId) {
    closeModal();
    const cid = await api.startDirect(friendId);
    await syncSocial();
    await openChat(cid);
  }

  function newChatModal() {
    const list = friends();
    const groupsBlock = state.groups.length
      ? `<div class="detail-panel" style="margin-bottom:14px"><strong>Your friend groups</strong><div class="people-list" style="margin-top:10px">${state.groups
          .map(
            (g) =>
              `<div class="person-row">${groupAvatar(g)}<div class="person-copy"><strong>${escapeHTML(g.name)}</strong><small>${plural((g.group_members || []).length || 1, "member")}</small></div><div class="person-actions"><button type="button" class="btn btn-primary btn-sm" data-group-chat="${escapeHTML(g.id)}">Open chat</button></div></div>`,
          )
          .join("")}</div></div>`
      : "";
    if (!list.length) {
      showModal(`<h2>New chat</h2><p class="modal-sub">Chats are for friends. Add someone first, then message them here.</p>${groupsBlock}
        <div class="modal-actions"><button class="btn btn-secondary" data-close>Close</button><button class="btn btn-primary" data-action="add-friend">Add a friend</button></div>`);
      return;
    }
    showModal(`<h2>New chat</h2>${groupsBlock}<p class="modal-sub">Pick one friend for a private chat, or two or more for a group chat.</p>
      <form id="chatForm"><div class="pick-list">${list.map((f) => `<label class="pick-row"><input type="checkbox" name="friend" value="${escapeHTML(f.id)}">${avatarImg(person(f.id))}<span>${escapeHTML(person(f.id).display_name)}</span></label>`).join("")}</div>
      <label class="field hidden" id="groupNameField"><span>Group chat name</span><input name="title" maxlength="60" placeholder="Weekend plans"></label>
      <div class="modal-actions"><button class="btn btn-secondary" type="button" data-close>Cancel</button><button class="btn btn-primary" id="chatSubmit" disabled>Start chat</button></div></form>`);
    const form = $("#chatForm");
    form.addEventListener("change", () => {
      const n = $$('input[name="friend"]:checked', form).length;
      $("#groupNameField").classList.toggle("hidden", n < 2);
      form.elements.title.required = n >= 2;
      $("#chatSubmit").disabled = n === 0;
      $("#chatSubmit").textContent =
        n >= 2 ? "Create group chat" : "Start chat";
    });
    onSubmit(form, async (f) => {
      const ids = f.getAll("friend");
      if (!ids.length) throw new Error("Pick at least one friend.");
      const cid =
        ids.length === 1
          ? await api.startDirect(ids[0])
          : await api.createGroupChat(String(f.get("title") || "").trim(), ids);
      await syncSocial();
      closeModal();
      await openChat(cid);
    });
  }

  function chatInfoModal() {
    const c = conv(state.activeChat);
    if (!c) return;
    const admin = c.members.some(
      (m) => m.user_id === me() && m.role === "admin",
    );
    const inChat = new Set(c.members.map((m) => m.user_id));
    const addable = friends().filter((f) => !inChat.has(f.id));
    showModal(`<h2>${escapeHTML(chatTitle(c))}</h2><p class="modal-sub">${plural(c.members.length, "person")} in this group chat</p>
      <div class="people-list">${c.members.map((m) => personRow(m.user_id, m.role === "admin" ? '<span class="event-status private">Admin</span>' : admin ? `<button class="btn btn-secondary btn-sm" data-chat-remove="${escapeHTML(c.id)}:${escapeHTML(m.user_id)}">Remove</button>` : "")).join("")}</div>
      ${!addable.length ? `<p style="margin:14px 0 0;font-size:12px;line-height:1.5;color:var(--soft)">${friends().length ? "All your friends are already in this chat." : "Add some friends first, then you can bring them into this chat."}</p>` : ""}
      ${addable.length ? `<form id="addMembersForm" style="margin-top:18px"><strong style="font-size:12px">Add friends</strong><div class="pick-list">${addable.map((f) => `<label class="pick-row"><input type="checkbox" name="friend" value="${escapeHTML(f.id)}">${avatarImg(person(f.id))}<span>${escapeHTML(person(f.id).display_name)}</span></label>`).join("")}</div><button class="btn btn-primary btn-sm">Add selected</button></form>` : ""}
      <div class="modal-actions">${admin ? '<button class="btn btn-danger" data-action="delete-chat">Delete chat</button>' : ""}<button class="btn btn-danger" data-action="leave-chat">Leave chat</button><button class="btn btn-secondary" data-close>Done</button></div>`);
    const form = $("#addMembersForm");
    if (form)
      onSubmit(form, async (f) => {
        const ids = f.getAll("friend");
        if (!ids.length) throw new Error("Pick at least one friend to add.");
        await api.addMembers(c.id, ids);
        await syncSocial();
        chatInfoModal();
        toast("People added.");
      });
  }
  // The trash button in a chat: private chats are deleted, group chats offer leave / delete.
  function removeChat() {
    const c = conv(state.activeChat);
    if (!c) return;
    if (c.kind !== "group") return deleteChat();
    const admin = c.members.some(
      (m) => m.user_id === me() && m.role === "admin",
    );
    const g = c.group_id && state.groups.find((x) => x.id === c.group_id);
    showModal(`<h2>Remove “${escapeHTML(chatTitle(c))}”</h2>
      <p class="modal-sub">${g ? `This is the chat of your group “${escapeHTML(g.name)}”. You stay in the group and can open the chat again from the group.` : "Choose what should happen with this group chat."}</p>
      <div class="detail-panel"><strong>Leave chat</strong><p class="hint" style="margin:6px 0 10px">It disappears for you. Everyone else keeps it.</p><button class="btn btn-secondary btn-sm" data-action="leave-chat">Leave chat</button></div>
      <div class="detail-panel"><strong>Delete for everyone</strong>${admin ? '<p class="hint" style="margin:6px 0 10px">All messages are removed for all members. This can\'t be undone.</p><button class="btn btn-danger btn-sm" data-action="delete-chat">Delete for everyone</button>' : '<p class="hint" style="margin:6px 0 0">Only group admins can delete a chat for everyone.</p>'}</div>
      <div class="modal-actions"><button class="btn btn-secondary" data-close>Cancel</button></div>`);
  }
  async function deleteChat() {
    const c = conv(state.activeChat);
    if (
      !c ||
      !confirm(
        c.kind === "group"
          ? `Delete “${chatTitle(c)}” for everyone? All its messages are removed and this can't be undone.`
          : `Delete your chat with ${chatTitle(c)}? The messages are removed for both of you and this can't be undone.`,
      )
    )
      return;
    await api.deleteChat(c.id);
    closeModal();
    closeThread();
    await syncSocial();
    toast("Chat deleted.");
  }
  async function leaveChat() {
    const c = conv(state.activeChat);
    if (
      !c ||
      !confirm(`Leave “${chatTitle(c)}”? You won't get its messages any more.`)
    )
      return;
    await api.leaveChat(c.id, me());
    closeModal();
    closeThread();
    await syncSocial();
    toast("You left the chat.");
  }

  /* ---------- notifications ---------- */
  function showNotifications() {
    const inc = incoming();
    const unread = state.socialError
      ? []
      : state.conversations
          .map((c) => ({ c, n: chatInfo(c).unread }))
          .filter((x) => x.n > 0);
    const invites = pendingInvites();
    let html = `<h2>Notifications</h2><p class="modal-sub">${inc.length || unread.length || invites.length || awaitingMe().length ? "Here's what's new." : "You're all caught up."}</p>`;
    if (DESKTOP.supported && Notification.permission === "default")
      html += `<div class="detail-panel"><strong>Desktop notifications</strong><p class="hint" style="margin:6px 0 10px">Get a pop-up on this computer when something new arrives while SetATime is in another tab or window.</p><button class="btn btn-primary btn-sm" data-action="enable-desktop-notify">Turn on</button></div>`;
    if (state.socialError)
      html += `<div class="empty-state">${escapeHTML(state.socialError)}</div>`;
    else if (
      !inc.length &&
      !unread.length &&
      !invites.length &&
      !awaitingMe().length
    )
      html +=
        '<div class="empty-state">Friend requests, hangout invites and new messages will show up here.</div>';
    if (invites.length) {
      html += `<div class="detail-panel"><strong>Hangout invites</strong><div class="people-list" style="margin-top:12px">${invites
        .map(
          (h) =>
            `<div class="invite-item"><div class="person-row">${avatarImg(person(h.host_id))}<div class="person-copy"><strong>${escapeHTML(h.title)}</strong><small>${escapeHTML(person(h.host_id).display_name)} · ${h._start.toLocaleString("en", { weekday: "short" })} ${clock(h._start)}</small></div><div class="person-actions">${fullReason(h) ? `<span class="full-badge" title="${escapeHTML(fullReason(h))} You can join if someone cancels.">Full</span>` : `<button class="btn btn-primary btn-sm" data-rsvp="${escapeHTML(h.id)}:going">Going</button>`}<button class="btn btn-secondary btn-sm" data-rsvp="${escapeHTML(h.id)}:declined">Can't make it</button></div></div>${fullReason(h) ? "" : `<input class="rsvp-comment" maxlength="200" placeholder="Add a comment (optional)" aria-label="Optional comment">`}</div>`,
        )
        .join("")}</div></div>`;
    }
    if (awaitingMe().length)
      html += `<div class="detail-panel"><strong>Moment requests</strong><div class="moment-list" style="margin-top:12px">${awaitingMe().map(momentCard).join("")}</div></div>`;
    if (inc.length) {
      html += `<div class="detail-panel"><strong>Friend requests</strong><div class="people-list" style="margin-top:12px">${inc
        .map((f) =>
          personRow(
            f.requester_id,
            `<button class="btn btn-primary btn-sm" data-accept="${escapeHTML(f.id)}">Accept</button><button class="btn btn-secondary btn-sm" data-decline="${escapeHTML(f.id)}">Decline</button>`,
          ),
        )
        .join("")}</div></div>`;
    }
    if (unread.length) {
      html += `<div class="detail-panel"><strong>Unread messages</strong><div class="people-list" style="margin-top:12px">${unread
        .map(
          ({ c, n }) =>
            `<div class="person-row">${chatAvatar(c)}<div class="person-copy"><strong>${escapeHTML(chatTitle(c))}</strong><small>${plural(n, "new message")}</small></div><div class="person-actions"><button class="btn btn-secondary btn-sm" data-open-chat="${escapeHTML(c.id)}">Open</button></div></div>`,
        )
        .join("")}</div></div>`;
    }
    html +=
      '<div class="modal-actions"><button class="btn btn-primary" data-close>Close</button></div>';
    showModal(html, { kind: "notifications" });
  }

  /* ==========================================================================
     HANGOUTS AND GROUPS (create + details)
     ========================================================================== */
  function createHangout(presetYmd) {
    const today = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4)
      .toISOString()
      .slice(0, 10);
    const pick =
      typeof presetYmd === "string" &&
      /^\d{4}-\d{2}-\d{2}$/.test(presetYmd) &&
      presetYmd >= today
        ? presetYmd
        : today;
    showModal(`<h2>Create a hangout</h2><p class="modal-sub">Set the details and choose who to invite.</p>
      <form id="hangoutForm"><label class="field"><span>Hangout name</span><input name="title" maxlength="70" placeholder="Friday chill, game night…" required></label>
      <div class="form-row"><label class="field"><span>Date</span><input name="date" type="date" min="${today}" value="${pick}" required></label><label class="field"><span>Maximum guests</span><input name="guest_limit" type="number" min="1" max="50" value="5" required></label></div>
      <div class="form-row"><label class="field"><span>Starts</span><input name="start_time" type="time" value="19:00" required></label><label class="field"><span>Ends</span><input name="end_time" type="time" value="23:00" required></label></div>
      <label class="field"><span>Who's invited?</span><select name="audience"><option value="friends">All my friends</option><option value="specific">Specific friends</option>${state.groups.length ? '<option value="group">A friend group</option>' : ""}</select></label>
      <div id="audSpecific" class="hidden">${
        friends().length
          ? `<div class="pick-list">${friends()
              .map(
                (f) =>
                  `<label class="pick-row"><input type="checkbox" name="friend" value="${escapeHTML(f.id)}">${avatarImg(person(f.id))}<span>${escapeHTML(person(f.id).display_name)}</span></label>`,
              )
              .join("")}</div>`
          : '<p style="margin:0;font-size:12px;color:var(--soft)">Add some friends first, then you can pick who to invite.</p>'
      }</div>
      <label class="field hidden" id="audGroup"><span>Group</span><select name="group_id">${state.groups.map((g) => `<option value="${escapeHTML(g.id)}">${escapeHTML(g.name)}</option>`).join("")}</select></label>
      <p id="audHint" style="margin:0;font-size:12px;line-height:1.5;color:var(--soft)">Every friend you have now gets an invitation and can answer going or not.</p>
      <div class="modal-actions"><button class="btn btn-secondary" type="button" data-close>Cancel</button><button class="btn btn-primary">Create hangout</button></div></form>`);
    const syncAudience = () => {
      const a = $("#hangoutForm select[name=audience]").value;
      $("#audSpecific").classList.toggle("hidden", a !== "specific");
      $("#audGroup").classList.toggle("hidden", a !== "group");
      $("#audHint").textContent =
        a === "friends"
          ? "Every friend you have now gets an invitation and can answer going or not."
          : a === "specific"
            ? "Only the friends you tick get an invitation. Nobody else can see this hangout."
            : "Everyone in the group gets an invitation.";
    };
    $("#hangoutForm select[name=audience]").addEventListener(
      "change",
      syncAudience,
    );
    onSubmit($("#hangoutForm"), async (f) => {
      const audience = f.get("audience");
      const group =
        audience === "group"
          ? state.groups.find((g) => g.id === f.get("group_id"))
          : null;
      let inviteIds = [];
      if (audience === "friends") inviteIds = friends().map((x) => x.id);
      else if (audience === "specific") {
        inviteIds = f.getAll("friend");
        if (!inviteIds.length)
          throw new Error("Pick at least one friend to invite.");
      } else {
        if (!group) throw new Error("Pick a group to invite.");
        inviteIds = (group.group_members || [])
          .map((m) => m.user_id)
          .filter((id) => id !== me());
      }
      const start = new Date(`${f.get("date")}T${f.get("start_time")}`);
      let end = new Date(`${f.get("date")}T${f.get("end_time")}`);
      if (!(end > start)) end = new Date(end.getTime() + 864e5); // ends after midnight
      const saved = await api.createHangout(
        {
          title: String(f.get("title")).trim(),
          starts_at: start.toISOString(),
          ends_at: end.toISOString(),
          guest_limit: Number(f.get("guest_limit")),
          privacy:
            audience === "specific"
              ? "private"
              : audience === "group"
                ? "group"
                : "friends",
          group_id: group ? group.id : null,
        },
        me(),
      );
      let invited = 0,
        inviteError = null;
      if (inviteIds.length) {
        try {
          invited = await api.inviteToHangout(saved.id, inviteIds);
        } catch (e) {
          console.warn("Could not send invitations", e);
          inviteError = e;
        }
      }
      await loadCore();
      await refreshProfiles();
      closeModal();
      renderAll();
      navigate("hangouts");
      toast(
        inviteError
          ? "Hangout created, but invitations failed: " + errMsg(inviteError)
          : invited
            ? `Hangout created. ${plural(invited, "friend")} invited.`
            : "Your hangout has been created.",
      );
    });
  }
  function showHangout(h) {
    const d = h._start;
    const ico = (path) =>
      `<b class="detail-ico"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg></b>`;
    const ICON_DATE =
      '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 11h18"/>';
    const ICON_SPOTS =
      '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.4c2 .7 3.5 2.6 3.5 5.6"/>';
    const ICON_HOST =
      '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/>';
    const ICON_AUDIENCE =
      '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z"/>';
    const audience =
      h.privacy === "private"
        ? "Only invited friends"
        : h.privacy === "friends"
          ? "All friends"
          : `Group: ${escapeHTML(h.group_name)}`;
    showModal(
      `<h2>${escapeHTML(h.title)}</h2><p class="modal-sub">Hangout details</p><div class="detail-stack">
      <div class="detail-row">${ico(ICON_DATE)}<span>${d.toLocaleDateString("en", { weekday: "long", day: "numeric", month: "long" })} · ${clock(h._start)} – ${clock(h._end)}</span></div>
      <div class="detail-row">${ico(ICON_SPOTS)}<span>Up to ${plural(Number(h.guest_limit) || 0, "person").replace(/^0 /, "— ")}</span></div>
      ${h.host_id && h.host_id !== me() ? `<div class="detail-row">${ico(ICON_HOST)}<span>Hosted by ${escapeHTML(person(h.host_id).display_name)}</span></div>` : ""}
      <div class="detail-row">${ico(ICON_AUDIENCE)}<span>${audience}</span></div>
      <div class="detail-panel"><strong>Guests</strong><div id="hangoutGuests"><p>Loading…</p></div></div>
      <div id="hangoutRsvp"></div><div id="hangoutInviteMore"></div></div>
      <div class="modal-actions">${h.host_id === me() && h._end >= new Date() ? `<button class="btn btn-danger" data-cancel-hangout="${escapeHTML(h.id)}">Cancel hangout</button>` : ""}<button class="btn btn-primary" data-close>Done</button></div>`,
      { kind: "hangout:" + h.id },
    );
    loadHangoutGuests(h);
  }
  async function loadHangoutGuests(h) {
    const kind = "hangout:" + h.id;
    const isHost = h.host_id === me();
    let guests = [];
    try {
      guests = await api.listGuests(h.id);
    } catch (e) {
      if (modalKind === kind)
        $("#hangoutGuests").innerHTML =
          `<p>${escapeHTML(errMsg(e, "Couldn't load the guest list."))}</p>`;
      return;
    }
    await refreshProfiles(guests.map((g) => g.user_id));
    if (modalKind !== kind) return; // the person closed or switched dialogs meanwhile
    const going = guests.filter((g) => g.status === "going");
    const invited = guests.filter((g) => g.status === "invited");
    const declined = guests.filter((g) => g.status === "declined");
    const limit = Number(h.guest_limit) || 0;
    const guestRow = (g) => {
      const p = person(g.user_id);
      return `<div class="person-row guest-row" data-profile="${escapeHTML(g.user_id)}" title="Open profile">${avatarImg(p, "avatar avatar-lg")}<div class="person-copy"><strong>${escapeHTML(p.display_name)}</strong>${g.comment ? `<small class="guest-comment">“${escapeHTML(g.comment)}”</small>` : ""}</div></div>`;
    };
    const group = (title, list) =>
      list.length
        ? `<p style="margin:14px 0 8px;font-size:11px;color:var(--soft)">${title} · ${list.length}</p><div class="people-list">${list.map(guestRow).join("")}</div>`
        : "";
    $("#hangoutGuests").innerHTML =
      going.length || invited.length || declined.length
        ? group("Going", going) +
          (isHost
            ? group("Invited, no answer yet", invited) +
              group("Can't make it", declined)
            : "")
        : '<p style="color:var(--soft)">No one yet.</p>';
    // answer buttons for guests
    const mine = guests.find((g) => g.user_id === me());
    if (!isHost && h._end >= new Date()) {
      const status = mine ? mine.status : null;
      let fullNote = "";
      if (status !== "going") {
        if (limit && going.length >= limit) fullNote = "This hangout is full.";
        else {
          try {
            const sp = (await api.hangoutSpots([h.id]))[h.id];
            if (sp && sp.hangout_full) fullNote = "This hangout is full.";
            else if (sp && sp.day_full) fullNote = "This day is full.";
          } catch (e) {}
        }
        if (modalKind !== kind) return;
      }
      $("#hangoutRsvp").innerHTML = fullNote
        ? `<div class="detail-panel"><strong>${fullNote}</strong><p class="hint" style="margin:6px 0 12px">You can join if someone cancels.</p>${status === "declined" ? "" : `<button class="btn btn-secondary btn-sm" data-rsvp="${escapeHTML(h.id)}:declined">Can't make it</button>`}</div>`
        : `<div class="detail-panel"><strong>${status === "going" ? "You're going" : status === "declined" ? "You can't make it" : "Will you join?"}</strong><input class="rsvp-comment" maxlength="200" placeholder="Add a comment (optional)" aria-label="Optional comment" value="${escapeHTML((mine && mine.comment) || "")}">${status ? '<p style="margin:8px 0 0;font-size:11px;color:var(--soft)">Press an answer again to save a changed comment.</p>' : ""}<div class="modal-actions" style="justify-content:flex-start;margin-top:12px"><button class="btn ${status === "declined" ? "btn-secondary" : "btn-primary"} btn-sm" aria-pressed="${status === "going"}" data-rsvp="${escapeHTML(h.id)}:going">${status === "going" ? "✓ " : ""}Going</button><button class="btn ${status === "declined" ? "btn-primary" : "btn-secondary"} btn-sm" aria-pressed="${status === "declined"}" data-rsvp="${escapeHTML(h.id)}:declined">${status === "declined" ? "✓ " : ""}Can't make it</button></div></div>`;
    }
    // host: invite more friends
    if (isHost && h._end >= new Date()) {
      const already = new Set(guests.map((g) => g.user_id));
      const more = friends().filter((f) => !already.has(f.id));
      if (more.length) {
        $("#hangoutInviteMore").innerHTML =
          `<form id="inviteMoreForm" class="detail-panel"><strong>Invite more friends</strong><div class="pick-list">${more.map((f) => `<label class="pick-row"><input type="checkbox" name="friend" value="${escapeHTML(f.id)}">${avatarImg(person(f.id))}<span>${escapeHTML(person(f.id).display_name)}</span></label>`).join("")}</div><div class="modal-actions" style="justify-content:flex-start"><button class="btn btn-primary btn-sm">Invite selected</button><button type="button" class="btn btn-secondary btn-sm" data-invite-all="${escapeHTML(h.id)}">Invite all</button></div></form>`;
        onSubmit($("#inviteMoreForm"), async (f) => {
          const ids = f.getAll("friend");
          if (!ids.length)
            throw new Error("Pick at least one friend to invite.");
          const n = await api.inviteToHangout(h.id, ids);
          await refreshHangoutView(h.id);
          toast(
            n
              ? `${plural(n, "friend")} invited.`
              : "They were already invited.",
          );
        });
      }
    }
  }
  async function refreshHangoutView(id) {
    await loadCore();
    await refreshProfiles();
    renderEvents("#homeEvents");
    renderEvents("#allEvents");
    renderStats();
    renderBadges();
    const h = state.hangouts.find((x) => x.id === id);
    if (h) showHangout(h);
    else closeModal();
  }
  // The host cancels a hangout: it disappears for everyone who was invited.
  async function cancelHangoutAction(id) {
    const h = state.hangouts.find((x) => x.id === id);
    if (!h || h.host_id !== me()) return;
    if (
      !confirm(
        `Cancel “${h.title}”? It disappears for everyone you invited. This can't be undone.`,
      )
    )
      return;
    await api.cancelHangout(id);
    const wasDaySheet = modalKind === "daysheet";
    await loadCore();
    await refreshProfiles();
    renderEvents("#homeEvents");
    renderEvents("#allEvents");
    renderStats();
    renderBadges();
    renderMyPlanner();
    if (wasDaySheet && daySheetYmd) renderDaySheet(daySheetYmd);
    else closeModal();
    toast("Hangout cancelled.");
  }
  async function answerInvite(value, el) {
    const [id, status] = value.split(":");
    const box = el && el.closest(".invite-item, #hangoutRsvp, .ds-card");
    const input = box && box.querySelector(".rsvp-comment");
    await api.respondToHangout(id, status, input ? input.value : "");
    const wasNotifications = modalKind === "notifications";
    const wasDaySheet = modalKind === "daysheet";
    await loadCore();
    await refreshProfiles();
    renderEvents("#homeEvents");
    renderEvents("#allEvents");
    renderStats();
    renderBadges();
    renderMyPlanner();
    if (wasNotifications) showNotifications();
    else if (wasDaySheet) {
      if (modalKind === "daysheet" && daySheetYmd) renderDaySheet(daySheetYmd);
    } else {
      const h = state.hangouts.find((x) => x.id === id);
      if (h) showHangout(h);
    }
    toast(status === "going" ? "You're going." : "Got it, you can't make it.");
  }
  function createGroup() {
    showModal(`<h2>Create a group</h2><p class="modal-sub">Bring one of your friend circles together.</p>
      <form id="groupForm"><label class="field"><span>Group name</span><input name="name" maxlength="50" placeholder="Best friends, school crew…" required></label>
      <label class="field"><span>Short description (optional)</span><input name="description" maxlength="120" placeholder="Your favourite people"></label>
      <label class="field"><span>Group picture (optional)</span><input name="image" type="file" accept="image/*"></label>
      <div class="modal-actions"><button class="btn btn-secondary" type="button" data-close>Cancel</button><button class="btn btn-primary">Create group</button></div></form>`);
    onSubmit($("#groupForm"), async (f) => {
      let image_url = null;
      const file = f.get("image");
      if (file && file.size)
        image_url = await api.uploadImage(
          me(),
          "group",
          await resizeImage(file, 900),
        );
      const saved = await api.createGroup(
        {
          name: String(f.get("name")).trim(),
          description: String(f.get("description") || "").trim(),
          image_url,
        },
        me(),
      );
      state.groups.unshift(saved);
      closeModal();
      renderAll();
      toast("Your group is ready, with its own group chat.");
      syncSocial();
    });
  }
  /* ---------- group members: add, remove, block ---------- */
  let openGroupId = null;
  async function reloadGroups() {
    const seen = new Set(pendingInvites().map((h) => h.id));
    const mBefore = momentSnapshot();
    await loadCore();
    await loadMoments();
    await refreshProfiles();
    notifyMoments(mBefore);
    renderMoments();
    renderGroups();
    renderStats();
    renderChecklist();
    renderEvents("#homeEvents");
    renderEvents("#allEvents");
    renderBadges();
    syncSocial();
    pendingInvites()
      .filter((h) => !seen.has(h.id))
      .forEach((h) =>
        DESKTOP.show(
          "New hangout invite",
          `${person(h.host_id).display_name} invited you to ${h.title}.`,
          "invite-" + h.id,
          () => showHangout(h),
        ),
      );
  }
  function reopenGroup(id) {
    const g = state.groups.find((x) => x.id === id);
    if (g) showGroup(g);
    else closeModal();
  }
  async function showGroup(g) {
    openGroupId = g.id;
    const owner = g.owner_id === me();
    let blocks = [];
    if (owner) {
      try {
        blocks = await api.listGroupBlocks(g.id);
        if (blocks.length) await refreshProfiles(blocks.map((b) => b.user_id));
      } catch (e) {
        console.warn("Could not load blocked people", e);
      }
    }
    const members = g.group_members || [];
    const inGroup = new Set(members.map((m) => m.user_id));
    const blocked = new Set(blocks.map((b) => b.user_id));
    const addable = friends().filter(
      (f) => !inGroup.has(f.id) && !blocked.has(f.id),
    );
    const gid = escapeHTML(g.id);
    const rows = members
      .map((m) => {
        let actions = "";
        if (m.role === "owner")
          actions = '<span class="event-status private">Owner</span>';
        else if (owner)
          actions = `<button class="btn btn-secondary btn-sm" data-group-remove="${gid}:${escapeHTML(m.user_id)}">Remove</button><button class="btn btn-danger btn-sm" data-group-block="${gid}:${escapeHTML(m.user_id)}">Block</button>`;
        return personRow(m.user_id, actions);
      })
      .join("");
    const addBlock = !owner
      ? ""
      : addable.length
        ? `<form id="addGroupForm" style="margin-top:18px"><strong style="font-size:12px">Add friends</strong><div class="pick-list">${addable.map((f) => `<label class="pick-row"><input type="checkbox" name="friend" value="${escapeHTML(f.id)}">${avatarImg(person(f.id))}<span>${escapeHTML(person(f.id).display_name)}</span></label>`).join("")}</div><button class="btn btn-primary btn-sm">Add selected</button></form>`
        : `<p style="margin:14px 0 0;font-size:12px;line-height:1.5;color:var(--soft)">${friends().length ? "All your friends are already in this group (or blocked from it)." : "Add some friends first, then you can bring them into this group."}</p>`;
    const blockedBlock =
      owner && blocks.length
        ? `<div class="detail-panel" style="margin-top:14px"><strong>Blocked from this group</strong><div class="people-list" style="margin-top:12px">${blocks.map((b) => personRow(b.user_id, `<button class="btn btn-secondary btn-sm" data-group-unblock="${gid}:${escapeHTML(b.user_id)}">Unblock</button>`)).join("")}</div></div>`
        : "";
    showModal(
      `<h2>${escapeHTML(g.name)}</h2><p class="modal-sub">${escapeHTML(g.description || "Your friend circle on SetATime.")}</p>
      <div class="detail-panel"><strong>${plural(members.length || 1, "member")}</strong><div class="people-list" style="margin-top:12px">${rows}</div></div>
      ${addBlock}${blockedBlock}
      <div class="modal-actions"><button class="btn btn-primary" data-group-chat="${escapeHTML(g.id)}">Open group chat</button>${owner ? '<button class="btn btn-danger" data-action="delete-group">Delete group</button>' : '<button class="btn btn-danger" data-action="leave-group">Leave group</button>'}<button class="btn btn-secondary" data-close>Done</button></div>`,
      { kind: "group" },
    );
    const form = $("#addGroupForm");
    if (form)
      onSubmit(form, async (f) => {
        const ids = f.getAll("friend");
        if (!ids.length) throw new Error("Pick at least one friend to add.");
        await api.addGroupMembers(g.id, ids);
        await reloadGroups();
        reopenGroup(g.id);
        toast(ids.length === 1 ? "Friend added." : "Friends added.");
      });
  }
  async function removeFromGroup(value, block) {
    const [gid, uid] = value.split(":");
    const name = person(uid).display_name;
    const msg = block
      ? `Block ${name}? They'll be removed from the group and can't be added back unless you unblock them.`
      : `Remove ${name} from this group?`;
    if (!confirm(msg)) return;
    await api.removeGroupMember(gid, uid, block);
    await reloadGroups();
    reopenGroup(gid);
    toast(block ? "Blocked from the group." : "Removed from the group.");
  }
  async function unblockFromGroup(value) {
    const [gid, uid] = value.split(":");
    await api.unblockGroupMember(gid, uid);
    reopenGroup(gid);
    toast("Unblocked. You can add them again.");
  }
  async function leaveGroup() {
    const g = state.groups.find((x) => x.id === openGroupId);
    if (!g || !confirm(`Leave “${g.name}”?`)) return;
    await api.leaveGroup(g.id, me());
    closeModal();
    await reloadGroups();
    toast("You left the group.");
  }
  async function deleteGroup() {
    const g = state.groups.find((x) => x.id === openGroupId);
    if (
      !g ||
      !confirm(
        `Delete “${g.name}”? It disappears for everyone in it. Hangouts stay, but are no longer tied to the group.`,
      )
    )
      return;
    await api.deleteGroup(g.id);
    closeModal();
    await reloadGroups();
    toast("Group deleted.");
  }

  /* ==========================================================================
     SETTINGS: profile, appearance (colours), privacy
     ========================================================================== */
  function openSettings() {
    const p = state.profile || {};
    let queueSave = () => {}; // replaced further down once saving is set up
    let closeSettings = () => {};
    const draft = {
      bg: validHex(p.bg_color) || DEFAULT_THEME.bg,
      accent: validHex(p.accent_color) || DEFAULT_THEME.accent,
      image: p.bg_image_url || null, // saved address, or a preview of a new file
      file: null,
    };
    const swatches = (list, key) =>
      list
        .map(
          ([name, hex]) =>
            `<button type="button" class="swatch" style="--sw:${hex}" data-swatch="${key}" data-color="${hex}" title="${name}" aria-label="${name}"></button>`,
        )
        .join("");
    const colorField = (label, key) =>
      `<div class="field"><span>${label}</span>
            <div class="swatch-row">${swatches(BASIC_COLORS, key)}<button type="button" class="swatch custom" data-wheel-toggle="${key}" title="Colour wheel" aria-label="${label}: colour wheel" aria-expanded="false"></button></div>
            <div class="wheel-panel hidden" data-wheel="${key}"><div class="wheel-box"><canvas class="wheel-canvas" aria-label="Colour wheel"></canvas><span class="wheel-dot"></span></div><input type="range" class="wheel-bright" min="0" max="100" step="1" aria-label="Brightness"></div>
          </div>`;
    const opt = (value, label, current) =>
      `<option value="${value}" ${current === value ? "selected" : ""}>${label}</option>`;
    showModal(
      `<h2>Settings</h2><p class="modal-sub">Make SetATime yours.</p>
      <form id="settingsForm">
        <section class="set-section"><h3>Profile</h3>
          <div class="upload-row"><img class="upload-preview" id="profilePreview" src="${escapeHTML(avatarSrc(p))}" alt="Profile preview"><label class="upload-label">Choose a profile picture<input id="profileFile" type="file" accept="image/*"></label></div>
          <label class="field"><span>Display name</span><input name="display_name" maxlength="60" value="${escapeHTML(p.display_name || "")}" required></label>
          <label class="field"><span>Short bio (optional)</span><textarea name="bio" maxlength="160" placeholder="A line about you">${escapeHTML(p.bio || "")}</textarea></label>
        </section>
        <section class="set-section"><h3>Appearance</h3>
          ${colorField("Background colour", "bg")}
          ${colorField("Accent colour", "accent")}
          <div class="field"><span>Background picture (optional)</span>
            <div class="upload-row"><div class="bg-preview" id="bgPreview" aria-hidden="true"></div><label class="upload-label">Choose a picture<input id="bgFile" type="file" accept="image/*"></label></div>
            <button type="button" class="link-button" id="bgRemove">Remove picture</button>
          </div>
          <button type="button" class="link-button" id="resetTheme">Reset colours</button>
          <p class="hint">Changes show right away and are saved automatically on all your devices.</p>
        </section>
        <section class="set-section"><h3>Privacy</h3>
          <label class="field"><span>Who can see my profile</span><select name="profile_visibility">${opt("friends", "Friends only", p.profile_visibility || "friends")}${opt("everyone", "Everyone on SetATime", p.profile_visibility || "friends")}</select></label>
          <label class="field"><span>Who can see my friends list</span><select name="friends_visibility">${opt("friends", "Friends only", p.friends_visibility || "friends")}${opt("everyone", "Everyone who can see my profile", p.friends_visibility || "friends")}${opt("only_me", "Only me", p.friends_visibility || "friends")}</select></label>
          <label class="field"><span>Who can see my weekly availability</span><select name="agenda_visibility">${opt("friends", "Friends only", p.agenda_visibility || "friends")}${opt("only_me", "Only me", p.agenda_visibility || "friends")}</select></label>
          <p class="hint">People in your groups and chats, and anyone you send a friend request to, can always see your name and photo.</p>
        </section>
        <section class="set-section"><h3>Notifications</h3><div id="notifyBox"></div></section>
        <section class="set-section"><h3>Account</h3>
          <p class="hint" style="margin:0 0 10px">Signed in as ${escapeHTML((state.user && state.user.email) || "")}</p>
          <div style="display:flex;gap:10px;flex-wrap:wrap"><button type="button" class="btn btn-secondary btn-sm" data-action="change-password">Change password</button><button type="button" class="btn btn-secondary btn-sm" data-action="sign-out">Sign out</button></div>
        </section>
        <div class="modal-actions"><span class="save-status" id="saveStatus" role="status" aria-live="polite">Changes are saved automatically</span><button type="button" class="btn btn-primary" data-close>Done</button></div>
      </form>`,
      {
        wide: true,
        kind: "settings",
        onClose: () => closeSettings(),
      },
    );

    const form = $("#settingsForm");
    const renderNotifyBox = () => {
      const box = $("#notifyBox");
      if (!box) return;
      if (!DESKTOP.supported) {
        box.innerHTML =
          '<p class="hint">This browser does not support desktop notifications.</p>';
      } else if (Notification.permission === "denied") {
        box.innerHTML =
          '<p class="hint">Desktop notifications are blocked for this site. Click the lock icon next to the address bar, allow Notifications, then reload the page.</p>';
      } else if (Notification.permission === "default") {
        box.innerHTML =
          '<p class="hint" style="margin-bottom:10px">Get a pop-up on this computer for new friend requests and messages while SetATime is open in another tab or window.</p><button type="button" class="btn btn-secondary btn-sm" id="notifyOn">Turn on desktop notifications</button>';
      } else {
        box.innerHTML = `<label class="field" style="display:flex;align-items:center;gap:8px"><input type="checkbox" id="notifyToggle" ${DESKTOP.enabled() ? "checked" : ""}><span>Show desktop notifications on this device</span></label><button type="button" class="link-button" id="notifyTest">Send a test notification</button>`;
      }
    };
    renderNotifyBox();
    form.addEventListener("click", async (e) => {
      if (e.target.closest("#notifyOn")) {
        await DESKTOP.ask();
        renderNotifyBox();
      } else if (e.target.closest("#notifyTest")) {
        DESKTOP.show(
          "SetATime",
          "Desktop notifications are working.",
          "test",
          null,
          true,
        );
      }
    });
    form.addEventListener("change", (e) => {
      if (e.target.id === "notifyToggle") DESKTOP.setEnabled(e.target.checked);
    });
    const isBasic = (hex) => BASIC_COLORS.some(([, c]) => c === hex);
    const setWheelOpen = (key, open) => {
      const panel = $(`[data-wheel="${key}"]`, form);
      const btn = $(`[data-wheel-toggle="${key}"]`, form);
      if (panel) panel.classList.toggle("hidden", !open);
      if (btn) btn.setAttribute("aria-expanded", open ? "true" : "false");
    };
    const wheels = {};
    $$("[data-wheel]", form).forEach((panel) => {
      const key = panel.dataset.wheel;
      wheels[key] = setupWheel(
        panel,
        () => draft[key],
        (hex) => {
          draft[key] = hex;
          refresh();
          queueSave(600);
        },
      );
    });
    const refresh = () => {
      applyTheme(draft.bg, draft.accent, draft.image);
      const prev = $("#bgPreview");
      if (prev) {
        prev.style.backgroundImage = draft.image ? `url("${draft.image}")` : "";
        prev.classList.toggle("empty", !draft.image);
      }
      const rm = $("#bgRemove");
      if (rm) rm.classList.toggle("hidden", !draft.image);
      $$("[data-swatch]", form).forEach((s) =>
        s.classList.toggle(
          "selected",
          s.dataset.color === draft[s.dataset.swatch],
        ),
      );
      $$("[data-wheel-toggle]", form).forEach((b) => {
        const key = b.dataset.wheelToggle;
        b.classList.toggle("selected", !isBasic(draft[key]));
        b.style.setProperty("--cur", draft[key]);
      });
      Object.values(wheels).forEach((w) => w.sync());
    };
    form.addEventListener("click", (e) => {
      const s = e.target.closest("[data-swatch]");
      if (s) {
        draft[s.dataset.swatch] = s.dataset.color;
        refresh();
        queueSave(300);
        return;
      }
      const t = e.target.closest("[data-wheel-toggle]");
      if (t) {
        const key = t.dataset.wheelToggle;
        const open = t.getAttribute("aria-expanded") !== "true";
        Object.keys(wheels).forEach((k) => setWheelOpen(k, false));
        setWheelOpen(key, open);
      }
    });
    $("#resetTheme").addEventListener("click", () => {
      draft.bg = DEFAULT_THEME.bg;
      draft.accent = DEFAULT_THEME.accent;
      refresh();
      queueSave(300);
    });
    $("#bgFile").addEventListener("change", (e) => {
      const f = e.target.files[0];
      if (!f) return;
      if (!f.type.startsWith("image/")) {
        e.target.value = "";
        return toast("Please choose an image file.");
      }
      draft.file = f;
      draft.image = URL.createObjectURL(f);
      refresh();
      queueSave(100);
    });
    $("#bgRemove").addEventListener("click", () => {
      draft.file = null;
      draft.image = null;
      $("#bgFile").value = "";
      refresh();
      queueSave(100);
    });
    $("#profileFile").addEventListener("change", (e) => {
      const f = e.target.files[0];
      if (f) {
        $("#profilePreview").src = URL.createObjectURL(f);
        cur.avatarFile = f;
        queueSave(100);
      }
    });
    refresh();

    /* ----- auto-save: every change is saved a moment after it is made ----- */
    const FIELDS = [
      "display_name",
      "bio",
      "profile_visibility",
      "friends_visibility",
      "agenda_visibility",
    ];
    const cur = {
      display_name: p.display_name || "",
      bio: p.bio || "",
      profile_visibility: p.profile_visibility || "friends",
      friends_visibility: p.friends_visibility || "friends",
      agenda_visibility: p.agenda_visibility || "friends",
      avatarFile: null,
    };
    let saveTimer = null,
      dirty = false,
      chain = Promise.resolve();
    const setStatus = (msg) => {
      const el = $("#saveStatus");
      if (el) el.textContent = msg;
    };
    const readForm = () =>
      FIELDS.forEach((k) => {
        const el = form.elements[k];
        if (el) cur[k] = el.value;
      });
    async function doSave() {
      const base = state.profile || {};
      const snap = {
        ...cur,
        bg: draft.bg,
        accent: draft.accent,
        image: draft.image,
        file: draft.file,
      };
      let avatar = base.avatar_url || null;
      if (snap.avatarFile) {
        avatar = await api.uploadImage(
          me(),
          "avatar",
          await resizeImage(snap.avatarFile, 512),
        );
        if (cur.avatarFile === snap.avatarFile) cur.avatarFile = null;
      }
      let bgImage = snap.file ? null : snap.image;
      if (snap.file) {
        bgImage = await api.uploadImage(
          me(),
          "background",
          await resizeImage(snap.file, 1600),
        );
        if (draft.file === snap.file) {
          draft.file = null;
          draft.image = bgImage;
        }
      }
      const patch = {
        display_name:
          String(snap.display_name).trim() || base.display_name || "",
        bio: String(snap.bio || "").trim() || null,
        avatar_url: avatar,
        bg_color: snap.bg,
        accent_color: snap.accent,
        profile_visibility: snap.profile_visibility,
        friends_visibility: snap.friends_visibility,
      };
      // Only sent when changed, so saving keeps working before the
      // database update has been run.
      if (snap.agenda_visibility !== (base.agenda_visibility || "friends"))
        patch.agenda_visibility = snap.agenda_visibility;
      if ((bgImage || null) !== (base.bg_image_url || null))
        patch.bg_image_url = bgImage || null;
      const updated = await api.updateProfile(me(), patch);
      state.profile = updated;
      state.profiles[me()] = updated;
      renderProfile();
      if (!document.body.contains(form)) {
        // the window was closed while saving
        applyTheme(
          updated.bg_color,
          updated.accent_color,
          updated.bg_image_url,
        );
        toast("Settings saved.");
      }
    }
    const saveNow = () => {
      clearTimeout(saveTimer);
      saveTimer = null;
      if (!dirty) return chain;
      dirty = false;
      setStatus("Saving…");
      chain = chain.then(doSave).then(
        () => {
          if (!dirty) setStatus("All changes saved");
        },
        (err) => {
          console.error(err);
          dirty = true;
          setStatus("Couldn't save");
          toast(errMsg(err));
          if (!document.body.contains(form) && state.profile)
            applyTheme(
              state.profile.bg_color,
              state.profile.accent_color,
              state.profile.bg_image_url,
            );
        },
      );
      return chain;
    };
    queueSave = (delay = 600) => {
      dirty = true;
      setStatus("Saving…");
      clearTimeout(saveTimer);
      saveTimer = setTimeout(saveNow, delay);
    };
    closeSettings = () => {
      if (dirty && state.user) {
        applyTheme(draft.bg, draft.accent, draft.image);
        saveNow();
      } else {
        const sp = state.profile || {};
        applyTheme(sp.bg_color, sp.accent_color, sp.bg_image_url);
      }
    };
    form.addEventListener("input", (e) => {
      if (e.target.name === "display_name" || e.target.name === "bio") {
        readForm();
        queueSave(1000);
      }
    });
    form.addEventListener("change", (e) => {
      if (e.target.name === "display_name" && !e.target.value.trim())
        e.target.value = (state.profile || {}).display_name || "";
      if (FIELDS.includes(e.target.name)) {
        readForm();
        queueSave(150);
      }
    });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      readForm();
      saveNow();
    });
  }

  /* ==========================================================================
     CLICK HANDLING
     ========================================================================== */
  const ACTIONS = {
    "new-hangout": createHangout,
    "new-group": createGroup,
    "add-friend": addFriendModal,
    "new-chat": newChatModal,
    "open-settings": openSettings,
    "my-profile": () => showProfile(me()),
    "change-password": () => {
      closeModal();
      showPasswordResetModal();
    },
    "sign-out": signOut,
    notifications: showNotifications,
    "enable-desktop-notify": async () => {
      const result = await DESKTOP.ask();
      if (result === "granted") toast("Desktop notifications are on.");
      else if (result === "denied")
        toast(
          "Notifications are blocked in your browser settings for this site.",
        );
      showNotifications();
    },
    "chat-back": closeThread,
    "chat-info": chatInfoModal,
    "chat-remove": removeChat,
    "leave-chat": leaveChat,
    "delete-chat": deleteChat,
    "leave-group": leaveGroup,
    "delete-group": deleteGroup,
  };
  const CLICKS = [
    [
      "data-event-id",
      (v) => {
        const h = state.hangouts.find((x) => String(x.id) === v);
        if (h) showHangout(h);
      },
    ],
    [
      "data-group-id",
      (v) => {
        const g = state.groups.find((x) => String(x.id) === v);
        if (g) return showGroup(g);
      },
    ],
    ["data-accept", (v) => respondRequest(v, true)],
    ["data-decline", (v) => respondRequest(v, false)],
    ["data-cancel-request", cancelRequest],
    ["data-remove-friend", removeFriend],
    ["data-friend-chat", startChatWith],
    ["data-rsvp", answerInvite],
    [
      "data-moment-day",
      (v) => {
        const [id, ymd] = v.split("|");
        if (state.fullDays[id] && state.fullDays[id].has(ymd)) {
          toast("That day is full. Try another day.");
          return;
        }
        askMoment(id, ymd);
      },
    ],
    ["data-cancel-hangout", cancelHangoutAction],
    [
      "data-pl-mode",
      (v) => {
        plannerView.mode = v;
        renderPlanners();
      },
    ],
    [
      "data-pl-nav",
      (v) => {
        const n = Number(v),
          c = plannerView.cursor;
        if (n === 0) plannerView.cursor = new Date();
        else if (plannerView.mode === "month")
          plannerView.cursor = new Date(c.getFullYear(), c.getMonth() + n, 1);
        else {
          const x = new Date(c);
          x.setDate(x.getDate() + 7 * n);
          plannerView.cursor = x;
        }
        renderPlanners();
      },
    ],
    [
      "data-pl-reset",
      (ymd, el) => saveDay(ymd, null, Boolean(el.closest("[data-pl-row]"))),
    ],
    [
      "data-pl-plan",
      (ymd) => {
        closeModal();
        createHangout(ymd);
      },
    ],
    [
      "data-pl-day",
      (v) => {
        const [owner, ymd] = v.split("|");
        if (owner === me()) openDaySheet(ymd);
        else if (ymd >= localYmd(new Date())) askMoment(owner, ymd);
      },
    ],
    [
      "data-group-chat",
      async (id) => {
        const cid = await api.openGroupChat(id);
        try {
          await loadSocial();
        } catch (e) {
          console.warn("Could not refresh chats", e);
        }
        renderChatList();
        renderBadges();
        closeModal();
        await openChat(cid);
      },
    ],
    [
      "data-friend-agenda",
      (id) => {
        closeModal();
        return openFriendAgenda(id);
      },
    ],
    ["data-agenda-back", () => showAgendaMain()],
    ["data-moment-counter", (id) => counterMoment(id)],
    [
      "data-moment-accept",
      async (id) => {
        await api.respondMoment(id, "accept");
        await afterMomentChange("Accepted. It's in your hangouts now.");
      },
    ],
    [
      "data-moment-decline",
      async (id) => {
        if (!confirm("Decline this request?")) return;
        await api.respondMoment(id, "decline");
        await afterMomentChange("Declined.");
      },
    ],
    [
      "data-moment-cancel",
      async (id) => {
        await api.respondMoment(id, "cancel");
        await afterMomentChange("Request cancelled.");
      },
    ],
    [
      "data-invite-all",
      async (id) => {
        const n = await api.inviteToHangout(
          id,
          friends().map((f) => f.id),
        );
        await refreshHangoutView(id);
        toast(
          n
            ? `${plural(n, "friend")} invited.`
            : "All your friends were already invited.",
        );
      },
    ],
    ["data-group-remove", (v) => removeFromGroup(v, false)],
    ["data-group-block", (v) => removeFromGroup(v, true)],
    ["data-group-unblock", unblockFromGroup],
    [
      "data-chat-remove",
      async (v) => {
        const [cid, uid] = v.split(":");
        if (!confirm(`Remove ${person(uid).display_name} from this chat?`))
          return;
        await api.removeChatMember(cid, uid);
        await syncSocial();
        chatInfoModal();
        toast("Removed from the chat.");
      },
    ],
    ["data-profile", showProfile],
    [
      "data-chat-id",
      (v) => (v === state.activeChat ? Promise.resolve() : openChat(v)),
    ],
    [
      "data-open-chat",
      (v) => {
        closeModal();
        return openChat(v);
      },
    ],
  ];
  document.addEventListener("click", async (e) => {
    const target = e.target;
    if (target.closest("[data-close]")) {
      closeModal();
      return;
    }
    const pageBtn = target.closest("[data-page]");
    if (pageBtn) {
      e.preventDefault();
      navigate(pageBtn.dataset.page);
      return;
    }
    try {
      const act = target.closest("[data-action]");
      if (act) {
        const fn = ACTIONS[act.dataset.action];
        if (fn) await fn(act);
        return;
      }
      for (const [attr, fn] of CLICKS) {
        const el = target.closest(`[${attr}]`);
        if (el) {
          await fn(el.getAttribute(attr), el);
          return;
        }
      }
    } catch (err) {
      console.error(err);
      toast(errMsg(err));
    }
  });

  /* ==========================================================================
     START
     ========================================================================== */
  function renderAll() {
    renderProfile();
    renderStats();
    renderChecklist();
    renderAvailability();
    renderMyPlanner();
    renderEvents("#homeEvents");
    renderEvents("#allEvents");
    renderEvents("#pastEvents", true);
    renderGroups();
    renderFriends();
    renderChatList();
    renderMoments();
    renderBadges();
    renderAgendaFriends();
    if (!state.activeChat) emptyThread();
  }

  async function start() {
    $("#todayLabel").textContent = new Date()
      .toLocaleDateString("en", {
        weekday: "long",
        month: "long",
        day: "numeric",
      })
      .toUpperCase();
    setAuthMode("signin");
    if (configured) {
      if (!window.supabase) {
        showView("auth");
        showAuthMessage(
          "Could not load Supabase. Check your internet connection and reload.",
        );
        return;
      }
      api = window.SetATimeApi.supabase(
        window.supabase.createClient(
          CONFIG.supabaseUrl,
          CONFIG.supabaseAnonKey,
        ),
      );
    } else {
      showView("auth");
      showAuthMessage(
        "SetATime isn't connected to its database yet. Add your Supabase URL and key in config.js (see SETUP.md), then reload.",
      );
      $$("#authForm input, #authForm button, #authSwitch").forEach(
        (el) => (el.disabled = true),
      );
      return;
    }
    api.onAuthChange((event, user) => {
      if (event === "PASSWORD_RECOVERY") {
        recoveryPending = true;
        if (state.user || user) {
          state.user = state.user || user;
          showPasswordResetModal();
        }
      }
      if (event === "SIGNED_OUT" && state.user) {
        state.user = null;
        leaveApp();
      }
    });
    try {
      const user = await api.getSession();
      // the link has been read by now, so the address can be tidied up
      if (recoveryPending || linkProblem)
        history.replaceState(null, "", window.location.pathname);
      if (user) {
        state.user = user;
        await enterApp();
        if (recoveryPending) showPasswordResetModal();
        return;
      }
    } catch (err) {
      console.error(err);
      state.user = null;
      showView("auth");
      showAuthMessage(
        errMsg(err, "Could not load your SetATime data. Please sign in again."),
      );
      return;
    }
    showView("auth");
    if (linkProblem)
      showAuthMessage(
        "That link has expired or was already used. Press “Forgot your password?” to get a new one.",
      );
  }
  // Opened from the "reset your password" email?
  start().catch((err) => {
    console.error(err);
    showView("auth");
    toast("SetATime could not start. Check your Supabase setup.");
  });
})();

/* Toggle password visibility */
(() => {
  const passwordInput = document.getElementById("authPassword");
  const toggleButton = document.getElementById("togglePassword");
  const eyeIcon = document.getElementById("passwordEye");

  if (!passwordInput || !toggleButton || !eyeIcon) return;

  toggleButton.addEventListener("click", () => {
    const isHidden = passwordInput.type === "password";

    passwordInput.type = isHidden ? "text" : "password";

    toggleButton.setAttribute(
      "aria-label",
      isHidden ? "Hide password" : "Show password",
    );

    toggleButton.setAttribute("aria-pressed", String(isHidden));

    eyeIcon.innerHTML = isHidden
      ? `
        <path d="M3 3l18 18"/>
        <path d="M10.6 10.6a2 2 0 0 0 2.8 2.8"/>
        <path d="M9.9 5.2A10.8 10.8 0 0 1 12 5c6.4 0 10 7 10 7a12.8 12.8 0 0 1-3.1 4.1"/>
        <path d="M6.2 6.2C3.5 8.1 2 12 2 12s3.6 7 10 7a10.5 10.5 0 0 0 4-.8"/>
      `
      : `
        <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7-10-7-10-7z"/>
        <circle cx="12" cy="12" r="3"/>
      `;
  });
})();

/* The profile card at the bottom of the menu opens Settings (also with the keyboard) */
(() => {
  const card = document.querySelector(".side-profile");
  if (!card) return;
  card.addEventListener("keydown", (e) => {
    if (e.target === card && (e.key === "Enter" || e.key === " ")) {
      e.preventDefault();
      card.click();
    }
  });
})();
