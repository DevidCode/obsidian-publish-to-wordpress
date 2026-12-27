/**
 * Lightweight, zero-dependency Markdown-to-HTML converter tailored for WordPress drafts.
 * Keeps output clean and predictable without obfuscated or unsafe HTML generation.
 */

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

function renderInline(text: string): string {
	// Protect inline code spans first so formatting inside code is untouched.
	const codeSpans: string[] = [];
	let out = text.replace(/`([^`]+)`/g, (_m, code: string) => {
		const idx = codeSpans.length;
		codeSpans.push(`<code>${escapeHtml(code)}</code>`);
		return `\u0000CODE${idx}\u0000`;
	});

	out = escapeHtml(out);

	// Obsidian image embeds ![[file.png]] are handled as featured image or stripped from body text.
	out = out.replace(/!\[\[[^\]]+\]\]/g, "");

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

	// Restore inline code spans.
	out = out.replace(/\u0000CODE(\d+)\u0000/g, (_m, idx: string) => codeSpans[Number(idx)] ?? "");

	return out;
}

export function markdownToHtml(body: string): string {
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

		// Standalone image embed line (avoid empty <p></p>)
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
			blocks.push(`<h${level}>${renderInline(headingMatch[2].trim())}</h${level}>`);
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
			const inner = quoteLines.map((l) => renderInline(l)).join("<br>\n");
			blocks.push(`<blockquote><p>${inner}</p></blockquote>`);
			continue;
		}

		// Unordered list (- or * or +)
		if (/^[-*+]\s+/.test(trimmed)) {
			const items: string[] = [];
			while (i < lines.length && /^[-*+]\s+/.test(lines[i].trim())) {
				const itemText = lines[i].trim().replace(/^[-*+]\s+/, "");
				items.push(`<li>${renderInline(itemText)}</li>`);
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
				items.push(`<li>${renderInline(itemText)}</li>`);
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
			paraLines.push(renderInline(cur));
			i++;
		}
		if (paraLines.length > 0) {
			blocks.push(`<p>${paraLines.join("<br>\n")}</p>`);
		}
	}

	return blocks.join("\n");
}
