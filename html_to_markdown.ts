/**
 * Lightweight, zero-dependency WordPress HTML / Gutenberg -> Markdown converter
 * for importing WordPress posts and pages back into Obsidian.
 */

function decodeEntities(text: string): string {
	return text
		.replace(/&nbsp;/gi, " ")
		.replace(/&amp;/gi, "&")
		.replace(/&lt;/gi, "<")
		.replace(/&gt;/gi, ">")
		.replace(/&quot;/gi, '"')
		.replace(/&#0*39;|&apos;/gi, "'")
		.replace(/&#8217;|&rsquo;/gi, "’")
		.replace(/&#8216;|&lsquo;/gi, "‘")
		.replace(/&#8220;|&ldquo;/gi, "“")
		.replace(/&#8221;|&rdquo;/gi, "”")
		.replace(/&#8211;|&ndash;/gi, "–")
		.replace(/&#8212;|&mdash;/gi, "—")
		.replace(/&#8230;|&hellip;/gi, "…")
		.replace(/&#(\d+);/g, (_m, code: string) => String.fromCharCode(Number(code)));
}

function stripTags(html: string): string {
	return decodeEntities(html.replace(/<[^>]+>/g, ""));
}

function convertInlineHtml(html: string): string {
	let out = html;
	out = out.replace(/<br\s*\/?>/gi, "\n");
	out = out.replace(/<code[^>]*>([\s\S]*?)<\/code>/gi, (_m, c: string) => `\`${decodeEntities(c)}\``);
	out = out.replace(/<(strong|b)[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, c: string) => `**${convertInlineHtml(c).trim()}**`);
	out = out.replace(/<(em|i)[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, c: string) => `*${convertInlineHtml(c).trim()}*`);
	out = out.replace(/<(del|s)[^>]*>([\s\S]*?)<\/\1>/gi, (_m, _t: string, c: string) => `~~${convertInlineHtml(c).trim()}~~`);
	out = out.replace(/<img[^>]*>/gi, (tag: string) => {
		const srcMatch = tag.match(/src=["']([^"']+)["']/i);
		const altMatch = tag.match(/alt=["']([^"']*)["']/i);
		if (!srcMatch) return "";
		return `![${decodeEntities(altMatch?.[1] ?? "")}](${srcMatch[1]})`;
	});
	out = out.replace(/<a[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href: string, label: string) => {
		const cleanLabel = convertInlineHtml(label).trim() || href;
		return `[${cleanLabel}](${href})`;
	});
	return decodeEntities(out.replace(/<[^>]+>/g, ""));
}

function collectMatches(input: string, regex: RegExp): string[] {
	const results: string[] = [];
	const re = new RegExp(regex.source, regex.flags);
	let match: RegExpExecArray | null;
	while ((match = re.exec(input)) !== null) {
		results.push(match[1] ?? "");
	}
	return results;
}

export function htmlToMarkdown(rawHtml: string): string {
	let html = rawHtml.replace(/\r\n/g, "\n");

	// Strip WordPress Gutenberg block comments
	html = html.replace(/<!--\s*\/?wp:[\s\S]*?-->/g, "");

	// Protect fenced code blocks first
	const codeBlocks: string[] = [];
	html = html.replace(/<pre[^>]*>\s*<code[^>]*>([\s\S]*?)<\/code>\s*<\/pre>/gi, (_m, code: string) => {
		const idx = codeBlocks.length;
		codeBlocks.push(`\n\n\`\`\`\n${decodeEntities(code).trimEnd()}\n\`\`\`\n\n`);
		return `%%PTW_CODEBLK_${idx}%%`;
	});

	// Tables
	html = html.replace(/<table[^>]*>([\s\S]*?)<\/table>/gi, (_m, inner: string) => {
		const rowInnerList = collectMatches(inner, /<tr[^>]*>([\s\S]*?)<\/tr>/gi);
		if (rowInnerList.length === 0) return "";
		const parsedRows = rowInnerList.map((rowInner) =>
			collectMatches(rowInner, /<t[hd][^>]*>([\s\S]*?)<\/t[hd]>/gi).map((cell) =>
				convertInlineHtml(cell).replace(/\n+/g, " ").trim()
			)
		);
		const header = parsedRows[0];
		if (!header || header.length === 0) return "";
		const sep = header.map(() => "---");
		const lines = [
			`| ${header.join(" | ")} |`,
			`| ${sep.join(" | ")} |`,
			...parsedRows.slice(1).map((r) => `| ${header.map((_h, idx) => r[idx] ?? "").join(" | ")} |`),
		];
		return `\n\n${lines.join("\n")}\n\n`;
	});

	// Figures / Images
	html = html.replace(/<figure[^>]*>([\s\S]*?)<\/figure>/gi, (_m, inner: string) => {
		const img = inner.match(/<img[^>]*>/i);
		if (!img) return `\n\n${convertInlineHtml(inner).trim()}\n\n`;
		return `\n\n${convertInlineHtml(img[0]).trim()}\n\n`;
	});

	// Headings
	html = html.replace(/<h([1-6])[^>]*>([\s\S]*?)<\/h\1>/gi, (_m, lvl: string, inner: string) => {
		const hashes = "#".repeat(Number(lvl));
		return `\n\n${hashes} ${convertInlineHtml(inner).trim()}\n\n`;
	});

	// Horizontal rules
	html = html.replace(/<hr[^>]*\/?>/gi, "\n\n---\n\n");

	// Blockquotes
	html = html.replace(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi, (_m, inner: string) => {
		const text = convertInlineHtml(inner).trim();
		const quoted = text
			.split("\n")
			.map((l) => `> ${l.trim()}`)
			.join("\n");
		return `\n\n${quoted}\n\n`;
	});

	// Ordered lists
	html = html.replace(/<ol[^>]*>([\s\S]*?)<\/ol>/gi, (_m, inner: string) => {
		const items = collectMatches(inner, /<li[^>]*>([\s\S]*?)<\/li>/gi);
		const md = items.map((it, idx) => `${idx + 1}. ${convertInlineHtml(it).trim()}`).join("\n");
		return `\n\n${md}\n\n`;
	});

	// Unordered lists
	html = html.replace(/<ul[^>]*>([\s\S]*?)<\/ul>/gi, (_m, inner: string) => {
		const items = collectMatches(inner, /<li[^>]*>([\s\S]*?)<\/li>/gi);
		const md = items.map((it) => `- ${convertInlineHtml(it).trim()}`).join("\n");
		return `\n\n${md}\n\n`;
	});

	// Paragraphs
	html = html.replace(/<p[^>]*>([\s\S]*?)<\/p>/gi, (_m, inner: string) => {
		const text = convertInlineHtml(inner).trim();
		return text ? `\n\n${text}\n\n` : "";
	});

	// Remaining inline tags
	html = convertInlineHtml(html);

	// Restore code blocks
	html = html.replace(/%%PTW_CODEBLK_(\d+)%%/g, (_m, idx: string) => codeBlocks[Number(idx)] ?? "");

	// Clean excess whitespace
	return html
		.split("\n")
		.map((l) => l.replace(/[ \t]+$/g, ""))
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
}

export function sanitizeFilename(title: string): string {
	const cleaned = stripTags(title)
		.replace(/[\\/:*?"<>|]/g, "-")
		.replace(/\s+/g, " ")
		.trim();
	return cleaned || "Imported WordPress Post";
}
