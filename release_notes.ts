/**
 * Structured "What's New" release notes shown once after a plugin update:
 * 1. Why this update matters (benefits)
 * 2. How to set it up / use it right now
 * 3. Summary of what's new
 */

export interface PublishReleaseNote {
	benefits: string[];
	howTo: string[];
	summary: string[];
}

export const PUBLISH_RELEASE_NOTES: Record<string, PublishReleaseNote> = {
	"1.3.2": {
		benefits: [
			"Draft, publish, update, and schedule WordPress posts directly from Obsidian — with zero WordPress plugin to install.",
			"Your articles arrive in WordPress as native Gutenberg blocks (headings, lists, images, tables, callouts) ready to edit cleanly.",
			"Full compliance with Obsidian's 2026 automated community directory review and verified GitHub build provenance attestations.",
		],
		howTo: [
			"Open Settings → Publish to WordPress, enter your WordPress URL, login username, and Application Password, then click 'Test connection'.",
			"Publish any note in 1 click (whole note is published by default — no marker required), or choose 'Publish with options…' to pick site, status, content type (post/page), or schedule date.",
			"Want to manage several blogs? Click '+ Add site profile' in settings to route notes automatically by folder, tag, or `wp_site` frontmatter.",
			"Want to edit an existing WordPress post in Obsidian? Run 'Import from WordPress…' from the ribbon menu or command palette.",
		],
		summary: [
			"Updated minimum Obsidian version to 1.5.0 for processFrontMatter API compatibility",
			"Moved modal styling to styles.css and switched notice links to Obsidian's createFragment/createEl helpers",
			"Hardened TypeScript typing in WordPress HTML → Markdown importer and removed control-character placeholders",
			"Added automated GitHub Actions release build with cryptographic provenance attestation",
		],
	},
	"1.3.1": {
		benefits: [
			"Draft, publish, update, and schedule WordPress posts directly from Obsidian — with zero WordPress plugin to install.",
			"Your articles now arrive in WordPress as native Gutenberg blocks (headings, lists, images, tables, callouts) ready to edit cleanly — no more cramped Classic HTML block.",
			"Never create duplicate drafts or duplicate images again: updates happen in place via wp_post_id and unchanged images are automatically reused.",
		],
		howTo: [
			"Open Settings → Publish to WordPress, enter your WordPress URL, login username, and Application Password, then click 'Test connection'.",
			"Publish any note in 1 click (whole note is published by default — no marker required), or choose 'Publish with options…' to pick site, status, content type (post/page), or schedule date.",
			"Want to manage several blogs? Click '+ Add site profile' in settings to route notes automatically by folder, tag, or `wp_site` frontmatter.",
			"Want to edit an existing WordPress post in Obsidian? Run 'Import from WordPress…' from the ribbon menu or command palette.",
		],
		summary: [
			"Native Gutenberg blocks (headings, paragraphs, lists, images, quotes, code, separators, tables)",
			"Markdown tables & Obsidian callouts (> [!tip], > [!warning], > [!note]…)",
			"In-place updates via wp_post_id + clickable 'Open in WordPress ↗' link in the notice",
			"Automatic featured & inline image uploads (![[...]]) with local anti-duplicate cache",
			"Multiple WordPress site profiles, optional preview modal, pages/CPTs (wp_type), scheduling (wp_date), taxonomy & Yoast/Rank Math meta",
			"Round-trip WordPress → Obsidian importer",
		],
	},
};

export function getPublishReleaseNote(version: string): PublishReleaseNote | null {
	return PUBLISH_RELEASE_NOTES[version] ?? Object.values(PUBLISH_RELEASE_NOTES)[0] ?? null;
}
