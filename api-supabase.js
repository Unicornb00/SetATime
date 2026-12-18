/* SetATime Supabase backend. Real accounts, shared data, live chat.
   Every request here is also checked by the row-level-security rules in supabase-setup.sql. */
(() => {
  "use strict";

  const must = ({ data, error }) => {
    if (error) throw error;
    return data;
  };

  window.SetATimeApi = window.SetATimeApi || {};
  window.SetATimeApi.supabase = (client) => ({
    /* ---- accounts ---- */
    async getSession() {
      const { data } = await client.auth.getSession();
      return data.session ? data.session.user : null;
    },
    async signUp({ email, password, name }) {
      const data = must(
        await client.auth.signUp({
          email,
          password,
          options: { data: { display_name: name } },
        }),
      );
      return {
        user: data.session ? data.user : null,
        needsConfirmation: !data.session,
      };
    },
    async signIn({ email, password }) {
      return must(await client.auth.signInWithPassword({ email, password }))
        .user;
    },
    // true = this email has an account, false = it doesn't, null = couldn't check (update not installed yet)
    async emailHasAccount(email) {
      const { data, error } = await client.rpc("email_has_account", { p_email: email });
      if (error) return null;
      return Boolean(data);
    },
    async signOut() {
      await client.auth.signOut();
    },
    onAuthChange(callback) {
      // Keep this callback tiny and synchronous: calling Supabase inside it can deadlock.
      const { data } = client.auth.onAuthStateChange((event, session) =>
        callback(event, session ? session.user : null),
      );
      return () => data.subscription.unsubscribe();
    },

    /* ---- profiles ---- */
    async getOwnProfile(user) {
      const existing = must(
        await client
          .from("profiles")
          .select("*")
          .eq("id", user.id)
          .maybeSingle(),
      );
      if (existing) return existing;
      const name = String(
        (user.user_metadata && user.user_metadata.display_name) ||
          user.email.split("@")[0],
      ).slice(0, 60);
      return must(
        await client
          .from("profiles")
          .insert({ id: user.id, display_name: name })
          .select()
          .single(),
      );
    },
    async updateProfile(userId, patch) {
      return must(
        await client
          .from("profiles")
          .update(patch)
          .eq("id", userId)
          .select()
          .single(),
      );
    },
    async getProfiles(ids) {
      const list = [...new Set(ids)];
      if (!list.length) return [];
      return (
        must(await client.from("profiles").select("*").in("id", list)) || []
      );
    },
    async uploadImage(userId, kind, blob) {
      // profile photos and background pictures both live in the user's own folder
      const bucket = kind === "group" ? "group-images" : "profile-photos";
      const path = `${userId}/${kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
      const { error } = await client.storage
        .from(bucket)
        .upload(path, blob, { contentType: "image/jpeg", upsert: false });
      if (error) throw error;
      return client.storage.from(bucket).getPublicUrl(path).data.publicUrl;
    },

    /* ---- agenda, groups, hangouts ---- */
    async loadCore(userId) {
      const [g, h, a, dd] = await Promise.all([
        client
          .from("groups")
          .select("*,group_members(user_id,role)")
          .order("created_at", { ascending: false }),
        client
          .from("hangouts")
          .select("*,hangout_invites(user_id,status)")
          .order("starts_at", { ascending: true }),
        client.from("availability").select("*").eq("user_id", userId),
        client.from("availability_days").select("*").eq("user_id", userId),
      ]);
      const groups = must(g).map((x) => ({
        ...x,
        member_count: (x.group_members || []).length || 1,
      }));
      let hangouts = [],
        hangoutsError = null;
      try {
        hangouts = must(h) || [];
      } catch (e) {
        console.warn("Could not load hangouts", e);
        hangoutsError = String((e && e.message) || e);
      }
      let availability = [];
      try {
        availability = must(a) || [];
      } catch (e) {
        console.warn("Could not load availability", e);
      }
      if (availability.some((r) => "available_from" in r)) window.__setatimeHasFrom = true;
      let availabilityDays = [];
      try {
        availabilityDays = must(dd) || [];
      } catch (e) {
        console.warn("Could not load planner days (run supabase-monthplanner-update.sql)", e);
      }
      return { groups, hangouts, availability, availabilityDays, hangoutsError };
    },
    // How full are these hangouts? {hangout id: {going, max_guests, hangout_full, day_full}}.
    // Needs supabase-full-update.sql; without it nothing is marked full (the server still refuses).
    async hangoutSpots(ids) {
      if (!ids.length) return {};
      const { data, error } = await client.rpc("hangout_spots", { p_ids: ids });
      if (error) return {};
      return Object.fromEntries((data || []).map((r) => [r.hangout_id, r]));
    },
    async fullDaysOf(userId, from, to) {
      const { data, error } = await client.rpc("full_days_of", { p_user: userId, p_from: from, p_to: to });
      if (error) return [];
      return (data || []).map((d) => String(d).slice(0, 10));
    },
    async cancelHangout(id) {
      const rows = must(await client.from("hangouts").delete().eq("id", id).select("id"));
      if (!rows || !rows.length) throw new Error("Only the host can cancel a hangout.");
    },
    async inviteToHangout(hangoutId, userIds) {
      return (
        must(
          await client.rpc("invite_to_hangout", {
            p_hangout_id: hangoutId,
            p_user_ids: userIds,
          }),
        ) || 0
      );
    },
    async respondToHangout(hangoutId, status, comment = "") {
      must(
        await client.rpc("respond_to_hangout", {
          p_hangout_id: hangoutId,
          p_status: status,
          p_comment: String(comment || "").trim() || null,
        }),
      );
    },
    // The group chat that belongs to a friend group (created if missing).
    async openGroupChat(groupId) {
      return must(await client.rpc("open_group_chat", { p_group_id: groupId }));
    },
    /* ---- requests for a moment with a friend ---- */
    async listMomentRequests() {
      return (
        must(
          await client
            .from("moment_requests")
            .select("*")
            .order("created_at", { ascending: false })
            .limit(60),
        ) || []
      );
    },
    async requestMoment(rec) {
      return must(
        await client.rpc("request_moment", {
          p_recipient: rec.recipient_id,
          p_title: rec.title || null,
          p_starts: rec.starts_at,
          p_ends: rec.ends_at,
          p_note: rec.note || null,
        }),
      );
    },
    async respondMoment(id, action, rec = {}) {
      must(
        await client.rpc("respond_moment_request", {
          p_id: id,
          p_action: action,
          p_starts: rec.starts_at || null,
          p_ends: rec.ends_at || null,
          p_note: rec.note || null,
        }),
      );
    },
    async listGuests(hangoutId) {
      return (
        must(await client.rpc("hangout_guests", { p_hangout_id: hangoutId })) ||
        []
      );
    },
    // A friend's weekly availability (only what the database lets us see).
    async getAvailabilityOf(userId) {
      return (
        must(
          await client
            .from("availability")
            .select("*")
            .eq("user_id", userId),
        ) || []
      );
    },
    // A person's upcoming hangouts that are visible to us.
    async listHangoutsOf(userId) {
      // Hangouts they host AND hangouts they are going to (needs supabase-profilehangouts-update.sql)
      const viaFunction = await client.rpc("hangouts_of", { p_user_id: userId });
      if (!viaFunction.error) return viaFunction.data || [];
      return (
        must(
          await client
            .from("hangouts")
            .select("id,title,starts_at,ends_at,privacy,group_id,guest_limit,host_id")
            .eq("host_id", userId)
            .gte("ends_at", new Date().toISOString())
            .order("starts_at", { ascending: true })
            .limit(20),
        ) || []
      );
    },
    // Date-specific settings for the week/month planner (needs supabase-monthplanner-update.sql)
    async getAvailabilityDaysOf(userId) {
      return (
        must(
          await client
            .from("availability_days")
            .select("*")
            .eq("user_id", userId),
        ) || []
      );
    },
    async saveAvailabilityDay(day, row, userId) {
      if (!row) {
        must(
          await client.from("availability_days").delete().eq("user_id", userId).eq("day", day),
        );
        return null;
      }
      must(
        await client.from("availability_days").upsert(
          {
            user_id: userId,
            day,
            status: row.status,
            guest_limit: row.guest_limit,
            ...(row.available_from || window.__setatimeHasFrom ? { available_from: row.available_from || null } : {}),
          },
          { onConflict: "user_id,day" },
        ),
      );
      return { day, ...row };
    },
    async saveAvailability(rows, userId) {
      // "asks from" is only sent once the database has that column (supabase-monthplanner-update.sql)
      const payload = rows.map((r) => ({
        user_id: userId,
        day_of_week: r.day_of_week,
        status: r.status,
        guest_limit: r.guest_limit,
        ...(r.available_from || window.__setatimeHasFrom ? { available_from: r.available_from || null } : {}),
      }));
      if (rows.some((r) => r.available_from)) window.__setatimeHasFrom = true;
      must(
        await client
          .from("availability")
          .upsert(payload, { onConflict: "user_id,day_of_week" }),
      );
      return payload;
    },
    async createHangout(rec, userId) {
      return must(
        await client
          .from("hangouts")
          .insert({
            host_id: userId,
            title: rec.title,
            starts_at: rec.starts_at,
            ends_at: rec.ends_at,
            guest_limit: rec.guest_limit,
            privacy: rec.privacy,
            group_id: rec.group_id,
          })
          .select()
          .single(),
      );
    },
    async createGroup(rec, userId) {
      const row = must(
        await client
          .from("groups")
          .insert({
            name: rec.name,
            description: rec.description,
            image_url: rec.image_url,
            owner_id: userId,
          })
          .select()
          .single(),
      );
      return {
        ...row,
        member_count: 1,
        group_members: [{ user_id: userId, role: "owner" }],
      };
    },
    async addGroupMembers(groupId, memberIds) {
      must(
        await client.rpc("add_group_members", {
          p_group_id: groupId,
          p_member_ids: memberIds,
        }),
      );
    },
    async removeGroupMember(groupId, userId, block = false) {
      must(
        await client.rpc("remove_group_member", {
          p_group_id: groupId,
          p_user_id: userId,
          p_block: Boolean(block),
        }),
      );
    },
    async listGroupBlocks(groupId) {
      return (
        must(
          await client
            .from("group_blocks")
            .select("user_id")
            .eq("group_id", groupId),
        ) || []
      );
    },
    async unblockGroupMember(groupId, userId) {
      must(
        await client.rpc("unblock_group_member", {
          p_group_id: groupId,
          p_user_id: userId,
        }),
      );
    },
    async leaveGroup(groupId, userId) {
      must(
        await client
          .from("group_members")
          .delete()
          .eq("group_id", groupId)
          .eq("user_id", userId),
      );
    },
    async deleteGroup(groupId) {
      must(await client.from("groups").delete().eq("id", groupId));
    },

    /* ---- friends ---- */
    async listFriendships(userId) {
      return (
        must(
          await client
            .from("friendships")
            .select("*")
            .or(`requester_id.eq.${userId},addressee_id.eq.${userId}`),
        ) || []
      );
    },
    async listFriendIds(userId) {
      const rows =
        must(
          await client
            .from("friendships")
            .select("requester_id,addressee_id")
            .eq("status", "accepted")
            .or(`requester_id.eq.${userId},addressee_id.eq.${userId}`),
        ) || [];
      return rows.map((r) =>
        r.requester_id === userId ? r.addressee_id : r.requester_id,
      );
    },
    async sendRequest(email) {
      return must(
        await client.rpc("send_friend_request", { p_target_email: email }),
      );
    },
    async respond(requestId, accept) {
      must(
        await client.rpc("respond_friend_request", {
          p_request_id: requestId,
          p_accept: accept,
        }),
      );
    },
    async removeFriendship(id) {
      must(await client.from("friendships").delete().eq("id", id));
    },
    async sendPasswordReset(email, redirectTo) {
      const { error } = await client.auth.resetPasswordForEmail(email, {
        redirectTo,
      });
      if (error) throw error;
    },

    async updatePassword(password) {
      const data = must(await client.auth.updateUser({ password }));
      return data.user;
    },
    /* ---- chats ---- */
    async listConversations() {
      const rows =
        must(
          await client
            .from("conversations")
            .select("*,conversation_members(user_id,role,last_read_at)"),
        ) || [];
      return rows.map(({ conversation_members, ...c }) => ({
        ...c,
        members: conversation_members || [],
      }));
    },
    async listRecentMessages() {
      return (
        must(
          await client
            .from("messages")
            .select("*")
            .order("created_at", { ascending: false })
            .limit(300),
        ) || []
      );
    },
    async listMessages(conversationId, limit = 100) {
      const rows =
        must(
          await client
            .from("messages")
            .select("*")
            .eq("conversation_id", conversationId)
            .order("created_at", { ascending: false })
            .limit(limit),
        ) || [];
      return rows.reverse();
    },
    async sendMessage(conversationId, body, userId) {
      return must(
        await client
          .from("messages")
          .insert({ conversation_id: conversationId, sender_id: userId, body })
          .select()
          .single(),
      );
    },
    async startDirect(friendId) {
      return must(
        await client.rpc("start_direct_chat", { p_friend_id: friendId }),
      );
    },
    async createGroupChat(title, memberIds) {
      return must(
        await client.rpc("create_group_chat", {
          p_title: title,
          p_member_ids: memberIds,
        }),
      );
    },
    async addMembers(conversationId, memberIds) {
      must(
        await client.rpc("add_chat_members", {
          p_conversation_id: conversationId,
          p_member_ids: memberIds,
        }),
      );
    },
    async deleteChat(conversationId) {
      const { error } = await client.rpc("delete_chat", {
        p_conversation_id: conversationId,
      });
      if (!error) return;
      // Database not updated yet: group chats can still be deleted the old way.
      if (/could not find|schema cache|does not exist/i.test(error.message || "")) {
        must(
          await client.rpc("delete_group_chat", {
            p_conversation_id: conversationId,
          }),
        );
        return;
      }
      throw error;
    },
    async leaveChat(conversationId, userId) {
      must(
        await client
          .from("conversation_members")
          .delete()
          .eq("conversation_id", conversationId)
          .eq("user_id", userId),
      );
    },
    async removeChatMember(conversationId, userId) {
      must(
        await client.rpc("remove_chat_member", {
          p_conversation_id: conversationId,
          p_user_id: userId,
        }),
      );
    },
    async markRead(conversationId) {
      must(
        await client.rpc("mark_conversation_read", {
          p_conversation_id: conversationId,
        }),
      );
    },

    /* ---- live updates ---- */
    subscribe(userId, onChange, onGroupChange) {
      const channel = client
        .channel("setatime-" + userId)
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "messages" },
          onChange,
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "friendships" },
          onChange,
        )
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "conversation_members" },
          onChange,
        )
        .subscribe();
      // Group changes use their own channel, so a missing setup step for groups
      // can never break live friend and message updates.
      const groupChannel = client
        .channel("setatime-groups-" + userId)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "group_members" },
          onGroupChange || onChange,
        )
        .subscribe();
      // Invitations and answers also get their own channel.
      const inviteChannel = client
        .channel("setatime-invites-" + userId)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "hangout_invites" },
          onGroupChange || onChange,
        )
        .subscribe();
      const momentChannel = client
        .channel("setatime-moments-" + userId)
        .on(
          "postgres_changes",
          { event: "*", schema: "public", table: "moment_requests" },
          onGroupChange || onChange,
        )
        .subscribe();
      return () => {
        client.removeChannel(momentChannel);
        client.removeChannel(channel);
        client.removeChannel(groupChannel);
        client.removeChannel(inviteChannel);
      };
    },
  });
})();
