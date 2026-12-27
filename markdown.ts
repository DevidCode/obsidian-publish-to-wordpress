/**
 * Lightweight, zero-dependency Markdown-to-HTML converter tailored for WordPress drafts.
 * Keeps output clean and predictable without obfuscated or unsafe HTML generation.
 */

export interface MarkdownRenderOptions {
	/** Map from raw embed target (as written in ![[target]]) to uploaded WordPress media URL. */
	imageUrls?: Record<string, string>;
}

const IMAGE_EMBED_RE = /!\[\[([^\]|]+?\.(?:png|jpe?g|webp|gif))(?:\|([^\]]*))?\]\]/gi;
const STANDALONE_IMAGE_RE = /^!\[\[([^\]|]+?\.(?:png|jpe?g|webp|gif))(?:\|([^\]]*))?\]\]$/i;

export function stripFrontmatter(raw: string): string {
	return raw.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, "");
}

export function extractBody(raw: string, marker: string): string | null {
	const trimmedMarker = marker.trim();
	if (trimmedMarker) {
		const idx = raw.indexOf(trimmedMarker);
		if (idx === -1) return null;
		return raw.slice(idx + trimmedMarker.length);
	}
	return stripFrontmatter(raw);
}

/**
 * Extracts unique embedded image targets (![[file.png]] or ![[dir/file.jpg|alt]]) from Markdown body.
 */
export function extractInlineImageNames(body: string): string[] {
	const seen = new Set<string>();
	const result: string[] = [];
	const re = new RegExp(IMAGE_EMBED_RE.source, "gi");
	let match: RegExpExecArray | null;
	while ((match = re.exec(body)) !== null) {
		const target = match[1].trim();
		if (target && !seen.has(target)) {
			seen.add(target);
			result.push(target);
		}
	}
	return result;
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;");
}

function isSafeUrl(url: string): boolean {
	return /^(https?:\/\/|mailto:)/i.test(url.trim());
}

function buildImgTag(target: string, rawAlt: string | undefined, imageUrls?: Record<string, string>): string {
	const url = imageUrls?.[target.trim()];
	if (!url || !isSafeUrl(url)) return "";
	// Obsidian uses |600 or |600x400 for width hints; ignore numeric-only alt text.
	const trimmedAlt = (rawAlt ?? "").trim();
	const alt = trimmedAlt && !/^\d+(x\d+)?$/i.test(trimmedAlt) ? trimmedAlt : "";
	return `<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}" />`;
}

function renderInline(text: string, options?: MarkdownRenderOptions): string {
	const tokens: string[] = [];
	const pushToken = (html: string): string => {
		const idx = tokens.length;
		tokens.push(html);
		return `\u0000TOK${idx}\u0000`;
	};

	// 1. Protect inline code spans first so formatting inside code is untouched.
	let out = text.replace(/`([^`]+)`/g, (_m, code: string) =>
		pushToken(`<code>${escapeHtml(code)}</code>`)
	);

	// 2. Replace Obsidian image embeds ![[file.png|alt]] before escaping HTML.
	out = out.replace(
		new RegExp(IMAGE_EMBED_RE.source, "gi"),
		(_m, target: string, rawAlt?: string) => {
			const img = buildImgTag(target, rawAlt, options?.imageUrls);
			return img ? pushToken(img) : "";
		}
	);

	// Strip non-image embeds (![[Some Note]])
	out = out.replace(/!\[\[[^\]]+\]\]/g, "");

	out = escapeHtml(out);

	// Obsidian wikilinks: [[Target|Alias]] -> Alias, [[Target]] -> Target.
	out = out.replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2");
	out = out.replace(/\[\[([^\]]+)\]\]/g, "$1");

	// Markdown links: [label](url) — supports balanced parentheses in URLs (e.g. Wikipedia links)
	out = out.replace(
		/\[([^\]]+)\]\(((?:[^()\s]+|\([^()\s]*\))+)\)/g,
		(_m, label: string, url: string) => {
			if (!isSafeUrl(url)) return label;
			return `<a href="${url}">${label}</a>`;
		}
	);

	// Bold + italic, bold, italic, strikethrough.
	out = out.replace(/\*\*\*([^*]+)\*\*\*/g, "<strong><em>$1</em></strong>");
	out = out.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
	out = out.replace(/__([^_]+)__/g, "<strong>$1</strong>");
	out = out.replace(/\*\(([^*]*)\)\*/g, "<em>($1)</em>");
	out = out.replace(/(?<!\*)\*([^*\n]+)\*(?!\*)/g, "<em>$1</em>");
	out = out.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?:;]|$)/g, "$1<em>$2</em>");
	out = out.replace(/~~([^~]+)~~/g, "<del>$1</del>");

	// Restore protected HTML tokens (inline code and resolved images).
	out = out.replace(/\u0000TOK(\d+)\u0000/g, (_m, idx: string) => tokens[Number(idx)] ?? "");

	return out;
}

export function markdownToHtml(body: string, options?: MarkdownRenderOptions): string {
	const rawLines = body.replace(/\r\n/g, "\n").split("\n");
	const lines = rawLines.filter((l) => !l.trim().startsWith("### Bloc"));

	const blocks: string[] = [];
	let i = 0;

	while (i < lines.length) {
		const line = lines[i];
		const trimmed = line.trim();

		// Blank line
		if (!trimmed) {
			i++;
			continue;
		}

		// Standalone Obsidian image embed line
		const standaloneImg = trimmed.match(STANDALONE_IMAGE_RE);
		if (standaloneImg) {
			const img = buildImgTag(standaloneImg[1], standaloneImg[2], options?.imageUrls);
			if (img) {
				blocks.push(`<figure class="wp-block-image">${img}</figure>`);
			}
			i++;
			continue;
		}

		// Standalone non-image embed line
		if (/^!\[\[[^\]]+\]\]$/.test(trimmed)) {
			i++;
			continue;
		}

		// Fenced code block ```
		if (trimmed.startsWith("```")) {
			const codeLines: string[] = [];
			i++;
			while (i < lines.length && !lines[i].trim().startsWith("```")) {
				codeLines.push(lines[i]);
				i++;
			}
			if (i < lines.length) i++; // consume closing ```
			blocks.push(`<pre><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
			continue;
		}

		// Horizontal rule
		if (/^(\*{3,}|-{3,}|_{3,})$/.test(trimmed)) {
			blocks.push("<hr>");
			i++;
			continue;
		}

		// Heading (# .. ######)
		const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
		if (headingMatch) {
			const level = headingMatch[1].length;
			blocks.push(`<h${level}>${renderInline(headingMatch[2].trim(), options)}</h${level}>`);
			i++;
			continue;
		}

		// Blockquote (> ...)
		if (trimmed.startsWith(">")) {
			const quoteLines: string[] = [];
			while (i < lines.length && lines[i].trim().startsWith(">")) {
				quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
				i++;
			}
			const inner = quoteLines.map((l) => renderInline(l, options)).join("<br>\n");
			blocks.push(`<blockquote><p>${inner}</p></blockquote>`);
			continue;
		}

		// Unordered list (- or * or +)
		if (/^[-*+]\s+/.test(trimmed)) {
			const items: string[] = [];
			while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
				const itemText = lines[i].trim().replace(/^[-*+]\s+/, "");
				items.push(`<li>${renderInline(itemText, options)}</li>`);
				i++;
			}
			blocks.push(`<ul>\n${items.join("\n")}\n</ul>`);
			continue;
		}

		// Ordered list (1. ...)
		if (/^\d+\.\s+/.test(trimmed)) {
			const items: string[] = [];
			while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
				const itemText = lines[i].trim().replace(/^\d+\.\s+/, "");
				items.push(`<li>${renderInline(itemText, options)}</li>`);
				i++;
			}
			blocks.push(`<ol>\n${items.join("\n")}\n</ol>`);
			continue;
		}

		// Standard paragraph (collect consecutive normal lines)
		const paraLines: string[] = [];
		while (i < lines.length) {
			const cur = lines[i].trim();
			if (
				!cur ||
				cur.startsWith("```") ||
				/^#{1,6}\s+/.test(cur) ||
				cur.startsWith(">") ||
				/^[-*+]\s+/.test(cur) ||
				/^\d+\.\s+/.test(cur) ||
				/^(\*{3,}|-{3,}|_{3,})$/.test(cur) ||
				/^!\[\[[^\]]+\]\]$/.test(cur)
			) {
				break;
			}
			const rendered = renderInline(cur, options);
			if (rendered.trim()) {
				paraLines.push(rendered);
			}
			i++;
		}
		if (paraLines.length > 0) {
			blocks.push(`<p>${paraLines.join("<br>\n")}</p>`);
		}
	}

	return blocks.join("\n");
}
