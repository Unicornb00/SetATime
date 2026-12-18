# SetATime setup

1. Create a free project at supabase.com.
2. Supabase > SQL Editor > run the SQL:
   - Brand new project: run `supabase-setup.sql` (it contains everything).
   - Project where you already ran an older `supabase-setup.sql`: run these, in this order
     (skip any you already ran):
       1. `supabase-friends-chat-update.sql`   friends, privacy, chat
       2. `supabase-groups-update.sql`          group members: add / remove / block
       3. `supabase-agenda-update.sql`          friends see your agenda + hangouts, fixes hangouts
       4. `supabase-chat-update.sql`            group chats: everyone adds friends, admins delete
       5. `supabase-invites-update.sql`         invite all / specific friends to a hangout, RSVPs
       6. `supabase-comments-update.sql`        optional comment with your hangout answer
       7. `supabase-moments-update.sql`         ask friends for a moment: accept / decline / other time
       8. `supabase-groupchat-update.sql`       every friend group gets its own group chat
       9. `supabase-chatdelete-update.sql`      remove chats (private chats too)
      10. `supabase-background-update.sql`      a picture as your background (Settings > Appearance)
      11. `supabase-profilehangouts-update.sql` friends' agenda pages also show hangouts they are going to
      12. `supabase-monthplanner-update.sql`   week + month planner: set a status for one specific date
      13. `supabase-emailcheck-update.sql`      sign-in screen tells people if an email already has an account
      14. `supabase-full-update.sql`            full hangouts / full days: nobody can join past the max guests
3. Supabase > Project Settings > API: copy the Project URL and the `anon` public key into `config.js`.
   Never use the `service_role` key in this file.
4. Optional while testing: Authentication > Providers > Email > turn off "Confirm email".
5. Upload ALL files to your website (https), then hard-refresh the page (Ctrl+Shift+R, or Cmd+Shift+R on Mac).

config.js must contain your own Supabase URL and anon key. Until it does, the site shows a message
that it isn't connected yet and nobody can sign in.

## Forgot password by email

"Forgot your password?" on the sign-in page emails a reset link. For the link to
bring people back to your site, set this once in Supabase:

1. Authentication > URL Configuration
2. Site URL: the address of your SetATime site (for example `https://yoursite.com`)
3. Redirect URLs: add the same address

Without it the link points to the wrong place. Supabase's built-in email sender
only allows a few emails per hour; for many users add your own SMTP provider
under Authentication > Emails. Anyone who is signed in can also change their
password from Settings > Account > Change password.
