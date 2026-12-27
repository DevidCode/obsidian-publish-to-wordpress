import {
	App,
	Plugin,
	PluginSettingTab,
	Setting,
	Notice,
	TFile,
	Menu,
	requestUrl,
	arrayBufferToBase64,
	getAllTags,
} from "obsidian";
import { extractBody, extractInlineImageNames, markdownToHtml } from "./markdown";
import {
	WordPressSiteProfile,
	ResolvedSite,
	WordPressFrontmatterMeta,
	parseWordPressFrontmatter,
	buildSeoMetaObject,
	resolveWordPressSite,
} from "./wp_helpers";

interface PublishSettings {
	backend: "wordpress" | "webhook";
	wpSiteUrl: string;
	wpUsername: string;
	wpAppPassword: string;
	sites: WordPressSiteProfile[];
	uploadInlineImages: boolean;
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
	uploadInlineImages: true,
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
					.setTitle("Publish / update WordPress draft")
					.setIcon("file-text")
					.onClick(() => this.publishDraft())
			);
			if (this.settings.backend === "webhook") {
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
			callback: () => this.publishDraft(),
		});

		this.addCommand({
			id: "queue-targets",
			name: "Queue current note to targets (webhook)",
			callback: () => this.queueTargets(),
		});

		this.addSettingTab(new PublishSettingTab(this.app, this));
	}

	async loadSettings() {
		const data = (await this.loadData()) as Partial<PublishSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data);
		if (!Array.isArray(this.settings.sites)) {
			this.settings.sites = [];
		}
	}

	async saveSettings() {
		await this.saveData(this.settings);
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
		if (rawTargets) {
			cibles = Array.isArray(rawTargets)
				? rawTargets.map(String)
				: [String(rawTargets)];
		}

		const inlineImageTargets = extractInlineImageNames(rawBody);

		let imageName: string | null = fm.image
			? String(fm.image).replace(/^\[\[|\]\]$/g, "")
			: null;
		if (!imageName && inlineImageTargets.length > 0) {
			imageName = inlineImageTargets[0];
		} else if (!imageName) {
			const m = raw.match(/!\[\[([^\]|]+\.(?:png|jpe?g|webp|gif))(?:\|[^\]]*)?\]\]/i);
			if (m) imageName = m[1];
		}

		let featuredImageFile: TFile | null = null;
		if (imageName) {
			featuredImageFile = this.app.metadataCache.getFirstLinkpathDest(imageName, file.path);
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

	async publishDraft() {
		const note = await this.parseActiveNote();
		if (!note) return;
		if (this.settings.backend === "wordpress") {
			await this.publishToWordPress(note);
		} else {
			await this.publishViaWebhook(note);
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
		cache: Map<string, UploadedMedia>
	): Promise<UploadedMedia> {
		const existing = cache.get(imageFile.path);
		if (existing) return existing;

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
		const uploaded: UploadedMedia = { id: json?.id, url: json?.source_url };
		cache.set(imageFile.path, uploaded);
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

	async publishToWordPress(note: ParsedNote) {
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
		const site = resolved.site;
		if (!site.url || !site.username || !site.appPassword) {
			new Notice(
				`Configure site URL, username and application password for "${site.name}" in settings.`
			);
			return;
		}

		const base = site.url.replace(/\/+$/, "");
		const auth = "Basic " + btoa(`${site.username}:${site.appPassword}`);
		const isUpdate = Boolean(note.wpMeta.postId);

		new Notice(
			isUpdate
				? `Updating post #${note.wpMeta.postId} on ${site.name}…`
				: `Publishing draft to ${site.name}…`
		);

		try {
			const mediaCache = new Map<string, UploadedMedia>();
			const imageUrls: Record<string, string> = {};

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
						imageUrls[target] = uploaded.url;
					}
				}
			}

			// 2. Upload featured image (reuses cache if already uploaded inline)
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

			// 3. Render HTML with resolved inline image URLs
			const html = markdownToHtml(note.rawBody, { imageUrls });
			if (!html.trim()) {
				new Notice("Nothing to publish (note body is empty).");
				return;
			}

			// 4. Resolve optional categories and tags
			const categoryIds =
				note.wpMeta.categories.length > 0
					? await this.resolveTaxonomyIds(
							base,
							auth,
							"categories",
							note.wpMeta.categories
					  )
					: [];
			const tagIds =
				note.wpMeta.tags.length > 0
					? await this.resolveTaxonomyIds(base, auth, "tags", note.wpMeta.tags)
					: [];

			// 5. Build WordPress REST payload
			const body: Record<string, unknown> = {
				title: note.title,
				content: html,
			};
			if (!isUpdate) {
				body.status = note.wpMeta.status ?? "draft";
			} else if (note.wpMeta.status) {
				body.status = note.wpMeta.status;
			}
			if (featuredMedia) body.featured_media = featuredMedia;
			if (note.wpMeta.slug) body.slug = note.wpMeta.slug;
			if (note.wpMeta.excerpt) body.excerpt = note.wpMeta.excerpt;
			if (categoryIds.length > 0) body.categories = categoryIds;
			if (tagIds.length > 0) body.tags = tagIds;

			const seoMeta = buildSeoMetaObject(note.wpMeta);
			if (seoMeta) body.meta = seoMeta;

			const endpoint = isUpdate
				? `${base}/wp-json/wp/v2/posts/${note.wpMeta.postId}`
				: `${base}/wp-json/wp/v2/posts`;

			const res = await requestUrl({
				url: endpoint,
				method: "POST",
				headers: { Authorization: auth, "Content-Type": "application/json" },
				body: JSON.stringify(body),
			});
			const result = res.json as { id?: number } | undefined;
			const finalId = result?.id ?? note.wpMeta.postId;

			// 6. Persist wp_post_id into frontmatter after creating a new post
			if (!isUpdate && result?.id) {
				await this.app.fileManager.processFrontMatter(note.file, (fm: Record<string, unknown>) => {
					fm.wp_post_id = result.id;
				});
			}

			const siteSuffix = site.name !== "Default site" ? ` on ${site.name}` : "";
			new Notice(
				isUpdate
					? `✅ Post updated${siteSuffix} (id ${finalId ?? "?"}).`
					: `✅ Draft created${siteSuffix} (id ${finalId ?? "?"}).`
			);
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			if (isUpdate && msg.includes("404")) {
				new Notice(
					`⛔ Post #${note.wpMeta.postId} not found on ${site.name}. Remove wp_post_id from frontmatter to create a new draft.`
				);
			} else {
				new Notice("⛔ " + msg);
			}
		}
	}

	async publishViaWebhook(note: ParsedNote) {
		const url = this.settings.webhookDraftUrl;
		if (!url) {
			new Notice("Configure the draft webhook URL in settings.");
			return;
		}
		const html = markdownToHtml(note.rawBody);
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
		const html = markdownToHtml(note.rawBody);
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

class PublishSettingTab extends PluginSettingTab {
	plugin: PublishToWordPressPlugin;

	constructor(app: App, plugin: PublishToWordPressPlugin) {
		super(app, plugin);
		this.plugin = plugin;
	}

	display(): void {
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
						this.display();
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
			new Setting(containerEl)
				.setName("Upload inline embedded images")
				.setDesc(
					"Automatically upload ![[image.png]] embeds inside the note body to the WordPress Media Library."
				)
				.addToggle((t) =>
					t.setValue(this.plugin.settings.uploadInlineImages).onChange(async (v) => {
						this.plugin.settings.uploadInlineImages = v;
						await this.plugin.saveSettings();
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
						this.display();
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
					.addButton((b) =>
						b
							.setButtonText("Remove")
							.setWarning()
							.onClick(async () => {
								this.plugin.settings.sites.splice(index, 1);
								await this.plugin.saveSettings();
								this.display();
							})
					);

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
	}
}
