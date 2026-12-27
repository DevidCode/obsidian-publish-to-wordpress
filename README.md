# Publish to WordPress

Publish, update, schedule — and import — WordPress posts and pages directly from **Obsidian**, via the native WordPress REST API or a custom webhook (e.g. **n8n**, Make, Zapier).

No WordPress plugin to install. Works on **desktop and mobile**.

![Publish to WordPress workflow: Obsidian note to WordPress draft in 1 click](docs/demo-workflow.png)

## Features

- **Zero setup on WordPress**: uses WordPress's built-in **Application Passwords** over HTTPS — nothing extra to install on your site.
- **Native Gutenberg blocks**: wraps headings, paragraphs, lists, images, quotes, code blocks, separators, and tables in native WordPress Gutenberg block markup (optional toggle for plain HTML).
- **Rich Markdown & Obsidian syntax**: supports headings, bold/italic/strikethrough, links, wikilinks (converted to clean text), lists, quotes, fenced code blocks, **Markdown tables** (with alignment), and **Obsidian callouts** (`> [!tip]`, `> [!warning]`, `> [!note]`, etc.).
- **Create & update without duplicates**: stores `wp_post_id` in frontmatter on first publish so subsequent clicks update the post in place without unpublishing live posts — with a clickable **Open in WordPress ↗** link right in the notice.
- **Smart image uploads (featured + inline, deduplicated)**: uploads featured images and all inline `![[image.png|alt]]` embeds to the WordPress Media Library, and caches unchanged files locally so repeated updates never create duplicate media.
- **Preview & options modal**: optional confirmation modal before publishing (and always available via **Publish with options…**) to review or override site, title, content type, status, and scheduled publish date.
- **Pages, Custom Post Types & Scheduling**: publish `post`, `page`, or custom REST types (`wp_type`), and schedule future publication with `wp_date`.
- **Multiple WordPress site profiles**: route notes automatically by **folder**, **tag**, or explicit `wp_site` frontmatter.
- **Full WordPress metadata & SEO**: slug, excerpt, categories, tags (auto-resolved or created), and Yoast / Rank Math fields from frontmatter.
- **Round-trip Import (WordPress → Obsidian)**: browse and import existing WordPress posts or pages (including drafts) as clean Markdown notes pre-linked with `wp_post_id`.
- **Whole note or optional marker** + **custom webhook** mode for n8n/automation pipelines.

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

### 3. Publish, update, or import
Click the **ribbon upload icon** (or use the Command Palette):
- **Publish / update WordPress**: 1-click publish (or opens the preview modal if enabled in settings).
- **Publish with options…**: opens the preview modal to pick site, title, type, status, or schedule date.
- **Import from WordPress…**: browse your WordPress posts or pages and import any item as a Markdown note linked via `wp_post_id`.

---

## Multiple WordPress sites

Under **Settings → Publish to WordPress → Additional WordPress sites**, click **+ Add site profile** to configure extra sites.

Target site resolution priority:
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
| `wp_post_id` | `412` | Set automatically after first publish (or import); enables in-place updates. |
| `wp_site` | `"tech-blog"` | Target a specific WordPress site profile by name. |
| `wp_type` | `post` / `page` / `portfolio` | WordPress content type / REST base (default `post`). |
| `wp_status` | `draft` / `publish` / `future` / `pending` / `private` | Post status. Defaults to `draft` (or `future` when `wp_date` is set) on create; preserved on update if omitted. |
| `wp_date` | `"2026-12-31 09:00"` | Publish or scheduled date (`YYYY-MM-DD`, `YYYY-MM-DD HH:mm`, or ISO-8601). |
| `wp_slug` | `"my-article"` | Custom URL slug. |
| `wp_excerpt` | `"Short summary..."` | Post excerpt. |
| `wp_categories` | `[Guides, Obsidian]` or `"Guides, Obsidian"` | Category names (resolved or created automatically) or numeric IDs. |
| `wp_tags` | `[obsidian, wordpress]` | Tag names (resolved or created automatically) or numeric IDs. |
| `image` | `cover.png` or `[[cover.png]]` | Featured image (falls back to the first embedded image `![[...]]` in the note). |
| `wp_seo_title` | `"SEO Title"` | Maps to Yoast (`_yoast_wpseo_title`) and Rank Math (`rank_math_title`) post meta. |
| `wp_seo_description` | `"Meta description..."` | Maps to Yoast (`_yoast_wpseo_metadesc`) and Rank Math (`rank_math_description`). |
| `wp_seo_keyword` | `"obsidian wordpress"` | Maps to Yoast (`_yoast_wpseo_focuskw`) and Rank Math (`rank_math_focus_keyword`). |
| `targets` | `[blog, newsletter]` | Target list sent in **Queue** action (webhook mode only; legacy `cibles` is also supported). |

> **Note on Yoast / Rank Math meta fields**: WordPress only writes custom `meta` keys over REST when those keys are registered with `show_in_rest => true` on your WordPress site. If not exposed, WordPress safely ignores `meta` and still publishes the post.

---

## Custom webhook backend (n8n / automation)

Switch **Backend** to `Custom webhook (n8n…)` and set your endpoint URL(s). The plugin sends a `POST` request with a JSON payload:

- **Draft action** → `{ title, content, status, wp_post_id?, wp_type?, date?, slug?, excerpt?, categories?, tags?, image_b64?, image_name?, image_mime? }`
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
