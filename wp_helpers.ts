/**
 * Pure helpers for multi-site profile resolution and frontmatter WordPress metadata parsing.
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

export interface WordPressFrontmatterMeta {
	postId?: number;
	siteName?: string;
	status?: "draft" | "publish" | "pending" | "private";
	slug?: string;
	excerpt?: string;
	categories: string[];
	tags: string[];
	seoTitle?: string;
	seoDescription?: string;
	seoKeyword?: string;
}

const VALID_STATUSES = new Set(["draft", "publish", "pending", "private"]);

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

export function parseWordPressFrontmatter(
	fm: Record<string, unknown>
): WordPressFrontmatterMeta {
	let postId: number | undefined;
	if (fm.wp_post_id !== undefined && fm.wp_post_id !== null && String(fm.wp_post_id).trim() !== "") {
		const parsed = Number(fm.wp_post_id);
		if (Number.isInteger(parsed) && parsed > 0) {
			postId = parsed;
		}
	}

	const rawStatus = typeof fm.wp_status === "string" ? fm.wp_status.trim().toLowerCase() : "";
	const status = VALID_STATUSES.has(rawStatus)
		? (rawStatus as "draft" | "publish" | "pending" | "private")
		: undefined;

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
		status,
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
		if (target === "default") {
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
