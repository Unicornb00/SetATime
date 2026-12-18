/* SetATime demo backend.
   Everything is stored in this browser's localStorage, so it is NOT secure and NOT shared with other
   computers. It follows the same rules as the Supabase version (friends-only chats, privacy settings),
   so you can try the whole app locally. Open the app in two tabs and sign in as two different people
   to test friend requests and chat live: the session is kept per tab, the data is shared.            */
(() => {
  "use strict";

  const KEY = "setatime_demo_v2";
  const SESSION_KEY = "setatime_demo_session";
  const uid = () => crypto.randomUUID();
  const nowISO = () => new Date().toISOString();
  const fail = (message) => {
    throw new Error(message);
  };

  const blankDB = () => ({
    users: {},
    groups: [],
    hangouts: [],
    availability: {},
    friendships: [],
    conversations: [],
    members: [],
    messages: [],
    group_members: [],
    group_blocks: [],
  });

  const newUser = (id, email, password, name) => ({
    id,
    email,
    password,
    display_name: name || email.split("@")[0],
    avatar_url: null,
    bio: "",
    bg_color: "#0e0c14",
    accent_color: "#a47cff",
    profile_visibility: "friends",
    friends_visibility: "friends",
    created_at: nowISO(),
  });

  const toISO = (date, time) => {
    const d = new Date(`${date}T${time || "19:00"}`);
    return Number.isNaN(d.getTime()) ? nowISO() : d.toISOString();
  };

  // Carry over demo accounts created with the first version of the app.
  function migrateOld() {
    const db = blankDB();
    try {
      const old = JSON.parse(localStorage.getItem("setatime_users") || "{}");
      for (const [email, u] of Object.entries(old)) {
        const id = uid();
        db.users[id] = newUser(id, email, u.password, u.name);
        const avatar = localStorage.getItem("setatime_avatar_" + email);
        if (avatar) db.users[id].avatar_url = avatar;
        const data = JSON.parse(
          localStorage.getItem("setatime_data_" + email) || "null",
        );
        if (data) {
          (data.groups || []).forEach((g) =>
            db.groups.push({ ...g, owner_id: id, created_at: nowISO() }),
          );
          (data.hangouts || []).forEach((h) => {
            const starts = h.starts_at || toISO(h.date, h.start_time);
            const ends = h.ends_at || toISO(h.date, h.end_time || h.start_time);
            db.hangouts.push({
              id: h.id || uid(),
              host_id: id,
              group_id: h.group_id || null,
              title: h.title,
              starts_at: starts,
              ends_at:
                new Date(ends) > new Date(starts)
                  ? ends
                  : new Date(new Date(starts).getTime() + 36e5).toISOString(),
              guest_limit: h.guest_limit || 5,
              privacy: h.privacy || "group",
            });
          });
        }
      }
    } catch (e) {
      console.warn("Could not migrate old demo data", e);
    }
    return db;
  }

  function load() {
    let db = null;
    try {
      db = JSON.parse(localStorage.getItem(KEY) || "null");
    } catch (e) {
      db = null;
    }
    if (!db) {
      db = migrateOld();
      save(db);
    }
    db.group_members = db.group_members || [];
    db.group_blocks = db.group_blocks || [];
    db.hangout_invites = db.hangout_invites || [];
    db.moment_requests = db.moment_requests || [];
    db.availability_days = db.availability_days || {};
    return db;
  }
  const save = (db) => localStorage.setItem(KEY, JSON.stringify(db));

  const meId = () => sessionStorage.getItem(SESSION_KEY);
  function requireMe(db) {
    const id = meId();
    if (!id || !db.users[id]) fail("Please sign in first.");
    return id;
  }

  /* ---- privacy rules (mirror the SQL policies) ---- */
  const samePair = (f, a, b) =>
    (f.requester_id === a && f.addressee_id === b) ||
    (f.requester_id === b && f.addressee_id === a);
  /* A friend group's chat stays in step with the group. */
  function groupChatOf(db, groupId) {
    return db.conversations.find((c) => c.group_id === groupId);
  }
  function joinGroupChat(db, groupId, userId) {
    const g = db.groups.find((x) => x.id === groupId);
    if (!g) return null;
    let c = groupChatOf(db, groupId);
    if (!c) {
      c = {
        id: uid(),
        kind: "group",
        title: String(g.name).slice(0, 60),
        direct_key: null,
        group_id: g.id,
        created_by: g.owner_id,
        created_at: nowISO(),
      };
      db.conversations.push(c);
    }
    if (userId && !db.members.some((m) => m.conversation_id === c.id && m.user_id === userId))
      db.members.push({
        conversation_id: c.id,
        user_id: userId,
        role: userId === g.owner_id ? "admin" : "member",
        joined_at: nowISO(),
        last_read_at: nowISO(),
      });
    return c;
  }
  function leaveGroupChat(db, groupId, userId) {
    const c = groupChatOf(db, groupId);
    if (!c) return;
    db.members = db.members.filter(
      (m) => !(m.conversation_id === c.id && m.user_id === userId),
    );
    const left = db.members.filter((m) => m.conversation_id === c.id);
    if (!left.length) {
      db.conversations = db.conversations.filter((x) => x.id !== c.id);
      db.messages = db.messages.filter((m) => m.conversation_id !== c.id);
    } else if (!left.some((m) => m.role === "admin")) {
      left.sort((a, b) => String(a.joined_at).localeCompare(String(b.joined_at)))[0].role = "admin";
    }
  }
  function momentTimeCheck(s, e) {
    const a = new Date(s),
      b = new Date(e);
    if (isNaN(a) || isNaN(b)) fail("Pick a date and time.");
    if (b <= a) fail("The end time must be after the start time.");
    if (a <= new Date()) fail("Pick a time in the future.");
    if (a > new Date(Date.now() + 366 * 864e5)) fail("Pick a time within the next year.");
    if (b - a > 864e5) fail("A moment can last at most 24 hours.");
  }
  const areFriends = (db, a, b) =>
    db.friendships.some((f) => f.status === "accepted" && samePair(f, a, b));
  /* Group members. The owner always counts as a member. */
  const groupRows = (db, g) => {
    const rows = db.group_members
      .filter((m) => m.group_id === g.id)
      .map((m) => ({ user_id: m.user_id, role: m.role }));
    if (!rows.some((m) => m.user_id === g.owner_id))
      rows.unshift({ user_id: g.owner_id, role: "owner" });
    return rows;
  };
  const withMembers = (db, g) => {
    const group_members = groupRows(db, g);
    return { ...g, group_members, member_count: group_members.length };
  };
  const sharesGroup = (db, a, b) =>
    db.groups.some((g) => {
      const ids = groupRows(db, g).map((m) => m.user_id);
      return ids.includes(a) && ids.includes(b);
    });
  const ownedGroup = (db, me, groupId, what) => {
    const g = db.groups.find((x) => x.id === groupId && x.owner_id === me);
    if (!g) fail(`Only the group owner can ${what}.`);
    return g;
  };
  const sharesChat = (db, a, b) =>
    db.conversations.some((c) => {
      const ids = db.members
        .filter((m) => m.conversation_id === c.id)
        .map((m) => m.user_id);
      return ids.includes(a) && ids.includes(b);
    });
  const canViewProfile = (db, viewer, target) =>
    viewer === target.id ||
    target.profile_visibility === "everyone" ||
    areFriends(db, viewer, target.id) ||
    db.friendships.some(
      (f) =>
        f.status === "pending" &&
        f.requester_id === target.id &&
        f.addressee_id === viewer,
    ) ||
    sharesChat(db, viewer, target.id) ||
    sharesGroup(db, viewer, target.id);
  const canViewFriendsOf = (db, viewer, target) =>
    viewer === target.id ||
    (canViewProfile(db, viewer, target) &&
      (target.friends_visibility === "everyone" ||
        (target.friends_visibility === "friends" &&
          areFriends(db, viewer, target.id))));

  const ownProfile = (u) => {
    const { password, email, ...rest } = u;
    return rest;
  };
  const publicProfile = (u) => ({
    id: u.id,
    display_name: u.display_name,
    avatar_url: u.avatar_url,
    bio: u.bio,
  });
  const readAsDataURL = (blob) =>
    new Promise((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(r.result);
      r.onerror = () => reject(new Error("Could not read that image."));
      r.readAsDataURL(blob);
    });
  const myConversationIds = (db, me) =>
    new Set(
      db.members.filter((m) => m.user_id === me).map((m) => m.conversation_id),
    );
  const cleanBody = (text) => {
    const body = String(text || "").trim();
    if (!body) fail("Write a message first.");
    if (body.length > 2000) fail("Messages can be up to 2000 characters.");
    return body;
  };

  window.SetATimeApi = window.SetATimeApi || {};
  window.SetATimeApi.demo = () => ({
    isDemo: true,

    /* ---- accounts ---- */
    async getSession() {
      const id = sessionStorage.getItem(SESSION_KEY);
      const u = id && load().users[id];
      return u ? { id: u.id, email: u.email } : null;
    },
    async signUp({ email, password, name }) {
      const db = load();
      if (
        Object.values(db.users).some(
          (u) => u.email.toLowerCase() === email.toLowerCase(),
        )
      )
        fail("An account with this email already exists in this browser.");
      if (password.length < 8) fail("Use at least 8 characters.");
      const u = newUser(uid(), email, password, name);
      db.users[u.id] = u;
      save(db);
      sessionStorage.setItem(SESSION_KEY, u.id);
      return { user: { id: u.id, email: u.email }, needsConfirmation: false };
    },
    async signIn({ email, password }) {
      const u = Object.values(load().users).find(
        (x) => x.email.toLowerCase() === email.toLowerCase(),
      );
      if (!u || u.password !== password)
        fail("Email or password is incorrect. Create a demo account first.");
      sessionStorage.setItem(SESSION_KEY, u.id);
      return { id: u.id, email: u.email };
    },
    // Demo mode cannot send email, so the app lets you choose a new password right away.
    async hasAccount(email) {
      return Object.values(load().users).some(
        (x) => x.email.toLowerCase() === String(email).toLowerCase(),
      );
    },
    async updatePassword(password, email) {
      if (String(password).length < 8) fail("Use at least 8 characters.");
      const db = load();
      const u = email
        ? Object.values(db.users).find(
            (x) => x.email.toLowerCase() === String(email).toLowerCase(),
          )
        : db.users[sessionStorage.getItem(SESSION_KEY)];
      if (!u) fail("Account not found.");
      u.password = password;
      save(db);
      sessionStorage.setItem(SESSION_KEY, u.id);
      return { id: u.id, email: u.email };
    },
    async signOut() {
      sessionStorage.removeItem(SESSION_KEY);
    },
    onAuthChange() {
      return () => {};
    },

    /* ---- profiles ---- */
    async getOwnProfile(user) {
      const u = load().users[user.id];
      if (!u) fail("Account not found.");
      return ownProfile(u);
    },
    async updateProfile(userId, patch) {
      const db = load();
      const u = db.users[userId];
      if (!u) fail("Account not found.");
      const allowed = [
        "display_name",
        "bio",
        "avatar_url",
        "bg_color",
        "bg_image_url",
        "accent_color",
        "profile_visibility",
        "friends_visibility",
        "agenda_visibility",
      ];
      allowed.forEach((k) => {
        if (k in patch) u[k] = patch[k];
      });
      save(db);
      return ownProfile(u);
    },
    async getProfiles(ids) {
      const db = load(),
        me = requireMe(db);
      return [...new Set(ids)]
        .map((id) => db.users[id])
        .filter((u) => u && canViewProfile(db, me, u))
        .map(publicProfile);
    },
    async uploadImage(_userId, _kind, blob) {
      return readAsDataURL(blob);
    },

    /* ---- agenda, groups, hangouts ---- */
    async loadCore() {
      const db = load(),
        me = requireMe(db);
      return {
        groups: db.groups
          .filter((g) => groupRows(db, g).some((m) => m.user_id === me))
          .map((g) => withMembers(db, g)),
        hangouts: db.hangouts
          .filter(
            (h) =>
              h.host_id === me ||
              db.hangout_invites.some(
                (i) => i.hangout_id === h.id && i.user_id === me,
              ),
          )
          .map((h) => ({
            ...h,
            hangout_invites: db.hangout_invites
              .filter(
                (i) =>
                  i.hangout_id === h.id && (h.host_id === me || i.user_id === me),
              )
              .map((i) => ({ user_id: i.user_id, status: i.status })),
          })),
        availability: db.availability[me] || [],
        availabilityDays: db.availability_days[me] || [],
      };
    },
    async saveAvailability(rows) {
      const db = load(),
        me = requireMe(db);
      db.availability[me] = rows.map((r) => ({
        day_of_week: r.day_of_week,
        status: r.status,
        guest_limit: r.guest_limit,
        available_from: r.available_from || null,
      }));
      save(db);
      return db.availability[me];
    },
    async getAvailabilityOf(userId) {
      const db = load(),
        me = requireMe(db);
      const target = db.users[userId];
      if (!target) return [];
      const shared =
        userId === me ||
        (areFriends(db, me, userId) &&
          (target.agenda_visibility || "friends") === "friends");
      return shared ? (db.availability[userId] || []).map((a) => ({ ...a })) : [];
    },
    async saveAvailabilityDay(day, row) {
      const db = load(),
        me = requireMe(db);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) fail("That date is not valid.");
      const list = (db.availability_days[me] || []).filter((r) => r.day !== day);
      if (row)
        list.push({ day, status: row.status, guest_limit: row.guest_limit, available_from: row.available_from || null });
      db.availability_days[me] = list;
      save(db);
      return row ? { day, ...row } : null;
    },
    async getAvailabilityDaysOf(userId) {
      const db = load(),
        me = requireMe(db);
      const target = db.users[userId];
      if (!target) return [];
      const shared =
        userId === me ||
        (areFriends(db, me, userId) &&
          (target.agenda_visibility || "friends") === "friends");
      return shared ? (db.availability_days[userId] || []).map((a) => ({ ...a })) : [];
    },
    async listHangoutsOf(userId) {
      const db = load(),
        me = requireMe(db);
      const now = Date.now();
      const inGroup = (gid) => {
        const g = db.groups.find((x) => x.id === gid);
        return Boolean(g) && groupRows(db, g).some((m) => m.user_id === me);
      };
      return db.hangouts
        .filter(
          (h) =>
            new Date(h.ends_at).getTime() >= now &&
            // they host it, or they are going to it
            (h.host_id === userId ||
              db.hangout_invites.some(
                (i) => i.hangout_id === h.id && i.user_id === userId && i.status === "going",
              )) &&
            // and I am allowed to see it
            (h.host_id === me ||
              db.hangout_invites.some(
                (i) => i.hangout_id === h.id && i.user_id === me,
              ) ||
              (h.privacy === "friends" && areFriends(db, me, h.host_id)) ||
              (h.privacy === "group" && h.group_id && inGroup(h.group_id))),
        )
        .sort((a, b) => new Date(a.starts_at) - new Date(b.starts_at))
        .slice(0, 20)
        .map((h) => ({ ...h }));
    },
    async inviteToHangout(hangoutId, userIds) {
      const db = load(),
        me = requireMe(db);
      const h = db.hangouts.find((x) => x.id === hangoutId && x.host_id === me);
      if (!h) fail("Only the host can invite people.");
      const ids = [...new Set(userIds)].filter((id) => id && id !== me);
      const grp = h.group_id && db.groups.find((g) => g.id === h.group_id);
      const inGroup = (id) => grp && groupRows(db, grp).some((m) => m.user_id === id);
      if (ids.some((id) => !areFriends(db, me, id) && !inGroup(id)))
        fail("You can only invite your friends or members of this hangout's group.");
      const have = db.hangout_invites.filter((i) => i.hangout_id === hangoutId);
      if (have.length + ids.length > 100)
        fail("A hangout can have at most 100 invitations.");
      let added = 0;
      ids.forEach((id) => {
        if (!have.some((i) => i.user_id === id)) {
          db.hangout_invites.push({
            hangout_id: hangoutId,
            user_id: id,
            status: "invited",
            invited_at: nowISO(),
          });
          added++;
        }
      });
      save(db);
      return added;
    },
    async respondToHangout(hangoutId, status, comment = "") {
      const db = load(),
        me = requireMe(db);
      if (!["going", "declined"].includes(status))
        fail("Choose going or declined.");
      const note = String(comment || "").trim();
      if (note.length > 200) fail("Comments can be at most 200 characters.");
      const h = db.hangouts.find((x) => x.id === hangoutId);
      const mine = db.hangout_invites.find(
        (i) => i.hangout_id === hangoutId && i.user_id === me,
      );
      const grp = h && h.group_id && db.groups.find((g) => g.id === h.group_id);
      const canSee =
        h &&
        (mine ||
          (h.privacy === "friends" && areFriends(db, me, h.host_id)) ||
          (h.privacy === "group" && grp && groupRows(db, grp).some((m) => m.user_id === me)));
      if (!canSee) fail("That hangout is not available.");
      if (h.host_id === me) fail("You are the host of this hangout.");
      if (new Date(h.ends_at) < new Date()) fail("That hangout is already over.");
      const going = db.hangout_invites.filter(
        (i) => i.hangout_id === hangoutId && i.status === "going",
      ).length;
      if (status === "going" && !(mine && mine.status === "going") && going >= (Number(h.guest_limit) || 0))
        fail("This hangout is full.");
      if (mine) {
        mine.status = status;
        mine.comment = note || null;
      } else
        db.hangout_invites.push({
          hangout_id: hangoutId,
          user_id: me,
          status,
          comment: note || null,
          invited_at: nowISO(),
        });
      save(db);
    },
    /* ---- requests for a moment with a friend ---- */
    async listMomentRequests() {
      const db = load(),
        me = requireMe(db);
      return db.moment_requests
        .filter((m) => m.requester_id === me || m.recipient_id === me)
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, 60)
        .map((m) => ({ ...m }));
    },
    async requestMoment(rec) {
      const db = load(),
        me = requireMe(db);
      const to = rec.recipient_id;
      if (!to || to === me) fail("Pick a friend.");
      if (!areFriends(db, me, to)) fail("You can only ask your friends.");
      const title = String(rec.title || "").trim() || "Hangout";
      const note = String(rec.note || "").trim();
      if (title.length > 70) fail("The title can be at most 70 characters.");
      if (note.length > 200) fail("The message can be at most 200 characters.");
      momentTimeCheck(rec.starts_at, rec.ends_at);
      {
        // the friend can say from which time on people may ask
        const s = new Date(rec.starts_at),
          p2 = (n) => String(n).padStart(2, "0");
        const day = `${s.getFullYear()}-${p2(s.getMonth() + 1)}-${p2(s.getDate())}`;
        const at = `${p2(s.getHours())}:${p2(s.getMinutes())}`;
        const own = (db.availability_days[to] || []).find((r) => r.day === day);
        const row =
          own || (db.availability[to] || []).find((r) => Number(r.day_of_week) === (s.getDay() + 6) % 7);
        if (row && row.status !== "not_available" && row.available_from && at < row.available_from)
          fail(`They only take requests from ${row.available_from} on that day.`);
      }
      if (
        db.moment_requests.filter(
          (m) => m.requester_id === me && m.recipient_id === to && m.status === "pending",
        ).length >= 5
      )
        fail("You already have 5 open requests with this friend. Wait for an answer first.");
      const row = {
        id: uid(),
        requester_id: me,
        recipient_id: to,
        title,
        starts_at: new Date(rec.starts_at).toISOString(),
        ends_at: new Date(rec.ends_at).toISOString(),
        note: note || null,
        status: "pending",
        proposed_by: me,
        hangout_id: null,
        created_at: nowISO(),
        updated_at: nowISO(),
      };
      db.moment_requests.push(row);
      save(db);
      return row.id;
    },
    async respondMoment(id, action, rec = {}) {
      const db = load(),
        me = requireMe(db);
      if (!["accept", "decline", "counter", "cancel"].includes(action)) fail("Unknown answer.");
      const note = String(rec.note || "").trim();
      if (note.length > 200) fail("The message can be at most 200 characters.");
      const r = db.moment_requests.find(
        (m) => m.id === id && (m.requester_id === me || m.recipient_id === me),
      );
      if (!r) fail("That request is not available.");
      if (r.status !== "pending") fail("This request has already been answered.");
      if (action === "cancel") {
        if (r.proposed_by !== me)
          fail("Only the person who asked can cancel. You can decline instead.");
        r.status = "cancelled";
      } else {
        if (r.proposed_by === me) fail("Waiting for the other person to answer.");
        if (action === "decline") {
          r.status = "declined";
          r.note = note || r.note;
        } else if (action === "counter") {
          momentTimeCheck(rec.starts_at, rec.ends_at);
          r.starts_at = new Date(rec.starts_at).toISOString();
          r.ends_at = new Date(rec.ends_at).toISOString();
          r.note = note || null;
          r.proposed_by = me;
        } else {
          if (new Date(r.starts_at) <= new Date())
            fail("That time has already passed. Suggest another time instead.");
          const h = {
            id: uid(),
            host_id: r.requester_id,
            group_id: null,
            title: r.title,
            starts_at: r.starts_at,
            ends_at: r.ends_at,
            guest_limit: 5,
            privacy: "private",
            created_at: nowISO(),
          };
          db.hangouts.push(h);
          db.hangout_invites.push({
            hangout_id: h.id,
            user_id: r.recipient_id,
            status: "going",
            comment: null,
            invited_at: nowISO(),
          });
          r.status = "accepted";
          r.hangout_id = h.id;
          r.note = note || r.note;
        }
      }
      r.updated_at = nowISO();
      save(db);
    },
    async listGuests(hangoutId) {
      const db = load(),
        me = requireMe(db);
      const h = db.hangouts.find((x) => x.id === hangoutId);
      if (!h) return [];
      const mine = db.hangout_invites.some(
        (i) => i.hangout_id === hangoutId && i.user_id === me,
      );
      const grp = h.group_id && db.groups.find((g) => g.id === h.group_id);
      const canSee =
        h.host_id === me ||
        mine ||
        (h.privacy === "friends" && areFriends(db, me, h.host_id)) ||
        (h.privacy === "group" && grp && groupRows(db, grp).some((m) => m.user_id === me));
      if (!canSee) return [];
      return db.hangout_invites
        .filter(
          (i) =>
            i.hangout_id === hangoutId &&
            (i.status === "going" || i.user_id === me || h.host_id === me),
        )
        .map((i) => ({
          user_id: i.user_id,
          status: i.status,
          comment: i.comment || null,
        }));
    },
    async createHangout(rec) {
      const db = load(),
        me = requireMe(db);
      const saved = { ...rec, id: uid(), host_id: me, created_at: nowISO() };
      db.hangouts.push(saved);
      save(db);
      return saved;
    },
    async createGroup(rec) {
      const db = load(),
        me = requireMe(db);
      const saved = {
        id: uid(),
        owner_id: me,
        name: rec.name,
        description: rec.description || "",
        image_url: rec.image_url || null,
        created_at: nowISO(),
      };
      db.groups.push(saved);
      db.group_members.push({
        group_id: saved.id,
        user_id: me,
        role: "owner",
        joined_at: nowISO(),
      });
      joinGroupChat(db, saved.id, me);
      save(db);
      return withMembers(db, saved);
    },
    async addGroupMembers(groupId, memberIds) {
      const db = load(),
        me = requireMe(db);
      ownedGroup(db, me, groupId, "add people");
      const ids = [...new Set(memberIds)].filter((id) => id && id !== me);
      if (!ids.length) fail("Pick at least one friend to add.");
      if (ids.some((id) => !areFriends(db, me, id)))
        fail("You can only add your friends.");
      if (
        db.group_blocks.some(
          (b) => b.group_id === groupId && ids.includes(b.user_id),
        )
      )
        fail("Someone you picked is blocked from this group. Unblock them first.");
      const g = db.groups.find((x) => x.id === groupId);
      if (groupRows(db, g).length + ids.length > 50)
        fail("Groups are limited to 50 people.");
      ids.forEach((id) => {
        if (
          !db.group_members.some(
            (m) => m.group_id === groupId && m.user_id === id,
          )
        )
          {
            db.group_members.push({
              group_id: groupId,
              user_id: id,
              role: "member",
              joined_at: nowISO(),
            });
            joinGroupChat(db, groupId, id);
          }
      });
      save(db);
    },
    async removeGroupMember(groupId, userId, block = false) {
      const db = load(),
        me = requireMe(db);
      ownedGroup(db, me, groupId, "remove people");
      if (userId === me)
        fail("The owner cannot be removed. Delete the group instead.");
      const before = db.group_members.length;
      db.group_members = db.group_members.filter(
        (m) => !(m.group_id === groupId && m.user_id === userId),
      );
      if (db.group_members.length === before)
        fail("That person is not in this group.");
      leaveGroupChat(db, groupId, userId);
      if (
        block &&
        !db.group_blocks.some(
          (b) => b.group_id === groupId && b.user_id === userId,
        )
      )
        db.group_blocks.push({
          group_id: groupId,
          user_id: userId,
          blocked_by: me,
          created_at: nowISO(),
        });
      save(db);
    },
    async listGroupBlocks(groupId) {
      const db = load(),
        me = requireMe(db);
      if (!db.groups.some((g) => g.id === groupId && g.owner_id === me))
        return [];
      return db.group_blocks
        .filter((b) => b.group_id === groupId)
        .map((b) => ({ user_id: b.user_id }));
    },
    async unblockGroupMember(groupId, userId) {
      const db = load(),
        me = requireMe(db);
      ownedGroup(db, me, groupId, "unblock people");
      db.group_blocks = db.group_blocks.filter(
        (b) => !(b.group_id === groupId && b.user_id === userId),
      );
      save(db);
    },
    async leaveGroup(groupId) {
      const db = load(),
        me = requireMe(db);
      if (db.groups.some((g) => g.id === groupId && g.owner_id === me))
        fail("The owner cannot leave. Delete the group instead.");
      db.group_members = db.group_members.filter(
        (m) => !(m.group_id === groupId && m.user_id === me),
      );
      leaveGroupChat(db, groupId, me);
      save(db);
    },
    async deleteGroup(groupId) {
      const db = load(),
        me = requireMe(db);
      ownedGroup(db, me, groupId, "delete it");
      const chat = groupChatOf(db, groupId);
      if (chat) {
        db.conversations = db.conversations.filter((c) => c.id !== chat.id);
        db.members = db.members.filter((m) => m.conversation_id !== chat.id);
        db.messages = db.messages.filter((m) => m.conversation_id !== chat.id);
      }
      db.groups = db.groups.filter((g) => g.id !== groupId);
      db.group_members = db.group_members.filter((m) => m.group_id !== groupId);
      db.group_blocks = db.group_blocks.filter((b) => b.group_id !== groupId);
      db.hangouts.forEach((h) => {
        if (h.group_id === groupId) h.group_id = null;
      });
      save(db);
    },

    /* ---- friends ---- */
    async listFriendships() {
      const db = load(),
        me = requireMe(db);
      return db.friendships
        .filter((f) => f.requester_id === me || f.addressee_id === me)
        .map((f) => ({ ...f }));
    },
    async listFriendIds(userId) {
      const db = load(),
        me = requireMe(db),
        target = db.users[userId];
      if (!target || !canViewFriendsOf(db, me, target)) return [];
      return db.friendships
        .filter(
          (f) =>
            f.status === "accepted" &&
            (f.requester_id === userId || f.addressee_id === userId),
        )
        .map((f) =>
          f.requester_id === userId ? f.addressee_id : f.requester_id,
        )
        .filter((id) => db.users[id]);
    },
    async sendRequest(email) {
      const db = load(),
        me = requireMe(db);
      const clean = String(email || "")
        .trim()
        .toLowerCase();
      if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(clean))
        fail("Please enter a valid email address.");
      const target = Object.values(db.users).find(
        (u) => u.email.toLowerCase() === clean,
      );
      if (target && target.id === me) return "self";
      if (
        db.friendships.filter(
          (f) => f.requester_id === me && f.status === "pending",
        ).length >= 50
      )
        fail(
          "You have too many pending friend requests. Wait for some replies first.",
        );
      if (!target) return "sent";
      const existing = db.friendships.find((f) => samePair(f, me, target.id));
      if (existing) {
        if (existing.status === "accepted") return "already_friends";
        if (existing.requester_id === me) return "already_pending";
        existing.status = "accepted";
        existing.responded_at = nowISO();
        existing.invited_email = null;
        save(db);
        return "accepted";
      }
      db.friendships.push({
        id: uid(),
        requester_id: me,
        addressee_id: target.id,
        status: "pending",
        invited_email: clean,
        created_at: nowISO(),
        responded_at: null,
      });
      save(db);
      return "sent";
    },
    async respond(requestId, accept) {
      const db = load(),
        me = requireMe(db);
      const f = db.friendships.find(
        (x) =>
          x.id === requestId && x.addressee_id === me && x.status === "pending",
      );
      if (!f) fail("That friend request is no longer available.");
      if (accept) {
        f.status = "accepted";
        f.responded_at = nowISO();
        f.invited_email = null;
      } else db.friendships = db.friendships.filter((x) => x.id !== requestId);
      save(db);
    },
    async removeFriendship(id) {
      const db = load(),
        me = requireMe(db);
      db.friendships = db.friendships.filter(
        (f) =>
          !(f.id === id && (f.requester_id === me || f.addressee_id === me)),
      );
      save(db);
    },

    /* ---- chats ---- */
    async listConversations() {
      const db = load(),
        me = requireMe(db);
      const mine = myConversationIds(db, me);
      return db.conversations
        .filter((c) => mine.has(c.id))
        .map((c) => ({
          ...c,
          members: db.members
            .filter((m) => m.conversation_id === c.id)
            .map((m) => ({
              user_id: m.user_id,
              role: m.role,
              last_read_at: m.last_read_at,
            })),
        }));
    },
    async listRecentMessages() {
      const db = load(),
        me = requireMe(db);
      const mine = myConversationIds(db, me);
      return db.messages
        .filter((m) => mine.has(m.conversation_id))
        .sort((a, b) => new Date(b.created_at) - new Date(a.created_at))
        .slice(0, 300);
    },
    async listMessages(conversationId, limit = 100) {
      const db = load(),
        me = requireMe(db);
      if (!myConversationIds(db, me).has(conversationId))
        fail("You are not in this chat.");
      return db.messages
        .filter((m) => m.conversation_id === conversationId)
        .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
        .slice(-limit);
    },
    async sendMessage(conversationId, text) {
      const db = load(),
        me = requireMe(db);
      const body = cleanBody(text);
      const convo = db.conversations.find((c) => c.id === conversationId);
      if (!convo || !myConversationIds(db, me).has(conversationId))
        fail("You are not in this chat.");
      if (convo.kind === "direct") {
        const other = db.members.find(
          (m) => m.conversation_id === convo.id && m.user_id !== me,
        );
        if (!other || !areFriends(db, me, other.user_id))
          fail("You can only message friends.");
      }
      const message = {
        id: uid(),
        conversation_id: conversationId,
        sender_id: me,
        body,
        created_at: nowISO(),
      };
      db.messages.push(message);
      save(db);
      return message;
    },
    async startDirect(friendId) {
      const db = load(),
        me = requireMe(db);
      if (friendId === me || !areFriends(db, me, friendId))
        fail("You can only message friends.");
      const key = [me, friendId].sort().join(":");
      let convo = db.conversations.find((c) => c.direct_key === key);
      if (!convo) {
        convo = {
          id: uid(),
          kind: "direct",
          title: null,
          direct_key: key,
          created_by: me,
          created_at: nowISO(),
        };
        db.conversations.push(convo);
      }
      [me, friendId].forEach((id) => {
        if (
          !db.members.some(
            (m) => m.conversation_id === convo.id && m.user_id === id,
          )
        )
          db.members.push({
            conversation_id: convo.id,
            user_id: id,
            role: "member",
            joined_at: nowISO(),
            last_read_at: nowISO(),
          });
      });
      save(db);
      return convo.id;
    },
    async createGroupChat(title, memberIds) {
      const db = load(),
        me = requireMe(db);
      const name = String(title || "").trim();
      if (!name || name.length > 60)
        fail("Give your group chat a name (up to 60 characters).");
      const ids = [...new Set(memberIds)].filter((id) => id !== me);
      if (ids.length < 2) fail("Pick at least two friends for a group chat.");
      if (ids.length > 49) fail("Group chats are limited to 50 people.");
      if (ids.some((id) => !areFriends(db, me, id)))
        fail("You can only add your friends.");
      const convo = {
        id: uid(),
        kind: "group",
        title: name,
        direct_key: null,
        created_by: me,
        created_at: nowISO(),
      };
      db.conversations.push(convo);
      db.members.push({
        conversation_id: convo.id,
        user_id: me,
        role: "admin",
        joined_at: nowISO(),
        last_read_at: nowISO(),
      });
      ids.forEach((id) =>
        db.members.push({
          conversation_id: convo.id,
          user_id: id,
          role: "member",
          joined_at: nowISO(),
          last_read_at: nowISO(),
        }),
      );
      save(db);
      return convo.id;
    },
    async addMembers(conversationId, memberIds) {
      const db = load(),
        me = requireMe(db);
      const convo = db.conversations.find((c) => c.id === conversationId);
      const mine = db.members.find(
        (m) => m.conversation_id === conversationId && m.user_id === me,
      );
      if (!convo || convo.kind !== "group" || !mine)
        fail("You can only add people to a group chat you are in.");
      memberIds = [...new Set(memberIds)].filter((id) => id && id !== me);
      if (!memberIds.length) fail("Pick at least one friend to add.");
      if (memberIds.some((id) => !areFriends(db, me, id)))
        fail("You can only add your friends.");
      const count = db.members.filter(
        (m) => m.conversation_id === conversationId,
      ).length;
      if (count + memberIds.length > 50)
        fail("Group chats are limited to 50 people.");
      memberIds.forEach((id) => {
        if (
          !db.members.some(
            (m) => m.conversation_id === conversationId && m.user_id === id,
          )
        )
          db.members.push({
            conversation_id: conversationId,
            user_id: id,
            role: "member",
            joined_at: nowISO(),
            last_read_at: nowISO(),
          });
      });
      save(db);
    },
    async openGroupChat(groupId) {
      const db = load(),
        me = requireMe(db);
      const grp = db.groups.find((x) => x.id === groupId);
      if (grp && grp.owner_id === me && !db.group_members.some((m) => m.group_id === groupId && m.user_id === me))
        db.group_members.push({ group_id: groupId, user_id: me, role: "owner", joined_at: nowISO() });
      if (!db.group_members.some((m) => m.group_id === groupId && m.user_id === me))
        fail("Only members of this group can open its chat.");
      const had = groupChatOf(db, groupId);
      const c = joinGroupChat(db, groupId, me);
      if (!had)
        db.group_members
          .filter((m) => m.group_id === groupId)
          .forEach((m) => joinGroupChat(db, groupId, m.user_id));
      save(db);
      return c.id;
    },
    async leaveChat(conversationId) {
      const db = load(),
        me = requireMe(db);
      db.members = db.members.filter(
        (m) => !(m.conversation_id === conversationId && m.user_id === me),
      );
      const left = db.members.filter((m) => m.conversation_id === conversationId);
      if (!left.length) {
        db.conversations = db.conversations.filter(
          (c) => c.id !== conversationId,
        );
        db.messages = db.messages.filter(
          (m) => m.conversation_id !== conversationId,
        );
      } else if (!left.some((m) => m.role === "admin")) {
        const convo = db.conversations.find((c) => c.id === conversationId);
        if (convo && convo.kind === "group")
          left.sort((a, b) => String(a.joined_at).localeCompare(String(b.joined_at)))[0].role = "admin";
      }
      save(db);
    },
    async deleteChat(conversationId) {
      const db = load(),
        me = requireMe(db);
      const convo = db.conversations.find((c) => c.id === conversationId);
      const mine = db.members.find(
        (m) => m.conversation_id === conversationId && m.user_id === me,
      );
      if (!convo || !mine) fail("That chat is not available.");
      if (convo.kind === "group" && mine.role !== "admin")
        fail("Only group admins can delete a group chat.");
      db.conversations = db.conversations.filter((c) => c.id !== conversationId);
      db.members = db.members.filter((m) => m.conversation_id !== conversationId);
      db.messages = db.messages.filter((m) => m.conversation_id !== conversationId);
      save(db);
    },
    async removeChatMember(conversationId, userId) {
      const db = load(),
        me = requireMe(db);
      const convo = db.conversations.find((c) => c.id === conversationId);
      const mine = db.members.find(
        (m) => m.conversation_id === conversationId && m.user_id === me,
      );
      if (!convo || convo.kind !== "group" || !mine || mine.role !== "admin")
        fail("Only group admins can remove people.");
      if (userId === me) fail('Use "Leave chat" to leave yourself.');
      const before = db.members.length;
      db.members = db.members.filter(
        (m) => !(m.conversation_id === conversationId && m.user_id === userId),
      );
      if (db.members.length === before) fail("That person is not in this chat.");
      save(db);
    },
    async markRead(conversationId) {
      const db = load(),
        me = requireMe(db);
      const m = db.members.find(
        (x) => x.conversation_id === conversationId && x.user_id === me,
      );
      if (m) {
        m.last_read_at = nowISO();
        save(db);
      }
    },

    /* ---- live updates: other tabs change localStorage, we hear about it ---- */
    subscribe(_userId, onChange, onGroupChange) {
      const handler = (e) => {
        if (e.key === KEY) {
          onChange();
          if (onGroupChange) onGroupChange();
        }
      };
      window.addEventListener("storage", handler);
      return () => window.removeEventListener("storage", handler);
    },
  });
})();
