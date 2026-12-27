# Publish to WordPress

Publish — and update — your Obsidian notes on **WordPress** in one click, directly via the native WordPress REST API or through a custom webhook (e.g. **n8n**, Make, Zapier).

No WordPress plugin to install. Works on **desktop and mobile**.

![Publish to WordPress workflow: Obsidian note to WordPress draft in 1 click](docs/demo-workflow.png)

## Features

- **Zero setup on WordPress**: uses WordPress's built-in **Application Passwords** over HTTPS — nothing extra to install on your site.
- **Create & update without duplicates**: saves `wp_post_id` into your note's frontmatter on first publish so re-publishing updates the existing post instead of creating a duplicate (without accidentally unpublishing live posts).
- **Automatic featured + inline images**: uploads the featured image (`image:` or first embedded image) **and** all inline embedded images (`![[screenshot.png|alt]]`) directly to the WordPress Media Library and rewrites them as clean `<figure><img></figure>` HTML.
- **Multiple WordPress site profiles**: route notes automatically to different WordPress sites by **folder**, **tag**, or explicit `wp_site` frontmatter.
- **Full WordPress metadata from frontmatter**: title, slug, excerpt, status (`draft`, `publish`, `pending`, `private`), categories, tags (auto-resolved or created), and Yoast / Rank Math SEO fields.
- **Clean Markdown → HTML conversion**: headings, bold, italic, strikethrough, links, wikilinks (converted to clean text), bullet & numbered lists, quotes, inline code, and fenced code blocks.
- **Whole note or optional marker**: publishes the full note out of the box (frontmatter stripped), or only content after a configurable marker line.
- **Built-in connection test** + optional **custom webhook** mode for n8n/automation pipelines.

---

## Quick start (WordPress direct REST)

### 1. Create an Application Password in WordPress
In your WordPress admin: **Users → Profile → Application Passwords** → enter a name (e.g. `Obsidian`) → **Add new application password** → copy the generated password.

> Requires **HTTPS** — WordPress rejects Application Passwords over plain HTTP.

### 2. Configure the plugin
Open **Settings → Publish to WordPress**:

![Publish to WordPress settings screen in Obsidian](docs/demo-settings.png)

- **Backend**: `WordPress (direct REST)`
- **Site URL**: `https://your-site.com`
- **Username**: your WordPress *login* (not your email)
- **Application password**: the password generated in step 1 (with or without spaces)
- Click **Test connection** to confirm everything works.

### 3. Publish or update a note
Open any note and click the **ribbon upload icon → Publish / update WordPress draft** (or run the command *Publish current note as draft (or update existing post)*).

- First click: creates a draft in WordPress and writes `wp_post_id` into your note's frontmatter.
- Subsequent clicks: updates that exact WordPress post in place (preserving its current WordPress status unless you set `wp_status` in frontmatter).

---

## Multiple WordPress sites

Under **Settings → Publish to WordPress → Additional WordPress sites**, click **+ Add site profile** to configure extra sites.

When publishing a note, the target site is chosen in this priority order:
1. Explicit frontmatter `wp_site: <profile name>` (use `default` to force the default site)
2. Longest matching **Auto-match folder** (e.g. `Blog/Tech`)
3. Matching **Auto-match tag** (e.g. `#tech`)
4. **Default WordPress site**

---

## Frontmatter reference

All properties are optional:

| Property | Example | Behavior |
|---|---|---|
| `wp_title` | `"My Article"` | Custom post title (falls back to the file name). |
| `wp_post_id` | `412` | Set automatically after first publish; enables in-place updates on subsequent clicks. |
| `wp_site` | `"tech-blog"` | Target a specific WordPress site profile by name. |
| `wp_status` | `draft` / `publish` / `pending` / `private` | Post status. Defaults to `draft` on create; preserved on update if omitted. |
| `wp_slug` | `"my-article"` | Custom URL slug. |
| `wp_excerpt` | `"Short summary..."` | Post excerpt. |
| `wp_categories` | `[Guides, Obsidian]` or `"Guides, Obsidian"` | Category names (resolved or created automatically) or numeric IDs. |
| `wp_tags` | `[obsidian, wordpress]` | Tag names (resolved or created automatically) or numeric IDs. |
| `image` | `cover.png` or `[[cover.png]]` | Featured image (falls back to the first embedded image `![[...]]` in the note). |
| `wp_seo_title` | `"SEO Title"` | Maps to Yoast (`_yoast_wpseo_title`) and Rank Math (`rank_math_title`) post meta. |
| `wp_seo_description` | `"Meta description..."` | Maps to Yoast (`_yoast_wpseo_metadesc`) and Rank Math (`rank_math_description`). |
| `wp_seo_keyword` | `"obsidian wordpress"` | Maps to Yoast (`_yoast_wpseo_focuskw`) and Rank Math (`rank_math_focus_keyword`). |
| `targets` | `[blog, newsletter]` | Target list sent in **Queue** action (webhook mode only; legacy `cibles` is also supported). |

> **Note on Yoast / Rank Math meta fields**: WordPress only writes custom `meta` keys over REST when those keys are registered with `show_in_rest => true` on your WordPress site (Rank Math Pro / REST API module or a small `register_post_meta` snippet). If not exposed, WordPress safely ignores `meta` and still publishes the post.

---

## Custom webhook backend (n8n / automation)

Switch **Backend** to `Custom webhook (n8n…)` and set your endpoint URL(s). The plugin sends a `POST` request with a JSON payload:

- **Draft action** → `{ title, content, status, wp_post_id?, slug?, excerpt?, categories?, tags?, image_b64?, image_name?, image_mime? }`
- **Queue action** → `{ targets, wp_title, wp_content, image_b64?, image_name?, image_mime? }`

---

## Troubleshooting

### `Request failed, status 401`
Authentication was rejected by WordPress. Two common causes:

1. **Wrong username or Application Password.** Use your WordPress *login*, not your email address, and test with the **Test connection** button.
2. **Your host strips the `Authorization` header.** Common on shared hosting with Apache + PHP-FastCGI (e.g. some OVH plans). Add this to your site's **root `.htaccess`**, *above* `# BEGIN WordPress`:

   ```apache
   SetEnvIf Authorization "(.*)" HTTP_AUTHORIZATION=$1
   <IfModule mod_rewrite.c>
   RewriteEngine On
   RewriteCond %{HTTP:Authorization} .
   RewriteRule .* - [E=HTTP_AUTHORIZATION:%{HTTP:Authorization}]
   </IfModule>
   ```

   Then retry.

---

## Feedback & Issues

Found a bug or have an idea for the next version? [Open an issue on GitHub](https://github.com/DevidCode/obsidian-publish-to-wordpress/issues).

## Support

If this plugin saves you time, you can support its maintenance and upcoming features on [Ko-fi](https://ko-fi.com/devidcode).

## License

[MIT](LICENSE)
