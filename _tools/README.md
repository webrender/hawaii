# The map editor

`/edit/?map=oahu` lets anyone change a guide without an account. Nothing they do
is public until a pull request is merged.

1. The editor (`edit/`) keeps the changes in the visitor's browser and sends them
   when they press **Send**.
2. A Cloudflare Worker (`_tools/worker/`) runs the spam check and opens a pull
   request holding the changes and any photos.
3. A GitHub Action (`.github/workflows/map-edits.yml`) runs
   `_tools/apply_changes.rb`, which edits `_maps/<map>.md` on that pull request,
   touching only the lines that change.
4. You read it and merge it, and GitHub Pages rebuilds the site.

If two people change the same pin, the second pull request says so instead of
overwriting the first.

## Setting it up

Needs a free Cloudflare account and Node.

1. **GitHub token.** Settings → Developer settings → Fine-grained tokens. Give it
   access to only `webrender/hawaii`, with **Contents** and **Pull requests** set
   to read and write. It expires; put the date in your calendar.
2. **Spam check.** In Cloudflare, Turnstile → Add widget, for
   `hawaii.webrender.net`. It gives you a site key (public) and a secret key.
3. **Protect `main`.** Settings → Rules: require a pull request before merging.
   The token can write to the repository, and this keeps it off the live site.
4. **Put the Worker up.** In `_tools/worker`:

       npx wrangler@4 login
       npx wrangler@4 deploy
       npx wrangler@4 secret put GITHUB_TOKEN
       npx wrangler@4 secret put TURNSTILE_SECRET

5. **Tell the site.** In `_config.yml`, set `map_submit_url` to the address that
   `deploy` printed and `turnstile_site_key` to the site key.

The Action must be on `main` before the first submission arrives, because
submissions branch from there.

## Tests

    ruby _tools/test_apply_changes.rb
    node --test _tools/worker/test.mjs
