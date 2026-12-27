/**
 * Lightweight, zero-dependency Markdown-to-HTML / Gutenberg converter tailored for WordPress.
 * Supports headings, inline formatting, lists, quotes, code blocks, tables, Obsidian callouts,
 * inline image embeds (![[...]]), and native Gutenberg block comments.
 */

export interface ResolvedMediaInfo {
	url: string;
	id?: number;
}

export interface MarkdownRenderOptions {
	/** Map from raw embed target (as written in ![[target]]) to uploaded WordPress media URL (or {url, id}). */
	imageUrls?: Record<string, string | ResolvedMediaInfo>;
	/** Wrap output elements in native WordPress Gutenberg block comments (default: false). */
	gutenberg?: boolean;
}

const IMAGE_EMBED_RE = /!\[\[([^\]|]+?\.(?:png|jpe?g|webp|gif))(?:\|([^\]]*))?\]\]/gi;
const STANDALONE_IMAGE_RE = /^!\[\[([^\]|]+?\.(?:png|jpe?g|webp|gif))(?:\|([^\]]*))?\]\]$/i;
const CALLOUT_START_RE = /^>\s*\[!([a-zA-Z0-9_-]+)\]([+-])?(?:\s+(.*))?$/;

interface CalloutStyle {
	label: string;
	border: string;
	bg: string;
}

const CALLOUT_STYLES: Record<string, CalloutStyle> = {
	note: { label: "Note", border: "#3b82f6", bg: "#eff6ff" },
	info: { label: "Info", border: "#0ea5e9", bg: "#f0f9ff" },
	tip: { label: "Tip", border: "#10b981", bg: "#ecfdf5" },
	hint: { label: "Hint", border: "#10b981", bg: "#ecfdf5" },
	success: { label: "Success", border: "#22c55e", bg: "#f0fdf4" },
	important: { label: "Important", border: "#8b5cf6", bg: "#f5f3ff" },
	warning: { label: "Warning", border: "#f59e0b", bg: "#fffbeb" },
	caution: { label: "Caution", border: "#f59e0b", bg: "#fffbeb" },
	danger: { label: "Danger", border: "#ef4444", bg: "#fef2f2" },
	error: { label: "Error", border: "#ef4444", bg: "#fef2f2" },
	example: { label: "Example", border: "#6366f1", bg: "#eef2ff" },
	quote: { label: "Quote", border: "#64748b", bg: "#f8fafc" },
};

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

function lookupMedia(
	target: string,
	imageUrls?: Record<string, string | ResolvedMediaInfo>
): ResolvedMediaInfo | null {
	const entry = imageUrls?.[target.trim()];
	if (!entry) return null;
	if (typeof entry === "string") {
		return isSafeUrl(entry) ? { url: entry } : null;
	}
	return isSafeUrl(entry.url) ? entry : null;
}

function cleanAlt(rawAlt: string | undefined): string {
	const trimmedAlt = (rawAlt ?? "").trim();
	return trimmedAlt && !/^\d+(x\d+)?$/i.test(trimmedAlt) ? trimmedAlt : "";
}

function buildImgTag(
	target: string,
	rawAlt: string | undefined,
	imageUrls?: Record<string, string | ResolvedMediaInfo>
): { html: string; id?: number } | null {
	const media = lookupMedia(target, imageUrls);
	if (!media) return null;
	const alt = cleanAlt(rawAlt);
	const cls = media.id ? ` class="wp-image-${media.id}"` : "";
	return {
		html: `<img src="${escapeHtml(media.url)}" alt="${escapeHtml(alt)}"${cls} />`,
		id: media.id,
	};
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
			const built = buildImgTag(target, rawAlt, options?.imageUrls);
			return built ? pushToken(built.html) : "";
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

function splitTableRow(line: string): string[] {
	let s = line.trim();
	if (s.startsWith("|")) s = s.slice(1);
	if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
	const cells: string[] = [];
	let cur = "";
	for (let i = 0; i < s.length; i++) {
		if (s[i] === "\\" && s[i + 1] === "|") {
			cur += "|";
			i++;
		} else if (s[i] === "|") {
			cells.push(cur.trim());
			cur = "";
		} else {
			cur += s[i];
		}
	}
	cells.push(cur.trim());
	return cells;
}

function isTableSeparator(line: string): boolean {
	if (!line.includes("|") || !line.includes("-")) return false;
	const cells = splitTableRow(line);
	return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function parseTableAlignments(line: string): Array<"left" | "center" | "right" | ""> {
	return splitTableRow(line).map((c) => {
		const left = c.startsWith(":");
		const right = c.endsWith(":");
		if (left && right) return "center";
		if (right) return "right";
		if (left) return "left";
		return "";
	});
}

function isBlockStart(lines: string[], idx: number): boolean {
	const cur = lines[idx].trim();
	if (!cur) return true;
	if (
		cur.startsWith("```") ||
		/^#{1,6}\s+/.test(cur) ||
		cur.startsWith(">") ||
		/^[-*+]\s+/.test(cur) ||
		/^\d+\.\s+/.test(cur) ||
		/^(\*{3,}|-{3,}|_{3,})$/.test(cur) ||
		/^!\[\[[^\]]+\]\]$/.test(cur)
	) {
		return true;
	}
	if (cur.includes("|") && idx + 1 < lines.length && isTableSeparator(lines[idx + 1])) {
		return true;
	}
	return false;
}

export function markdownToHtml(body: string, options?: MarkdownRenderOptions): string {
	const rawLines = body.replace(/\r\n/g, "\n").split("\n");
	const lines = rawLines.filter((l) => !l.trim().startsWith("### Bloc"));
	const gb = Boolean(options?.gutenberg);

	const blocks: string[] = [];
	let i = 0;

	while (i < lines.length) {
		const trimmed = lines[i].trim();

		// Blank line
		if (!trimmed) {
			i++;
			continue;
		}

		// Standalone Obsidian image embed line
		const standaloneImg = trimmed.match(STANDALONE_IMAGE_RE);
		if (standaloneImg) {
			const built = buildImgTag(standaloneImg[1], standaloneImg[2], options?.imageUrls);
			if (built) {
				if (gb) {
					const attrs = built.id ? ` {"id":${built.id}}` : "";
					blocks.push(
						`<!-- wp:image${attrs} -->\n<figure class="wp-block-image">${built.html}</figure>\n<!-- /wp:image -->`
					);
				} else {
					blocks.push(`<figure class="wp-block-image">${built.html}</figure>`);
				}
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
			if (i < lines.length) i++;
			const codeHtml = escapeHtml(codeLines.join("\n"));
			if (gb) {
				blocks.push(
					`<!-- wp:code -->\n<pre class="wp-block-code"><code>${codeHtml}</code></pre>\n<!-- /wp:code -->`
				);
			} else {
				blocks.push(`<pre><code>${codeHtml}</code></pre>`);
			}
			continue;
		}

		// Horizontal rule
		if (/^(\*{3,}|-{3,}|_{3,})$/.test(trimmed)) {
			if (gb) {
				blocks.push(
					`<!-- wp:separator -->\n<hr class="wp-block-separator has-alpha-channel-opacity"/>\n<!-- /wp:separator -->`
				);
			} else {
				blocks.push("<hr>");
			}
			continue;
		}

		// Heading (# .. ######)
		const headingMatch = trimmed.match(/^(#{1,6})\s+(.+)$/);
		if (headingMatch) {
			const level = headingMatch[1].length;
			const content = renderInline(headingMatch[2].trim(), options);
			if (gb) {
				const attrs = level === 2 ? "" : ` {"level":${level}}`;
				blocks.push(
					`<!-- wp:heading${attrs} -->\n<h${level} class="wp-block-heading">${content}</h${level}>\n<!-- /wp:heading -->`
				);
			} else {
				blocks.push(`<h${level}>${content}</h${level}>`);
			}
			i++;
			continue;
		}

		// Markdown table (header row + separator row + body rows)
		if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
			const headers = splitTableRow(trimmed);
			const aligns = parseTableAlignments(lines[i + 1]);
			i += 2;
			const rows: string[][] = [];
			while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
				rows.push(splitTableRow(lines[i]));
				i++;
			}
			const alignAttr = (idx: number): string => {
				const a = aligns[idx];
				return a ? ` style="text-align:${a}"` : "";
			};
			const ths = headers
				.map((h, idx) => `<th${alignAttr(idx)}>${renderInline(h, options)}</th>`)
				.join("");
			const trs = rows
				.map((r) => {
					const tds = headers
						.map((_h, idx) => `<td${alignAttr(idx)}>${renderInline(r[idx] ?? "", options)}</td>`)
						.join("");
					return `<tr>${tds}</tr>`;
				})
				.join("\n");
			const tableHtml = `<table>\n<thead><tr>${ths}</tr></thead>\n<tbody>\n${trs}\n</tbody>\n</table>`;
			if (gb) {
				blocks.push(
					`<!-- wp:table -->\n<figure class="wp-block-table">${tableHtml}</figure>\n<!-- /wp:table -->`
				);
			} else {
				blocks.push(tableHtml);
			}
			continue;
		}

		// Obsidian Callout (> [!type] Optional title)
		const calloutMatch = trimmed.match(CALLOUT_START_RE);
		if (calloutMatch) {
			const rawType = calloutMatch[1].toLowerCase();
			const style = CALLOUT_STYLES[rawType] ?? {
				label: rawType.charAt(0).toUpperCase() + rawType.slice(1),
				border: "#6366f1",
				bg: "#f8fafc",
			};
			const titleText = calloutMatch[3]?.trim()
				? renderInline(calloutMatch[3].trim(), options)
				: escapeHtml(style.label);
			i++;
			const bodyLines: string[] = [];
			while (i < lines.length && lines[i].trim().startsWith(">")) {
				bodyLines.push(lines[i].trim().replace(/^>\s?/, ""));
				i++;
			}
			const bodyHtml = bodyLines
				.map((l) => l.trim())
				.filter(Boolean)
				.map((l) => renderInline(l, options))
				.join("<br>\n");
			const inner = bodyHtml
				? `<p><strong>${titleText}</strong></p>\n<p>${bodyHtml}</p>`
				: `<p><strong>${titleText}</strong></p>`;
			const divStyle = `border-left:4px solid ${style.border};background:${style.bg};padding:12px 16px;margin:16px 0;border-radius:4px;`;
			if (gb) {
				blocks.push(
					`<!-- wp:html -->\n<div class="obsidian-callout obsidian-callout-${escapeHtml(rawType)}" style="${divStyle}">\n${inner}\n</div>\n<!-- /wp:html -->`
				);
			} else {
				blocks.push(
					`<div class="obsidian-callout obsidian-callout-${escapeHtml(rawType)}" style="${divStyle}">\n${inner}\n</div>`
				);
			}
			continue;
		}

		// Standard Blockquote (> ...)
		if (trimmed.startsWith(">")) {
			const quoteLines: string[] = [];
			while (i < lines.length && lines[i].trim().startsWith(">")) {
				quoteLines.push(lines[i].trim().replace(/^>\s?/, ""));
				i++;
			}
			const inner = quoteLines.map((l) => renderInline(l, options)).join("<br>\n");
			if (gb) {
				blocks.push(
					`<!-- wp:quote -->\n<blockquote class="wp-block-quote"><!-- wp:paragraph -->\n<p>${inner}</p>\n<!-- /wp:paragraph --></blockquote>\n<!-- /wp:quote -->`
				);
			} else {
				blocks.push(`<blockquote><p>${inner}</p></blockquote>`);
			}
			continue;
		}

		// Unordered list (- or * or +)
		if (/^[-*+]\s+/.test(trimmed)) {
			const items: string[] = [];
			while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
				const itemText = lines[i].trim().replace(/^[-*+]\s+/, "");
				const rendered = renderInline(itemText, options);
				items.push(
					gb
						? `<!-- wp:list-item -->\n<li>${rendered}</li>\n<!-- /wp:list-item -->`
						: `<li>${rendered}</li>`
				);
				i++;
			}
			if (gb) {
				blocks.push(
					`<!-- wp:list -->\n<ul class="wp-block-list">\n${items.join("\n")}\n</ul>\n<!-- /wp:list -->`
				);
			} else {
				blocks.push(`<ul>\n${items.join("\n")}\n</ul>`);
			}
			continue;
		}

		// Ordered list (1. ...)
		if (/^\d+\.\s+/.test(trimmed)) {
			const items: string[] = [];
			while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
				const itemText = lines[i].trim().replace(/^\d+\.\s+/, "");
				const rendered = renderInline(itemText, options);
				items.push(
					gb
						? `<!-- wp:list-item -->\n<li>${rendered}</li>\n<!-- /wp:list-item -->`
						: `<li>${rendered}</li>`
				);
				i++;
			}
			if (gb) {
				blocks.push(
					`<!-- wp:list {"ordered":true} -->\n<ol class="wp-block-list">\n${items.join("\n")}\n</ol>\n<!-- /wp:list -->`
				);
			} else {
				blocks.push(`<ol>\n${items.join("\n")}\n</ol>`);
			}
			continue;
		}

		// Standard paragraph (collect consecutive normal lines)
		const paraLines: string[] = [];
		while (i < lines.length && !isBlockStart(lines, i)) {
			const rendered = renderInline(lines[i].trim(), options);
			if (rendered.trim()) {
				paraLines.push(rendered);
			}
			i++;
		}
		if (paraLines.length > 0) {
			const pHtml = `<p>${paraLines.join("<br>\n")}</p>`;
			if (gb) {
				blocks.push(`<!-- wp:paragraph -->\n${pHtml}\n<!-- /wp:paragraph -->`);
			} else {
				blocks.push(pHtml);
			}
		}
	}

	return blocks.join("\n\n");
}
