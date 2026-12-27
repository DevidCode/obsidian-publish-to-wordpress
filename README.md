# Publish to WordPress

Publish the active Obsidian note as a **WordPress draft** in one click — directly via the native WordPress REST API, or through a custom webhook (e.g. **n8n**, Make, Zapier).

No WordPress plugin to install. Works on **desktop and mobile**.

![Publish to WordPress workflow: Obsidian note to WordPress draft in 1 click](docs/demo-workflow.png)

## Why use this plugin?

- **Zero setup on WordPress**: uses WordPress's built-in **Application Passwords** over HTTPS — nothing extra to install on your site.
- **Whole note or section marker**: publishes the entire note out of the box (frontmatter stripped), or only the content after an optional marker line if you keep private draft notes at the top.
- **Clean Markdown → HTML conversion**: headings, bold, italic, strikethrough, links, wikilinks (converted to clean text), bullet & numbered lists, quotes, inline code, and fenced code blocks.
- **Automatic featured image**: reads `image:` from frontmatter or picks the first embedded image (`![[cover.png]]`) and uploads it straight to the WordPress Media Library.
- **Built-in connection test**: verify your URL, username, and Application Password directly from settings.
- **Optional webhook mode**: send a structured JSON payload (including base64 image) to **n8n** or any custom pipeline for multi-target publishing or scheduling.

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

### 3. Publish a note as a draft
Open any note and click the **ribbon upload icon → Draft to WordPress** (or run the command *Publish current note as draft*).

A new draft appears in your WordPress admin, ready to review and publish.

---

## Frontmatter & formatting

| Property / Setting | Behavior |
|---|---|
| `wp_title` (frontmatter) | Custom post title. Falls back to the note's file name if omitted. |
| `image` (frontmatter) | Featured image (e.g. `cover.png` or `[[cover.png]]`). Falls back to the first embedded image `![[...]]` in the note. |
| `targets` (frontmatter) | Target list sent in **Queue** action (webhook mode only; legacy `cibles` is also supported). |
| **Body start marker** (setting) | Optional. Leave empty to publish the whole note. Set a line such as `**Final post:**` to publish only what follows it. |

---

## Custom webhook backend (n8n / automation)

Switch **Backend** to `Custom webhook (n8n…)` and set your endpoint URL(s). The plugin sends a `POST` request with a JSON payload:

- **Draft action** → `{ title, content, status: "draft", image_b64?, image_name?, image_mime? }`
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

## Feedback & Roadmap

Have a bug to report or a feature you'd love to see? [Open an issue](https://github.com/DevidCode/obsidian-publish-to-wordpress/issues) or add a 👍 reaction on existing feature proposals so I know what to build next:

- Update an existing WordPress post instead of creating a new draft every time
- Upload all inline embedded images (`![[...]]`) inside the post body
- Multiple WordPress site profiles (per folder or tag)
- Categories, tags, excerpt, and Yoast / Rank Math fields from frontmatter

## Support

If this plugin saves you time, you can support its maintenance and upcoming features on [Ko-fi](https://ko-fi.com/devidcode).

## License

[MIT](LICENSE)
