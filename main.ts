import {
	App,
	Modal,
	Plugin,
	PluginSettingTab,
	Setting,
	SettingDefinitionItem,
	Notice,
	TFile,
	Menu,
	requestUrl,
	arrayBufferToBase64,
	getAllTags,
	normalizePath,
	requireApiVersion,
} from "obsidian";
import {
	extractBody,
	extractInlineImageNames,
	markdownToHtml,
	ResolvedMediaInfo,
} from "./markdown";
import { htmlToMarkdown, sanitizeFilename } from "./html_to_markdown";
import { getPublishReleaseNote } from "./release_notes";
import {
	WordPressSiteProfile,
	ResolvedSite,
	WordPressPostStatus,
	WordPressFrontmatterMeta,
	CachedMediaEntry,
	parseWordPressFrontmatter,
	buildSeoMetaObject,
	resolveWordPressSite,
	restEndpointForType,
	normalizeWpDate,
	mediaCacheKey,
} from "./wp_helpers";

interface PublishSettings {
	backend: "wordpress" | "webhook";
	wpSiteUrl: string;
	wpUsername: string;
	wpAppPassword: string;
	sites: WordPressSiteProfile[];
	gutenbergBlocks: boolean;
	uploadInlineImages: boolean;
	confirmBeforePublish: boolean;
	importFolder: string;
	mediaIndex: Record<string, CachedMediaEntry>;
	showReleaseNotes: boolean;
	lastSeenVersion: string;
	webhookDraftUrl: string;
	webhookQueueUrl: string;
	postFinalMarker: string;
}

const DEFAULT_SETTINGS: PublishSettings = {
	backend: "wordpress",
	wpSiteUrl: "",
	wpUsername: "",
	wpAppPassword: "",
	sites: [],
	gutenbergBlocks: true,
	uploadInlineImages: true,
	confirmBeforePublish: false,
	importFolder: "WordPress Imports",
	mediaIndex: {},
	showReleaseNotes: true,
	lastSeenVersion: "",
	webhookDraftUrl: "",
	webhookQueueUrl: "",
	postFinalMarker: "",
};

interface ParsedNote {
	file: TFile;
	title: string;
	rawBody: string;
	cibles: string[];
	featuredImageFile: TFile | null;
	inlineImageTargets: string[];
	wpMeta: WordPressFrontmatterMeta;
	noteTags: string[];
}

interface UploadedMedia {
	id?: number;
	url?: string;
	reused?: boolean;
}

interface PublishOverrides {
	site?: ResolvedSite;
	title?: string;
	postType?: string;
	status?: WordPressPostStatus;
	date?: string;
}

interface WpRestItem {
	id: number;
	date?: string;
	slug?: string;
	status?: string;
	link?: string;
	title?: { raw?: string; rendered?: string };
	content?: { raw?: string; rendered?: string };
	excerpt?: { raw?: string; rendered?: string };
}

function mimeForExtension(ext: string): string {
	switch (ext.toLowerCase()) {
		case "png":
			return "image/png";
		case "jpg":
		case "jpeg":
			return "image/jpeg";
		case "webp":
			return "image/webp";
		case "gif":
			return "image/gif";
		default:
			return "application/octet-stream";
	}
}

export default class PublishToWordPressPlugin extends Plugin {
	settings: PublishSettings;

	async onload() {
		await this.loadSettings();

		this.addRibbonIcon("upload", "Publish to WordPress", (evt: MouseEvent) => {
			const menu = new Menu();
			menu.addItem((item) =>
				item
					.setTitle("Publish / update WordPress")
					.setIcon("file-text")
					.onClick(() => this.publishDraft(this.settings.confirmBeforePublish))
			);
			if (this.settings.backend === "wordpress") {
				menu.addItem((item) =>
					item
						.setTitle("Publish with options…")
						.setIcon("sliders-horizontal")
						.onClick(() => this.publishDraft(true))
				);
				menu.addItem((item) =>
					item
						.setTitle("Import from WordPress…")
						.setIcon("download")
						.onClick(() => this.openImportModal())
				);
			} else {
				menu.addItem((item) =>
					item
						.setTitle("Queue to targets")
						.setIcon("calendar")
						.onClick(() => this.queueTargets())
				);
			}
			menu.showAtMouseEvent(evt);
		});

		this.addCommand({
			id: "publish-draft",
			name: "Publish current note as draft (or update existing post)",
			callback: () => this.publishDraft(this.settings.confirmBeforePublish),
		});

		this.addCommand({
			id: "publish-with-options",
			name: "Publish current note with preview modal",
			callback: () => this.publishDraft(true),
		});

		this.addCommand({
			id: "import-from-wordpress",
			name: "Import post or page from WordPress",
			callback: () => this.openImportModal(),
		});

		this.addCommand({
			id: "queue-targets",
			name: "Queue current note to targets (webhook)",
			callback: () => this.queueTargets(),
		});

		this.addCommand({
			id: "show-whats-new",
			name: "Show What's New (release notes)",
			callback: () => this.openReleaseNotesModal(),
		});

		this.addSettingTab(new PublishSettingTab(this.app, this));

		this.app.workspace.onLayoutReady(() => {
			void this.maybeShowReleaseNotes();
		});
	}

	private async maybeShowReleaseNotes() {
		const ver = this.manifest.version;
		if (!this.settings.showReleaseNotes) return;
		if (this.settings.lastSeenVersion === ver) return;
		if (!getPublishReleaseNote(ver)) return;

		this.settings.lastSeenVersion = ver;
		await this.saveSettings();
		this.openReleaseNotesModal();
	}

	openReleaseNotesModal() {
		new PublishReleaseNotesModal(this.app, this).open();
	}

	async loadSettings() {
		const data = (await this.loadData()) as Partial<PublishSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
		if (!Array.isArray(this.settings.sites)) {
			this.settings.sites = [];
		}
		if (!this.settings.mediaIndex || typeof this.settings.mediaIndex !== "object") {
			this.settings.mediaIndex = {};
		}
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	getAllSites(): ResolvedSite[] {
		const list: ResolvedSite[] = [];
		if (this.settings.wpSiteUrl) {
			list.push({
				name: "Default site",
				url: this.settings.wpSiteUrl,
				username: this.settings.wpUsername,
				appPassword: this.settings.wpAppPassword,
			});
		}
		for (const p of this.settings.sites) {
			if (p.url) {
				list.push({
					name: p.name || p.url,
					url: p.url,
					username: p.username,
					appPassword: p.appPassword,
				});
			}
		}
		return list;
	}

	openImportModal() {
		const sites = this.getAllSites();
		if (sites.length === 0) {
			new Notice("Configure at least one WordPress site in settings first.");
			return;
		}
		new ImportFromWordPressModal(this.app, this, sites).open();
	}

	async parseActiveNote(): Promise<ParsedNote | null> {
		const file = this.app.workspace.getActiveFile();
		if (!file) {
			new Notice("No active note.");
			return null;
		}
		const raw = await this.app.vault.read(file);
		const cache = this.app.metadataCache.getFileCache(file);
		const fm = (cache?.frontmatter ?? {}) as Record<string, unknown>;

		const marker = this.settings.postFinalMarker;
		const rawBody = extractBody(raw, marker);
		if (rawBody === null) {
			new Notice(`Marker not found in note: ${marker}`);
			return null;
		}

		const title =
			(typeof fm.wp_title === "string" && fm.wp_title.trim()) ||
			file.basename.replace(/^Sujet — /, "");

		let cibles: string[] = [];
		const rawTargets: unknown = fm.targets ?? fm.cibles;
		if (Array.isArray(rawTargets)) {
			cibles = rawTargets
				.filter((t): t is string | number | boolean => typeof t === "string" || typeof t === "number" || typeof t === "boolean")
				.map(String);
		} else if (typeof rawTargets === "string" || typeof rawTargets === "number" || typeof rawTargets === "boolean") {
			cibles = [String(rawTargets)];
		}

		const inlineImageTargets = extractInlineImageNames(rawBody);

		let imageName: string | null =
			typeof fm.image === "string" && fm.image
				? fm.image.replace(/^\[\[|\]\]$/g, "")
				: null;
		if (!imageName && inlineImageTargets.length > 0) {
			imageName = inlineImageTargets[0];
		} else if (!imageName) {
			const m = raw.match(/!\[\[([^\]|]+\.(?:png|jpe?g|webp|gif))(?:\|[^\]]*)?\]\]/i);
			if (m) imageName = m[1];
		}

		let featuredImageFile: TFile | null = null;
		if (imageName) {
			featuredImageFile = this.app.metadataCache.getFirstLinkpathDest(
				imageName,
				file.path
			);
		}

		const wpMeta = parseWordPressFrontmatter(fm);
		const noteTags = cache ? getAllTags(cache) ?? [] : [];

		return {
			file,
			title,
			rawBody,
			cibles,
			featuredImageFile,
			inlineImageTargets,
			wpMeta,
			noteTags,
		};
	}

	async publishDraft(showModal = false) {
		const note = await this.parseActiveNote();
		if (!note) return;

		if (this.settings.backend !== "wordpress") {
			await this.publishViaWebhook(note);
			return;
		}

		const defaultSite: ResolvedSite = {
			name: "Default site",
			url: this.settings.wpSiteUrl,
			username: this.settings.wpUsername,
			appPassword: this.settings.wpAppPassword,
		};
		const resolved = resolveWordPressSite(
			note.file.path,
			note.noteTags,
			note.wpMeta.siteName,
			defaultSite,
			this.settings.sites
		);
		if (!resolved.site) {
			new Notice("⛔ " + (resolved.error ?? "No WordPress site configured."));
			return;
		}

		if (showModal) {
			const allSites = this.getAllSites();
			new PublishConfirmModal(this.app, this, note, resolved.site, allSites).open();
		} else {
			await this.publishToWordPress(note, { site: resolved.site });
		}
	}

	async testWordPressConnection(site?: ResolvedSite) {
		const target: ResolvedSite = site ?? {
			name: "Default site",
			url: this.settings.wpSiteUrl,
			username: this.settings.wpUsername,
			appPassword: this.settings.wpAppPassword,
		};
		if (!target.url || !target.username || !target.appPassword) {
			new Notice(
				`Configure site URL, username and application password for "${target.name}" first.`
			);
			return;
		}
		const base = target.url.replace(/\/+$/, "");
		const auth = "Basic " + btoa(`${target.username}:${target.appPassword}`);
		new Notice(`Testing connection to ${target.name}…`);
		try {
			const res = await requestUrl({
				url: `${base}/wp-json/wp/v2/users/me`,
				method: "GET",
				headers: { Authorization: auth },
			});
			const user = res.json as { name?: string; slug?: string } | undefined;
			new Notice(
				`✅ Connected to ${target.name} as ${user?.name || user?.slug || target.username}.`
			);
		} catch (e) {
			new Notice(
				`⛔ Connection failed (${target.name}): ` +
					(e instanceof Error ? e.message : String(e))
			);
		}
	}

	private async uploadMedia(
		base: string,
		auth: string,
		imageFile: TFile,
		runCache: Map<string, UploadedMedia>
	): Promise<UploadedMedia> {
		const existingRun = runCache.get(imageFile.path);
		if (existingRun) return existingRun;

		// Check persistent media index (avoids re-uploading unchanged files on updates)
		const key = mediaCacheKey(base, imageFile.path);
		const saved = this.settings.mediaIndex[key];
		if (
			saved &&
			saved.mtime === imageFile.stat.mtime &&
			saved.size === imageFile.stat.size &&
			saved.id &&
			saved.url
		) {
			const reused: UploadedMedia = { id: saved.id, url: saved.url, reused: true };
			runCache.set(imageFile.path, reused);
			return reused;
		}

		const bin = await this.app.vault.readBinary(imageFile);
		const mediaRes = await requestUrl({
			url: `${base}/wp-json/wp/v2/media`,
			method: "POST",
			headers: {
				Authorization: auth,
				"Content-Type": mimeForExtension(imageFile.extension),
				"Content-Disposition": `attachment; filename="${imageFile.name}"`,
			},
			body: bin,
		});
		const json = mediaRes.json as { id?: number; source_url?: string } | undefined;
		const uploaded: UploadedMedia = { id: json?.id, url: json?.source_url, reused: false };
		runCache.set(imageFile.path, uploaded);

		if (uploaded.id && uploaded.url) {
			this.settings.mediaIndex[key] = {
				id: uploaded.id,
				url: uploaded.url,
				mtime: imageFile.stat.mtime,
				size: imageFile.stat.size,
			};
			await this.saveSettings();
		}

		return uploaded;
	}

	private async resolveTaxonomyIds(
		base: string,
		auth: string,
		taxonomy: "categories" | "tags",
		names: string[]
	): Promise<number[]> {
		const ids: number[] = [];
		for (const rawName of names) {
			const trimmed = rawName.trim();
			if (!trimmed) continue;
			if (/^\d+$/.test(trimmed)) {
				ids.push(Number(trimmed));
				continue;
			}
			try {
				const searchRes = await requestUrl({
					url: `${base}/wp-json/wp/v2/${taxonomy}?search=${encodeURIComponent(
						trimmed
					)}&per_page=100`,
					method: "GET",
					headers: { Authorization: auth },
				});
				const items = searchRes.json as
					| Array<{ id?: number; name?: string; slug?: string }>
					| undefined;
				const lower = trimmed.toLowerCase();
				const exact = Array.isArray(items)
					? items.find(
							(it) =>
								it.name?.toLowerCase() === lower ||
								it.slug?.toLowerCase() === lower
					  )
					: undefined;
				if (exact?.id) {
					ids.push(exact.id);
					continue;
				}
				const createRes = await requestUrl({
					url: `${base}/wp-json/wp/v2/${taxonomy}`,
					method: "POST",
					headers: { Authorization: auth, "Content-Type": "application/json" },
					body: JSON.stringify({ name: trimmed }),
				});
				const created = createRes.json as { id?: number } | undefined;
				if (created?.id) {
					ids.push(created.id);
				}
			} catch {
				new Notice(`⚠️ Could not resolve WordPress ${taxonomy} term: "${trimmed}".`);
			}
		}
		return ids;
	}

	private showSuccessNoticeWithLink(message: string, editUrl?: string) {
		if (!editUrl) {
			new Notice(message, 6000);
			return;
		}
		const frag = createFragment((el) => {
			el.appendText(message + " ");
			el.createEl("a", {
				text: "Open in WordPress ↗",
				href: editUrl,
				attr: {
					target: "_blank",
					rel: "noopener noreferrer",
				},
			});
		});
		new Notice(frag, 9000);
	}

	async publishToWordPress(note: ParsedNote, overrides?: PublishOverrides) {
		const site = overrides?.site ?? {
			name: "Default site",
			url: this.settings.wpSiteUrl,
			username: this.settings.wpUsername,
			appPassword: this.settings.wpAppPassword,
		};

		if (!site.url || !site.username || !site.appPassword) {
			new Notice(
				`Configure site URL, username and application password for "${site.name}" in settings.`
			);
			return;
		}

		const base = site.url.replace(/\/+$/, "");
		const auth = "Basic " + btoa(`${site.username}:${site.appPassword}`);
		const isUpdate = Boolean(note.wpMeta.postId);
		const title = overrides?.title?.trim() || note.title;
		const postType = overrides?.postType?.trim() || note.wpMeta.postType || "post";
		const collection = restEndpointForType(postType);
		const chosenStatus = overrides?.status ?? note.wpMeta.status;
		const chosenDate = overrides?.date
			? normalizeWpDate(overrides.date)
			: note.wpMeta.date;

		new Notice(
			isUpdate
				? `Updating ${postType} #${note.wpMeta.postId} on ${site.name}…`
				: `Publishing ${postType} to ${site.name}…`
		);

		try {
			const mediaCache = new Map<string, UploadedMedia>();
			const imageUrls: Record<string, ResolvedMediaInfo> = {};

			// 1. Upload inline embedded images (![[...]]) if enabled
			if (this.settings.uploadInlineImages && note.inlineImageTargets.length > 0) {
				for (const target of note.inlineImageTargets) {
					const imgFile = this.app.metadataCache.getFirstLinkpathDest(
						target,
						note.file.path
					);
					if (!imgFile) continue;
					const uploaded = await this.uploadMedia(base, auth, imgFile, mediaCache);
					if (uploaded.url) {
						imageUrls[target] = { url: uploaded.url, id: uploaded.id };
					}
				}
			}

			// 2. Upload featured image (reuses cache if unchanged or already uploaded inline)
			let featuredMedia: number | undefined;
			if (note.featuredImageFile) {
				const uploaded = await this.uploadMedia(
					base,
					auth,
					note.featuredImageFile,
					mediaCache
				);
				featuredMedia = uploaded.id;
			}

			// 3. Render HTML or native Gutenberg blocks
			const html = markdownToHtml(note.rawBody, {
				imageUrls,
				gutenberg: this.settings.gutenbergBlocks,
			});
			if (!html.trim()) {
				new Notice("Nothing to publish (note body is empty).");
				return;
			}

			// 4. Resolve optional categories & tags (posts / taxonomies)
			const supportsTax = collection === "posts";
			const categoryIds =
				supportsTax && note.wpMeta.categories.length > 0
					? await this.resolveTaxonomyIds(
							base,
							auth,
							"categories",
							note.wpMeta.categories
					  )
					: [];
			const tagIds =
				supportsTax && note.wpMeta.tags.length > 0
					? await this.resolveTaxonomyIds(base, auth, "tags", note.wpMeta.tags)
					: [];

			// 5. Build WordPress REST payload
			const body: Record<string, unknown> = {
				title,
				content: html,
			};
			if (!isUpdate) {
				body.status = chosenStatus ?? (chosenDate ? "future" : "draft");
			} else if (chosenStatus) {
				body.status = chosenStatus;
			}
			if (chosenDate) body.date = chosenDate;
			if (featuredMedia) body.featured_media = featuredMedia;
			if (note.wpMeta.slug) body.slug = note.wpMeta.slug;
			if (note.wpMeta.excerpt) body.excerpt = note.wpMeta.excerpt;
			if (categoryIds.length > 0) body.categories = categoryIds;
			if (tagIds.length > 0) body.tags = tagIds;

			const seoMeta = buildSeoMetaObject(note.wpMeta);
			if (seoMeta) body.meta = seoMeta;

			const endpoint = isUpdate
				? `${base}/wp-json/wp/v2/${collection}/${note.wpMeta.postId}`
				: `${base}/wp-json/wp/v2/${collection}`;

			const res = await requestUrl({
				url: endpoint,
				method: "POST",
				headers: { Authorization: auth, "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			const result = res.json as { id?: number } | undefined;
			const finalId = result?.id ?? note.wpMeta.postId;

			// 6. Persist wp_post_id (and wp_type if non-post) into frontmatter
			if (!isUpdate && result?.id) {
				await this.app.fileManager.processFrontMatter(
					note.file,
					(fm: Record<string, unknown>) => {
						fm.wp_post_id = result.id;
						if (postType !== "post") fm.wp_type = postType;
					}
				);
			}

			const siteSuffix = site.name !== "Default site" ? ` on ${site.name}` : "";
			const editUrl = finalId
				? `${base}/wp-admin/post.php?post=${finalId}&action=edit`
				: undefined;
			this.showSuccessNoticeWithLink(
				isUpdate
					? `✅ Updated${siteSuffix} (id ${finalId ?? "?"}).`
					: `✅ Created${siteSuffix} (id ${finalId ?? "?"}).`,
				editUrl
			);
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			if (isUpdate && msg.includes("404")) {
				new Notice(
					`⛔ Item #${note.wpMeta.postId} not found on ${site.name}. Remove wp_post_id from frontmatter to create a new item.`
				);
			} else {
				new Notice("⛔ " + msg);
			}
		}
	}

	async fetchWordPressItems(
		site: ResolvedSite,
		postType: string,
		searchQuery: string
	): Promise<WpRestItem[]> {
		const base = site.url.replace(/\/+$/, "");
		const auth = "Basic " + btoa(`${site.username}:${site.appPassword}`);
		const collection = restEndpointForType(postType);
		const params = new URLSearchParams({
			per_page: "20",
			status: "any",
			context: "edit",
		});
		if (searchQuery.trim()) {
			params.set("search", searchQuery.trim());
		}
		const res = await requestUrl({
			url: `${base}/wp-json/wp/v2/${collection}?${params.toString()}`,
			method: "GET",
			headers: { Authorization: auth },
		});
		return Array.isArray(res.json) ? (res.json as WpRestItem[]) : [];
	}

	async importWordPressItem(
		site: ResolvedSite,
		postType: string,
		item: WpRestItem,
		folder: string
	): Promise<TFile> {
		const rawTitle = item.title?.raw || item.title?.rendered || `Post ${item.id}`;
		const rawContent = item.content?.raw || item.content?.rendered || "";
		const rawExcerpt = item.excerpt?.raw || item.excerpt?.rendered || "";

		const cleanTitle = sanitizeFilename(rawTitle);
		const mdBody = htmlToMarkdown(rawContent);
		const cleanExcerpt = htmlToMarkdown(rawExcerpt).replace(/\n+/g, " ").trim();

		const fmLines: string[] = ["---"];
		fmLines.push(`wp_post_id: ${item.id}`);
		fmLines.push(`wp_title: ${JSON.stringify(rawTitle.replace(/<[^>]+>/g, "").trim())}`);
		if (site.name !== "Default site") {
			fmLines.push(`wp_site: ${JSON.stringify(site.name)}`);
		}
		if (postType !== "post") {
			fmLines.push(`wp_type: ${postType}`);
		}
		if (item.status) fmLines.push(`wp_status: ${item.status}`);
		if (item.slug) fmLines.push(`wp_slug: ${JSON.stringify(item.slug)}`);
		if (item.date) fmLines.push(`wp_date: ${JSON.stringify(item.date)}`);
		if (cleanExcerpt) fmLines.push(`wp_excerpt: ${JSON.stringify(cleanExcerpt)}`);
		fmLines.push("---", "");

		const fullContent = fmLines.join("\n") + mdBody + "\n";
		const trimmedFolder = folder.trim().replace(/^\/+|\/+$/g, "");
		if (trimmedFolder) {
			const folderPath = normalizePath(trimmedFolder);
			if (!this.app.vault.getAbstractFileByPath(folderPath)) {
				await this.app.vault.createFolder(folderPath);
			}
		}

		let targetPath = normalizePath(
			trimmedFolder ? `${trimmedFolder}/${cleanTitle}.md` : `${cleanTitle}.md`
		);
		if (this.app.vault.getAbstractFileByPath(targetPath)) {
			targetPath = normalizePath(
				trimmedFolder
					? `${trimmedFolder}/${cleanTitle} (${item.id}).md`
					: `${cleanTitle} (${item.id}).md`
			);
		}

		const created = await this.app.vault.create(targetPath, fullContent);
		await this.app.workspace.getLeaf(false).openFile(created);
		return created;
	}

	async publishViaWebhook(note: ParsedNote) {
		const url = this.settings.webhookDraftUrl;
		if (!url) {
			new Notice("Configure the draft webhook URL in settings.");
			return;
		}
		const html = markdownToHtml(note.rawBody, { gutenberg: false });
		if (!html.trim()) {
			new Notice("Nothing to publish (note body is empty).");
			return;
		}
		new Notice("Posting draft to webhook…");
		try {
			const payload = await this.withImage(
				{
					title: note.title,
					content: html,
					status: note.wpMeta.status ?? "draft",
					...(note.wpMeta.postId ? { wp_post_id: note.wpMeta.postId } : {}),
					...(note.wpMeta.postType !== "post" ? { wp_type: note.wpMeta.postType } : {}),
					...(note.wpMeta.date ? { date: note.wpMeta.date } : {}),
					...(note.wpMeta.slug ? { slug: note.wpMeta.slug } : {}),
					...(note.wpMeta.excerpt ? { excerpt: note.wpMeta.excerpt } : {}),
					...(note.wpMeta.categories.length ? { categories: note.wpMeta.categories } : {}),
					...(note.wpMeta.tags.length ? { tags: note.wpMeta.tags } : {}),
				},
				note
			);
			const res = await requestUrl({
				url,
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			});
			const sent = res.json as { id?: number } | undefined;
			new Notice(`✅ Sent (id ${sent?.id ?? "?"}).`);
		} catch (e) {
			new Notice("⛔ " + (e instanceof Error ? e.message : String(e)));
		}
	}

	async queueTargets() {
		if (this.settings.backend !== "webhook") {
			new Notice("Queue is only available in webhook mode.");
			return;
		}
		const note = await this.parseActiveNote();
		if (!note) return;
		if (!note.cibles.length) {
			new Notice("No 'targets' (or 'cibles') in frontmatter.");
			return;
		}
		const url = this.settings.webhookQueueUrl;
		if (!url) {
			new Notice("Configure the queue webhook URL in settings.");
			return;
		}
		const html = markdownToHtml(note.rawBody, { gutenberg: false });
		if (!html.trim()) {
			new Notice("Nothing to publish (note body is empty).");
			return;
		}
		new Notice("Queuing…");
		try {
			const payload = await this.withImage(
				{ targets: note.cibles, wp_title: note.title, wp_content: html },
				note
			);
			await requestUrl({
				url,
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(payload),
			});
			new Notice(`✅ Queued (${note.cibles.join(", ")}).`);
		} catch (e) {
			new Notice("⛔ " + (e instanceof Error ? e.message : String(e)));
		}
	}

	async withImage(
		payload: Record<string, unknown>,
		note: ParsedNote
	): Promise<Record<string, unknown>> {
		if (note.featuredImageFile) {
			const bin = await this.app.vault.readBinary(note.featuredImageFile);
			payload.image_b64 = arrayBufferToBase64(bin);
			payload.image_name = note.featuredImageFile.name;
			payload.image_mime = mimeForExtension(note.featuredImageFile.extension);
		}
		return payload;
	}
}

class PublishConfirmModal extends Modal {
	private plugin: PublishToWordPressPlugin;
	private note: ParsedNote;
	private selectedSite: ResolvedSite;
	private allSites: ResolvedSite[];
	private title: string;
	private postType: string;
	private status: WordPressPostStatus | "";
	private date: string;

	constructor(
		app: App,
		plugin: PublishToWordPressPlugin,
		note: ParsedNote,
		initialSite: ResolvedSite,
		allSites: ResolvedSite[]
	) {
		super(app);
		this.plugin = plugin;
		this.note = note;
		this.selectedSite = initialSite;
		this.allSites = allSites.length > 0 ? allSites : [initialSite];
		this.title = note.title;
		this.postType = note.wpMeta.postType || "post";
		this.status = note.wpMeta.status ?? (note.wpMeta.postId ? "" : "draft");
		this.date = note.wpMeta.date ?? "";
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();

		const isUpdate = Boolean(this.note.wpMeta.postId);
		contentEl.createEl("h2", {
			text: isUpdate
				? `Update WordPress ${this.postType} #${this.note.wpMeta.postId}`
				: "Publish to WordPress",
		});

		new Setting(contentEl).setName("Target site").addDropdown((d) => {
			for (const s of this.allSites) {
				d.addOption(s.name, `${s.name} (${s.url})`);
			}
			d.setValue(this.selectedSite.name).onChange((v) => {
				const found = this.allSites.find((s) => s.name === v);
				if (found) this.selectedSite = found;
			});
		});

		new Setting(contentEl).setName("Title").addText((t) =>
			t.setValue(this.title).onChange((v) => {
				this.title = v;
			})
		);

		new Setting(contentEl)
			.setName("Content type")
			.setDesc("post, page, or custom REST base")
			.addText((t) =>
				t.setValue(this.postType).onChange((v) => {
					this.postType = v.trim() || "post";
				})
			);

		new Setting(contentEl).setName("Status").addDropdown((d) => {
			if (isUpdate) d.addOption("", "Keep current WordPress status");
			d.addOption("draft", "Draft")
				.addOption("publish", "Publish immediately")
				.addOption("future", "Scheduled (future)")
				.addOption("pending", "Pending review")
				.addOption("private", "Private")
				.setValue(this.status)
				.onChange((v) => {
					this.status = v as WordPressPostStatus | "";
				});
		});

		new Setting(contentEl)
			.setName("Publish date (optional)")
			.setDesc("Format: YYYY-MM-DD HH:mm (used when scheduling with status 'future').")
			.addText((t) =>
				t
					.setPlaceholder("2026-12-31 09:00")
					.setValue(this.date)
					.onChange((v) => {
						this.date = v.trim();
					})
			);

		const summaryParts: string[] = [];
		summaryParts.push(
			this.plugin.settings.gutenbergBlocks ? "Format: Gutenberg blocks" : "Format: Plain HTML"
		);
		if (this.note.featuredImageFile) {
			summaryParts.push(`Featured image: ${this.note.featuredImageFile.name}`);
		}
		if (this.note.inlineImageTargets.length > 0) {
			summaryParts.push(`Inline images: ${this.note.inlineImageTargets.length}`);
		}
		if (this.note.wpMeta.categories.length > 0) {
			summaryParts.push(`Categories: ${this.note.wpMeta.categories.join(", ")}`);
		}
		if (this.note.wpMeta.tags.length > 0) {
			summaryParts.push(`Tags: ${this.note.wpMeta.tags.join(", ")}`);
		}
		contentEl.createEl("p", {
			text: summaryParts.join(" • "),
			cls: "setting-item-description",
		});

		new Setting(contentEl)
			.addButton((b) =>
				b.setButtonText("Cancel").onClick(() => {
					this.close();
				})
			)
			.addButton((b) =>
				b
					.setButtonText(isUpdate ? "Update now" : "Publish now")
					.setCta()
					.onClick(async () => {
						this.close();
						await this.plugin.publishToWordPress(this.note, {
							site: this.selectedSite,
							title: this.title,
							postType: this.postType,
							status: this.status || undefined,
							date: this.date || undefined,
						});
					})
			);
	}

	onClose() {
		this.contentEl.empty();
	}
}

class ImportFromWordPressModal extends Modal {
	private plugin: PublishToWordPressPlugin;
	private sites: ResolvedSite[];
	private selectedSite: ResolvedSite;
	private postType = "post";
	private searchQuery = "";
	private destinationFolder: string;
	private listEl: HTMLElement | null = null;

	constructor(app: App, plugin: PublishToWordPressPlugin, sites: ResolvedSite[]) {
		super(app);
		this.plugin = plugin;
		this.sites = sites;
		this.selectedSite = sites[0];
		this.destinationFolder = plugin.settings.importFolder || "WordPress Imports";
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl("h2", { text: "Import from WordPress" });

		new Setting(contentEl).setName("Site").addDropdown((d) => {
			for (const s of this.sites) {
				d.addOption(s.name, `${s.name} (${s.url})`);
			}
			d.setValue(this.selectedSite.name).onChange((v) => {
				const found = this.sites.find((s) => s.name === v);
				if (found) this.selectedSite = found;
			});
		});

		new Setting(contentEl).setName("Type").addDropdown((d) =>
			d
				.addOption("post", "Posts")
				.addOption("page", "Pages")
				.setValue(this.postType)
				.onChange((v) => {
					this.postType = v;
				})
		);

		new Setting(contentEl)
			.setName("Destination folder")
			.setDesc("Vault folder where imported Markdown notes will be saved.")
			.addText((t) =>
				t.setValue(this.destinationFolder).onChange((v) => {
					this.destinationFolder = v.trim();
				})
			);

		new Setting(contentEl)
			.setName("Search")
			.addText((t) =>
				t
					.setPlaceholder("Filter by title or keyword…")
					.setValue(this.searchQuery)
					.onChange((v) => {
						this.searchQuery = v;
					})
			)
			.addButton((b) =>
				b
					.setButtonText("Load")
					.setCta()
					.onClick(() => this.loadItems())
			);

		this.listEl = contentEl.createDiv();
		void this.loadItems();
	}

	private async loadItems() {
		if (!this.listEl) return;
		this.listEl.empty();
		this.listEl.createEl("p", { text: "Loading…" });

		try {
			const items = await this.plugin.fetchWordPressItems(
				this.selectedSite,
				this.postType,
				this.searchQuery
			);
			this.listEl.empty();
			if (items.length === 0) {
				this.listEl.createEl("p", { text: "No items found." });
				return;
			}
			for (const item of items) {
				const titleText = (
					item.title?.raw ||
					item.title?.rendered ||
					`Item #${item.id}`
				)
					.replace(/<[^>]+>/g, "")
					.trim();
				const statusText = item.status ? ` [${item.status}]` : "";
				new Setting(this.listEl)
					.setName(titleText)
					.setDesc(`#${item.id}${statusText}${item.slug ? ` • /${item.slug}` : ""}`)
					.addButton((b) =>
						b.setButtonText("Import").onClick(async () => {
							try {
								const file = await this.plugin.importWordPressItem(
									this.selectedSite,
									this.postType,
									item,
									this.destinationFolder
								);
								new Notice(`✅ Imported to ${file.path}`);
								this.close();
							} catch (e) {
								new Notice(
									"⛔ Import failed: " +
										(e instanceof Error ? e.message : String(e))
								);
							}
						})
					);
			}
		} catch (e) {
			this.listEl.empty();
			this.listEl.createEl("p", {
				text: "⛔ Failed to load items: " + (e instanceof Error ? e.message : String(e)),
			});
		}
	}

	onClose() {
		this.contentEl.empty();
	}
}

class PublishSettingTab extends PluginSettingTab {
	plugin: PublishToWordPressPlugin;

	constructor(app: App, plugin: PublishToWordPressPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	getControlValue(key: string): unknown {
		return this.plugin.settings[key as keyof PublishSettings];
	}

	async setControlValue(key: string, value: unknown): Promise<void> {
		const trimmedKeys = new Set([
			"wpSiteUrl",
			"wpUsername",
			"wpAppPassword",
			"importFolder",
			"webhookDraftUrl",
			"webhookQueueUrl",
		]);
		const nextVal = trimmedKeys.has(key)
			? (typeof value === "string" ? value.trim() : "")
			: value;
		(this.plugin.settings as unknown as Record<string, unknown>)[key] = nextVal;
		await this.plugin.saveSettings();
		if (key === "backend") {
			if (requireApiVersion("1.13.0")) {
				this.update();
			}
		}
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		const isWp = () => this.plugin.settings.backend === "wordpress";
		const isWebhook = () => this.plugin.settings.backend === "webhook";
		const cachedCount = Object.keys(this.plugin.settings.mediaIndex).length;

		const siteItems: SettingDefinitionItem[] = [
			{
				name: "Additional WordPress sites",
				desc: "Route notes to different WordPress sites automatically by folder, tag, or wp_site frontmatter.",
				render: (setting) => {
					setting.addButton((b) =>
						b.setButtonText("+ Add site profile").onClick(async () => {
							this.plugin.settings.sites.push({
								id: String(Date.now()),
								name: `Site ${this.plugin.settings.sites.length + 1}`,
								url: "",
								username: "",
								appPassword: "",
								folderPrefix: "",
								tagMatch: "",
							});
							await this.plugin.saveSettings();
							if (requireApiVersion("1.13.0")) {
								this.update();
							}
						})
					);
				},
			},
		];

		this.plugin.settings.sites.forEach((profile, index) => {
			const siteLabel = profile.name || `Site ${index + 1}`;
			siteItems.push({
				type: "group",
				heading: siteLabel,
				visible: isWp,
				items: [
					{
						name: "Site actions",
						searchable: false,
						render: (setting) => {
							setting
								.addButton((b) =>
									b.setButtonText("Test").onClick(async () => {
										await this.plugin.testWordPressConnection({
											name: profile.name || `Site ${index + 1}`,
											url: profile.url,
											username: profile.username,
											appPassword: profile.appPassword,
										});
									})
								)
								.addButton((b) => {
									b.setButtonText("Remove");
									if (requireApiVersion("1.13.0")) {
										b.setDestructive();
									} else {
										b.buttonEl.addClass("mod-warning");
									}
									b.onClick(async () => {
										this.plugin.settings.sites.splice(index, 1);
										await this.plugin.saveSettings();
										if (requireApiVersion("1.13.0")) {
											this.update();
										}
									});
								});
						},
					},
					{
						name: "Profile name",
						desc: "Used with wp_site in frontmatter (e.g. tech-blog).",
						render: (setting) => {
							setting.addText((t) =>
								t.setValue(profile.name).onChange(async (v) => {
									profile.name = v.trim();
									await this.plugin.saveSettings();
								})
							);
						},
					},
					{
						name: "Site URL",
						render: (setting) => {
							setting.addText((t) =>
								t
									.setPlaceholder("https://other-site.com")
									.setValue(profile.url)
									.onChange(async (v) => {
										profile.url = v.trim();
										await this.plugin.saveSettings();
									})
							);
						},
					},
					{
						name: "Username",
						render: (setting) => {
							setting.addText((t) =>
								t.setValue(profile.username).onChange(async (v) => {
									profile.username = v.trim();
									await this.plugin.saveSettings();
								})
							);
						},
					},
					{
						name: "Application password",
						render: (setting) => {
							setting.addText((t) => {
								t.setValue(profile.appPassword).onChange(async (v) => {
									profile.appPassword = v.trim();
									await this.plugin.saveSettings();
								});
								t.inputEl.type = "password";
							});
						},
					},
					{
						name: "Auto-match folder (optional)",
						desc: "Notes inside this vault folder publish here (e.g. Blog/Tech).",
						render: (setting) => {
							setting.addText((t) =>
								t
									.setPlaceholder("Blog/Tech")
									.setValue(profile.folderPrefix)
									.onChange(async (v) => {
										profile.folderPrefix = v.trim();
										await this.plugin.saveSettings();
									})
							);
						},
					},
					{
						name: "Auto-match tag (optional)",
						desc: "Notes with this tag publish here (e.g. #tech).",
						render: (setting) => {
							setting.addText((t) =>
								t
									.setPlaceholder("#tech")
									.setValue(profile.tagMatch)
									.onChange(async (v) => {
										profile.tagMatch = v.trim();
										await this.plugin.saveSettings();
									})
							);
						},
					},
				],
			});
		});

		return [
			{
				name: "Backend",
				desc: "How notes are published.",
				control: {
					type: "dropdown",
					key: "backend",
					options: {
						wordpress: "WordPress (direct REST)",
						webhook: "Custom webhook (n8n…)",
					},
				},
			},
			{
				type: "group",
				heading: "Default WordPress site",
				visible: isWp,
				items: [
					{
						name: "WordPress site URL",
						desc: "e.g. https://example.com",
						control: { type: "text", key: "wpSiteUrl" },
					},
					{
						name: "Username",
						control: { type: "text", key: "wpUsername" },
					},
					{
						name: "Application password",
						desc: "WordPress → Users → Profile → Application Passwords.",
						render: (setting) => {
							setting.addText((t) => {
								t.setValue(this.plugin.settings.wpAppPassword).onChange(
									async (v) => {
										this.plugin.settings.wpAppPassword = v.trim();
										await this.plugin.saveSettings();
									}
								);
								t.inputEl.type = "password";
							});
						},
					},
					{
						name: "Test connection",
						desc: "Verify your WordPress URL, username and Application Password.",
						render: (setting) => {
							setting.addButton((b) =>
								b.setButtonText("Test connection").onClick(async () => {
									await this.plugin.testWordPressConnection();
								})
							);
						},
					},
				],
			},
			{
				type: "group",
				heading: "Publishing behavior",
				visible: isWp,
				items: [
					{
						name: "Use native Gutenberg blocks",
						desc: "Wrap paragraphs, headings, lists, images, quotes, code, and tables in WordPress Gutenberg block markers.",
						control: { type: "toggle", key: "gutenbergBlocks" },
					},
					{
						name: "Upload inline embedded images",
						desc: "Upload ![[image.png]] embeds to the WordPress Media Library (unchanged files are reused automatically).",
						control: { type: "toggle", key: "uploadInlineImages" },
					},
					{
						name: "Show preview modal before publishing",
						desc: "Review target site, title, content type, status, and schedule date before sending.",
						control: { type: "toggle", key: "confirmBeforePublish" },
					},
					{
						name: "Default import folder",
						desc: "Vault folder used when importing posts or pages from WordPress.",
						control: {
							type: "text",
							key: "importFolder",
							placeholder: "WordPress Imports",
						},
					},
					{
						name: "Uploaded image cache",
						desc: `${cachedCount} image(s) cached to prevent duplicates in WordPress Media Library.`,
						render: (setting) => {
							setting.addButton((b) =>
								b.setButtonText("Clear cache").onClick(async () => {
									this.plugin.settings.mediaIndex = {};
									await this.plugin.saveSettings();
									new Notice("Uploaded image cache cleared.");
									if (requireApiVersion("1.13.0")) {
										this.update();
									}
								})
							);
						},
					},
				],
			},
			...siteItems.map((item) =>
				"type" in item ? item : { ...item, visible: isWp }
			),
			{
				type: "group",
				heading: "Custom webhook",
				visible: isWebhook,
				items: [
					{
						name: "Draft webhook URL",
						control: { type: "text", key: "webhookDraftUrl" },
					},
					{
						name: "Queue webhook URL",
						control: { type: "text", key: "webhookQueueUrl" },
					},
				],
			},
			{
				type: "group",
				heading: "Content parsing",
				items: [
					{
						name: "Body start marker (optional)",
						desc: "Leave empty to publish the whole note. If set (e.g. **Final post:**), only content after this line is published.",
						control: {
							type: "text",
							key: "postFinalMarker",
							placeholder: "Leave empty for whole note",
						},
					},
					{
						name: "Show What's New after updates",
						desc: "Display a summary modal once after updating Publish to WordPress.",
						control: { type: "toggle", key: "showReleaseNotes" },
					},
				],
			},
		];
	}

	display(): void {
		this.renderLegacy();
	}

	private renderLegacy(): void {
		const { containerEl } = this;
		containerEl.empty();

		new Setting(containerEl)
			.setName("Backend")
			.setDesc("How notes are published.")
			.addDropdown((d) =>
				d
					.addOption("wordpress", "WordPress (direct REST)")
					.addOption("webhook", "Custom webhook (n8n…)")
					.setValue(this.plugin.settings.backend)
					.onChange(async (v) => {
						this.plugin.settings.backend = v as "wordpress" | "webhook";
						await this.plugin.saveSettings();
						this.renderLegacy();
					})
			);

		if (this.plugin.settings.backend === "wordpress") {
			new Setting(containerEl).setName("Default WordPress site").setHeading();

			new Setting(containerEl)
				.setName("WordPress site URL")
				.setDesc("e.g. https://example.com")
				.addText((t) =>
					t.setValue(this.plugin.settings.wpSiteUrl).onChange(async (v) => {
						this.plugin.settings.wpSiteUrl = v.trim();
						await this.plugin.saveSettings();
					})
				);
			new Setting(containerEl).setName("Username").addText((t) =>
				t.setValue(this.plugin.settings.wpUsername).onChange(async (v) => {
					this.plugin.settings.wpUsername = v.trim();
					await this.plugin.saveSettings();
				})
			);
			new Setting(containerEl)
				.setName("Application password")
				.setDesc("WordPress → Users → Profile → Application Passwords.")
				.addText((t) => {
					t.setValue(this.plugin.settings.wpAppPassword).onChange(async (v) => {
						this.plugin.settings.wpAppPassword = v.trim();
						await this.plugin.saveSettings();
					});
					t.inputEl.type = "password";
				});
			new Setting(containerEl)
				.setName("Test connection")
				.setDesc("Verify your WordPress URL, username and Application Password.")
				.addButton((b) =>
					b.setButtonText("Test connection").onClick(async () => {
						await this.plugin.testWordPressConnection();
					})
				);

			new Setting(containerEl).setName("Publishing behavior").setHeading();

			new Setting(containerEl)
				.setName("Use native Gutenberg blocks")
				.setDesc(
					"Wrap paragraphs, headings, lists, images, quotes, code, and tables in WordPress Gutenberg block markers."
				)
				.addToggle((t) =>
					t.setValue(this.plugin.settings.gutenbergBlocks).onChange(async (v) => {
						this.plugin.settings.gutenbergBlocks = v;
						await this.plugin.saveSettings();
					})
				);

			new Setting(containerEl)
				.setName("Upload inline embedded images")
				.setDesc(
					"Upload ![[image.png]] embeds to the WordPress Media Library (unchanged files are reused automatically)."
				)
				.addToggle((t) =>
					t.setValue(this.plugin.settings.uploadInlineImages).onChange(async (v) => {
						this.plugin.settings.uploadInlineImages = v;
						await this.plugin.saveSettings();
					})
				);

			new Setting(containerEl)
				.setName("Show preview modal before publishing")
				.setDesc(
					"Review target site, title, content type, status, and schedule date before sending."
				)
				.addToggle((t) =>
					t
						.setValue(this.plugin.settings.confirmBeforePublish)
						.onChange(async (v) => {
							this.plugin.settings.confirmBeforePublish = v;
							await this.plugin.saveSettings();
						})
				);

			new Setting(containerEl)
				.setName("Default import folder")
				.setDesc("Vault folder used when importing posts or pages from WordPress.")
				.addText((t) =>
					t
						.setPlaceholder("WordPress Imports")
						.setValue(this.plugin.settings.importFolder)
						.onChange(async (v) => {
							this.plugin.settings.importFolder = v.trim();
							await this.plugin.saveSettings();
						})
				);

			const cachedCount = Object.keys(this.plugin.settings.mediaIndex).length;
			new Setting(containerEl)
				.setName("Uploaded image cache")
				.setDesc(
					`${cachedCount} image(s) cached to prevent duplicates in WordPress Media Library.`
				)
				.addButton((b) =>
					b.setButtonText("Clear cache").onClick(async () => {
						this.plugin.settings.mediaIndex = {};
						await this.plugin.saveSettings();
						new Notice("Uploaded image cache cleared.");
						this.renderLegacy();
					})
				);

			// Multi-site profiles section
			new Setting(containerEl)
				.setName("Additional WordPress sites")
				.setDesc(
					"Route notes to different WordPress sites automatically by folder, tag, or wp_site frontmatter."
				)
				.setHeading()
				.addButton((b) =>
					b.setButtonText("+ Add site profile").onClick(async () => {
						this.plugin.settings.sites.push({
							id: String(Date.now()),
							name: `Site ${this.plugin.settings.sites.length + 1}`,
							url: "",
							username: "",
							appPassword: "",
							folderPrefix: "",
							tagMatch: "",
						});
						await this.plugin.saveSettings();
						this.renderLegacy();
					})
				);

			this.plugin.settings.sites.forEach((profile, index) => {
				new Setting(containerEl)
					.setName(profile.name || `Site ${index + 1}`)
					.setHeading()
					.addButton((b) =>
						b.setButtonText("Test").onClick(async () => {
							await this.plugin.testWordPressConnection({
								name: profile.name || `Site ${index + 1}`,
								url: profile.url,
								username: profile.username,
								appPassword: profile.appPassword,
							});
						})
					)
					.addButton((b) => {
						b.setButtonText("Remove");
						b.buttonEl.addClass("mod-warning");
						b.onClick(async () => {
							this.plugin.settings.sites.splice(index, 1);
							await this.plugin.saveSettings();
							this.renderLegacy();
						});
					});

				new Setting(containerEl)
					.setName("Profile name")
					.setDesc("Used with wp_site in frontmatter (e.g. tech-blog).")
					.addText((t) =>
						t.setValue(profile.name).onChange(async (v) => {
							profile.name = v.trim();
							await this.plugin.saveSettings();
						})
					);
				new Setting(containerEl).setName("Site URL").addText((t) =>
					t
						.setPlaceholder("https://other-site.com")
						.setValue(profile.url)
						.onChange(async (v) => {
							profile.url = v.trim();
							await this.plugin.saveSettings();
						})
				);
				new Setting(containerEl).setName("Username").addText((t) =>
					t.setValue(profile.username).onChange(async (v) => {
						profile.username = v.trim();
						await this.plugin.saveSettings();
					})
				);
				new Setting(containerEl).setName("Application password").addText((t) => {
					t.setValue(profile.appPassword).onChange(async (v) => {
						profile.appPassword = v.trim();
						await this.plugin.saveSettings();
					});
					t.inputEl.type = "password";
				});
				new Setting(containerEl)
					.setName("Auto-match folder (optional)")
					.setDesc("Notes inside this vault folder publish here (e.g. Blog/Tech).")
					.addText((t) =>
						t
							.setPlaceholder("Blog/Tech")
							.setValue(profile.folderPrefix)
							.onChange(async (v) => {
								profile.folderPrefix = v.trim();
								await this.plugin.saveSettings();
							})
					);
				new Setting(containerEl)
					.setName("Auto-match tag (optional)")
					.setDesc("Notes with this tag publish here (e.g. #tech).")
					.addText((t) =>
						t
							.setPlaceholder("#tech")
							.setValue(profile.tagMatch)
							.onChange(async (v) => {
								profile.tagMatch = v.trim();
								await this.plugin.saveSettings();
							})
					);
			});
		} else {
			new Setting(containerEl).setName("Draft webhook URL").addText((t) =>
				t.setValue(this.plugin.settings.webhookDraftUrl).onChange(async (v) => {
					this.plugin.settings.webhookDraftUrl = v.trim();
					await this.plugin.saveSettings();
				})
			);
			new Setting(containerEl).setName("Queue webhook URL").addText((t) =>
				t.setValue(this.plugin.settings.webhookQueueUrl).onChange(async (v) => {
					this.plugin.settings.webhookQueueUrl = v.trim();
					await this.plugin.saveSettings();
				})
			);
		}

		new Setting(containerEl).setName("Content parsing").setHeading();

		new Setting(containerEl)
			.setName("Body start marker (optional)")
			.setDesc(
				"Leave empty to publish the whole note. If set (e.g. **Final post:**), only content after this line is published."
			)
			.addText((t) =>
				t
					.setPlaceholder("Leave empty for whole note")
					.setValue(this.plugin.settings.postFinalMarker)
					.onChange(async (v) => {
						this.plugin.settings.postFinalMarker = v;
						await this.plugin.saveSettings();
					})
			);

		new Setting(containerEl)
			.setName("Show What's New after updates")
			.setDesc("Display a summary modal once after updating Publish to WordPress.")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.showReleaseNotes).onChange(async (v) => {
					this.plugin.settings.showReleaseNotes = v;
					await this.plugin.saveSettings();
				})
			);
	}
}

class PublishReleaseNotesModal extends Modal {
	constructor(app: App, private plugin: PublishToWordPressPlugin) {
		super(app);
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.addClass("ptw-whatsnew-modal");

		const ver = this.plugin.manifest.version;
		const note = getPublishReleaseNote(ver);

		contentEl.createEl("h2", { text: `✨ Publish to WordPress v${ver} — What's New` });

		const support = contentEl.createDiv({ cls: "ptw-whatsnew-support" });
		support.createEl("p", {
			cls: "ptw-whatsnew-support-text",
			text: "This plugin is free and open source. If it saves you time, you can support development:",
		});
		const actions = support.createDiv({ cls: "ptw-whatsnew-support-actions" });
		const kofi = actions.createEl("a", {
			text: "Support on Ko-fi",
			cls: "ptw-whatsnew-kofi-btn",
			href: "https://ko-fi.com/devidcode",
		});
		kofi.target = "_blank";
		kofi.rel = "noopener noreferrer";

		const yt = actions.createEl("a", {
			text: "YouTube @DevidCode",
			cls: "ptw-whatsnew-secondary-link",
			href: "https://www.youtube.com/@DevidCode",
		});
		yt.target = "_blank";
		yt.rel = "noopener noreferrer";

		const gh = actions.createEl("a", {
			text: "Feedback & ideas (GitHub)",
			cls: "ptw-whatsnew-secondary-link",
			href: "https://github.com/DevidCode/obsidian-publish-to-wordpress/issues",
		});
		gh.target = "_blank";
		gh.rel = "noopener noreferrer";

		if (note) {
			contentEl.createEl("h3", { text: "Why this update matters" });
			const benUl = contentEl.createEl("ul");
			for (const line of note.benefits) benUl.createEl("li", { text: line });

			contentEl.createEl("h3", { text: "How to set it up & use it" });
			const howOl = contentEl.createEl("ol");
			for (const line of note.howTo) howOl.createEl("li", { text: line });

			contentEl.createEl("h3", { text: "New in this release" });
			const sumUl = contentEl.createEl("ul");
			for (const line of note.summary) sumUl.createEl("li", { text: line });
		}

		new Setting(contentEl)
			.setName("Show release notes once after future updates")
			.addToggle((t) =>
				t.setValue(this.plugin.settings.showReleaseNotes).onChange(async (v) => {
					this.plugin.settings.showReleaseNotes = v;
					await this.plugin.saveSettings();
				})
			);

		const footer = contentEl.createDiv({ cls: "ptw-whatsnew-footer" });
		const closeBtn = footer.createEl("button", { text: "Got it", cls: "mod-cta" });
		closeBtn.addEventListener("click", () => this.close());
	}

	onClose() {
		this.contentEl.empty();
	}
}
