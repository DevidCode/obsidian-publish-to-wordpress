/**
 * Pure helpers for multi-site profile resolution, WordPress endpoints, dates,
 * and frontmatter metadata parsing.
 */

export interface WordPressSiteProfile {
	id: string;
	name: string;
	url: string;
	username: string;
	appPassword: string;
	folderPrefix: string;
	tagMatch: string;
}

export interface ResolvedSite {
	name: string;
	url: string;
	username: string;
	appPassword: string;
}

export type WordPressPostStatus = "draft" | "publish" | "future" | "pending" | "private";

export interface WordPressFrontmatterMeta {
	postId?: number;
	siteName?: string;
	postType: string; // "post" | "page" | custom REST base
	status?: WordPressPostStatus;
	date?: string; // ISO-8601 local/UTC date string for WordPress scheduling
	slug?: string;
	excerpt?: string;
	categories: string[];
	tags: string[];
	seoTitle?: string;
	seoDescription?: string;
	seoKeyword?: string;
}

export interface CachedMediaEntry {
	id: number;
	url: string;
	mtime: number;
	size: number;
}

const VALID_STATUSES = new Set<WordPressPostStatus>([
	"draft",
	"publish",
	"future",
	"pending",
	"private",
]);

function normalizeTag(tag: string): string {
	return tag.trim().replace(/^#/, "").toLowerCase();
}

function normalizeFolder(folder: string): string {
	return folder.trim().replace(/^\/+|\/+$/g, "");
}

function parseStringList(value: unknown): string[] {
	if (Array.isArray(value)) {
		return value.map((v) => String(v).trim()).filter(Boolean);
	}
	if (typeof value === "string") {
		return value
			.split(",")
			.map((v) => v.trim())
			.filter(Boolean);
	}
	if (typeof value === "number") {
		return [String(value)];
	}
	return [];
}

/**
 * Normalizes frontmatter date input to WordPress ISO-8601 format (YYYY-MM-DDTHH:mm:ss).
 * Accepts "YYYY-MM-DD", "YYYY-MM-DD HH:mm", "YYYY-MM-DDTHH:mm:ss", or Date objects.
 */
export function normalizeWpDate(value: unknown): string | undefined {
	if (!value) return undefined;
	if (value instanceof Date && !Number.isNaN(value.getTime())) {
		return value.toISOString().slice(0, 19);
	}
	if (typeof value !== "string" && typeof value !== "number") return undefined;
	const s = String(value).trim();
	if (!s) return undefined;
	if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
		return `${s}T09:00:00`;
	}
	const hmMatch = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})$/);
	if (hmMatch) {
		return `${hmMatch[1]}T${hmMatch[2]}:00`;
	}
	const hmsMatch = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})/);
	if (hmsMatch) {
		return `${hmsMatch[1]}T${hmsMatch[2]}`;
	}
	return undefined;
}

/**
 * Maps wp_type ("post", "page", or custom REST base) to the WordPress REST collection slug.
 */
export function restEndpointForType(postType: string): string {
	const cleaned = postType.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
	if (!cleaned || cleaned === "post" || cleaned === "posts") return "posts";
	if (cleaned === "page" || cleaned === "pages") return "pages";
	return cleaned;
}

export function mediaCacheKey(baseUrl: string, filePath: string): string {
	return `${baseUrl.replace(/\/+$/, "").toLowerCase()}::${filePath}`;
}

export function parseWordPressFrontmatter(
	fm: Record<string, unknown>
): WordPressFrontmatterMeta {
	let postId: number | undefined;
	const rawPostId = fm.wp_post_id;
	if (
		(typeof rawPostId === "number" ||
			(typeof rawPostId === "string" && rawPostId.trim() !== ""))
	) {
		const parsed = Number(rawPostId);
		if (Number.isInteger(parsed) && parsed > 0) {
			postId = parsed;
		}
	}

	const rawStatus =
		typeof fm.wp_status === "string" ? fm.wp_status.trim().toLowerCase() : "";
	const status = VALID_STATUSES.has(rawStatus as WordPressPostStatus)
		? (rawStatus as WordPressPostStatus)
		: undefined;

	const rawType = typeof fm.wp_type === "string" ? fm.wp_type.trim().toLowerCase() : "";
	const postType = rawType ? rawType.replace(/[^a-z0-9_-]/g, "") || "post" : "post";

	const date = normalizeWpDate(fm.wp_date);

	const siteName =
		typeof fm.wp_site === "string" && fm.wp_site.trim() ? fm.wp_site.trim() : undefined;
	const slug =
		typeof fm.wp_slug === "string" && fm.wp_slug.trim() ? fm.wp_slug.trim() : undefined;
	const excerpt =
		typeof fm.wp_excerpt === "string" && fm.wp_excerpt.trim()
			? fm.wp_excerpt.trim()
			: undefined;

	const seoTitle =
		typeof fm.wp_seo_title === "string" && fm.wp_seo_title.trim()
			? fm.wp_seo_title.trim()
			: undefined;
	const seoDescription =
		typeof fm.wp_seo_description === "string" && fm.wp_seo_description.trim()
			? fm.wp_seo_description.trim()
			: undefined;
	const seoKeyword =
		typeof fm.wp_seo_keyword === "string" && fm.wp_seo_keyword.trim()
			? fm.wp_seo_keyword.trim()
			: undefined;

	return {
		postId,
		siteName,
		postType,
		status,
		date,
		slug,
		excerpt,
		categories: parseStringList(fm.wp_categories),
		tags: parseStringList(fm.wp_tags),
		seoTitle,
		seoDescription,
		seoKeyword,
	};
}

export function buildSeoMetaObject(
	meta: WordPressFrontmatterMeta
): Record<string, string> | undefined {
	const out: Record<string, string> = {};
	if (meta.seoTitle) {
		out._yoast_wpseo_title = meta.seoTitle;
		out.rank_math_title = meta.seoTitle;
	}
	if (meta.seoDescription) {
		out._yoast_wpseo_metadesc = meta.seoDescription;
		out.rank_math_description = meta.seoDescription;
	}
	if (meta.seoKeyword) {
		out._yoast_wpseo_focuskw = meta.seoKeyword;
		out.rank_math_focus_keyword = meta.seoKeyword;
	}
	return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Resolves which WordPress site profile to target for a given note.
 * Priority:
 *   1. Explicit frontmatter `wp_site` matching a profile name (case-insensitive)
 *   2. Longest matching `folderPrefix` against `filePath`
 *   3. Matching `tagMatch` against note tags
 *   4. Default WordPress site
 */
export function resolveWordPressSite(
	filePath: string,
	noteTags: string[],
	explicitSiteName: string | undefined,
	defaultSite: ResolvedSite,
	profiles: WordPressSiteProfile[]
): { site: ResolvedSite | null; error?: string } {
	if (explicitSiteName) {
		const target = explicitSiteName.trim().toLowerCase();
		if (target === "default" || target === "default site") {
			return { site: defaultSite };
		}
		const found = profiles.find((p) => p.name.trim().toLowerCase() === target);
		if (!found) {
			const available = profiles.map((p) => p.name.trim()).filter(Boolean);
			const hint = available.length
				? ` Available profiles: ${available.join(", ")}.`
				: " No additional site profiles configured in settings.";
			return {
				site: null,
				error: `WordPress site profile not found: "${explicitSiteName}".${hint}`,
			};
		}
		return {
			site: {
				name: found.name || found.url,
				url: found.url,
				username: found.username,
				appPassword: found.appPassword,
			},
		};
	}

	const normPath = normalizeFolder(filePath);

	// 2. Folder prefix match (longest prefix wins)
	let bestFolderProfile: WordPressSiteProfile | null = null;
	let bestFolderLen = -1;
	for (const p of profiles) {
		const prefix = normalizeFolder(p.folderPrefix);
		if (!prefix) continue;
		if (
			(normPath === prefix || normPath.startsWith(prefix + "/")) &&
			prefix.length > bestFolderLen
		) {
			bestFolderProfile = p;
			bestFolderLen = prefix.length;
		}
	}
	if (bestFolderProfile) {
		return {
			site: {
				name: bestFolderProfile.name || bestFolderProfile.url,
				url: bestFolderProfile.url,
				username: bestFolderProfile.username,
				appPassword: bestFolderProfile.appPassword,
			},
		};
	}

	// 3. Tag match
	const normalizedNoteTags = new Set(noteTags.map(normalizeTag).filter(Boolean));
	for (const p of profiles) {
		const wanted = normalizeTag(p.tagMatch);
		if (wanted && normalizedNoteTags.has(wanted)) {
			return {
				site: {
					name: p.name || p.url,
					url: p.url,
					username: p.username,
					appPassword: p.appPassword,
				},
			};
		}
	}

	// 4. Default site
	return { site: defaultSite };
}
