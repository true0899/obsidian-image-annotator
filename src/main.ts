import { Menu, MenuPositionDef, Notice, Plugin, TFile, normalizePath } from "obsidian";
import type { MarkdownView, View } from "obsidian";
import { ImageAnnotatorModal } from "./editor";
import { captureEmbed, replaceEmbed } from "./embeds";
import { defaults, preferences, Preferences } from "./model";
import { hash, SIDECAR } from "./storage";
import { tr } from "./ui";

const IMAGE_EXTENSIONS = new Set(["png", "jpg", "jpeg", "webp", "gif", "bmp"]);
function isImageFile(file: TFile): boolean { return IMAGE_EXTENSIONS.has(file.extension.toLowerCase()); }
const NOTE_VIEW = ".markdown-preview-view, .markdown-source-view";
type NoteImageContext = { note: TFile; replace: (target: TFile, outputHash: string) => Promise<string | null> };
type ImageMenuContext = { file: TFile; noteImage?: NoteImageContext };

function isMarkdownFileView(view: View): view is MarkdownView {
  return view.getViewType() === "markdown" && "file" in view && view.file instanceof TFile;
}

export default class ImageAnnotatorPlugin extends Plugin {
  preferences: Preferences = { ...defaults };
  savingPaths = new Set<string>();
  private preferenceWrite: Promise<void> = Promise.resolve();
  private readonly imageMenuContexts = new WeakMap<MouseEvent, ImageMenuContext>();
  private readonly augmentedMenus = new WeakSet<Menu>();
  private activeImageContext: ImageMenuContext | null = null;
  private menuIntegrationActive = true;

  async onload(): Promise<void> {
    const data: unknown = await this.loadData();
    this.preferences = preferences((data as { preferences?: unknown } | null)?.preferences);
    this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
      if (!(file instanceof TFile) || !isImageFile(file)) return;
      this.addAnnotateItem(menu, file, this.activeImageContext?.file.path === file.path ? this.activeImageContext.noteImage : undefined);
    }));
    this.registerDomEvent(document, "contextmenu", event => {
      this.activeImageContext = null;
      const image = this.resolveImageElement(event.target);
      if (!image || !image.closest(NOTE_VIEW)) return;
      const view = this.imageView(image);
      const file = this.resolveImageFile(image, view?.file?.path);
      if (!file) return;
      // Live preview can unmount the clicked widget before the menu action runs.
      const note = view?.file;
      const noteImage = view && note ? { note, replace: this.noteImageReplacement(file, note, image, view) } : undefined;
      const context = { file, noteImage };
      this.imageMenuContexts.set(event, context);
      this.activeImageContext = context;
      // Position-only menus can be matched during this event, never by a timer.
      queueMicrotask(() => { if (this.activeImageContext === context) this.activeImageContext = null; });
    }, true);
    this.registerImageMenuIntegration();
    this.registerEvent(this.app.vault.on("rename", (file, oldPath) => {
      if (!(file instanceof TFile) || !isImageFile(file)) return;
      const sidecar = this.app.vault.getAbstractFileByPath(oldPath + SIDECAR);
      if (!(sidecar instanceof TFile)) return;
      const destination = file.path + SIDECAR;
      if (this.app.vault.getAbstractFileByPath(destination)) { new Notice(tr("标注数据未移动：目标位置已有同名文件。", "Annotation data was not moved: destination already exists.")); return; }
      void this.app.vault.rename(sidecar, destination).catch(error => {
        console.error("Image Annotator Plus: could not move annotation data", error);
        new Notice(tr("图片已移动，但标注数据移动失败。", "Image moved, but annotation data could not be moved."));
      });
    }));
    this.addCommand({
      id: "annotate-active-image", name: tr("标注当前图片", "Annotate active image"),
      checkCallback: checking => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !isImageFile(file)) return false;
        if (!checking) this.openAnnotator(file);
        return true;
      }
    });
  }

  remember(value: Preferences): void {
    this.preferences = preferences(value);
    const snapshot = { ...this.preferences };
    this.preferenceWrite = this.preferenceWrite.then(() => this.saveData({ preferences: snapshot })).catch(error => {
      console.error("Image Annotator Plus: could not save preferences", error);
      new Notice(tr("常用样式保存失败", "Could not save style preferences"));
    });
  }

  private imageView(image: HTMLImageElement): MarkdownView | null {
    for (const { view } of this.app.workspace.getLeavesOfType("markdown")) {
      if (isMarkdownFileView(view) && view.containerEl.contains(image)) return view;
    }
    return null;
  }

  private sourceView(note: TFile): MarkdownView | undefined {
    return this.app.workspace.getLeavesOfType("markdown").map(leaf => leaf.view)
      .find((view): view is MarkdownView => isMarkdownFileView(view) && view.file === note && view.getMode() === "source");
  }

  private openAnnotator(file: TFile, noteImage?: NoteImageContext): ImageAnnotatorModal {
    const active = noteImage?.note ?? this.app.workspace.getActiveFile();
    const note = active?.extension === "md" ? active : null;
    const replace = noteImage?.replace ?? (note ? this.noteImageReplacement(file, note) : undefined);
    const modal = new ImageAnnotatorModal(this.app, file, note, this, replace);
    modal.open();
    return modal;
  }

  private noteImageReplacement(file: TFile, note: TFile, image?: HTMLImageElement, view?: MarkdownView): NoteImageContext["replace"] {
    const sourceView = view?.getMode() === "source" ? view : this.sourceView(note);
    const editor = sourceView?.editor;
    const root = image?.closest(NOTE_VIEW);
    const images = Array.from(root?.querySelectorAll<HTMLImageElement>("img") ?? [])
      .filter(item => item.closest(NOTE_VIEW) === root && !item.closest(".markdown-embed") && this.resolveImageFile(item, note.path)?.path === file.path);
    const selection = image ? { index: images.indexOf(image), renderedCount: images.length } : undefined;
    const snapshot = captureEmbed(this.app, note, file, selection, editor)
      .then(value => ({ value, error: null }), (cause: unknown) => ({ value: null, error: cause instanceof Error ? cause : new Error("Could not locate the note image") }));
    return async (target, outputHash) => {
      const saved = await snapshot;
      if (saved.error) throw saved.error;
      if (!saved.value && !selection) return null;
      if (editor && (sourceView?.file !== note || sourceView.getMode() !== "source" || sourceView.editor !== editor)) throw new Error("The note editor is no longer open");
      // Avoid writing around unsaved edits in another pane of the same note.
      const editView = sourceView ?? this.sourceView(note);
      const text = await replaceEmbed(this.app, note, target, saved.value, editView?.editor);
      if (editView) {
        if (editView.file !== note) throw new Error("The note editor changed before saving");
        await editView.save();
      }
      if (image && view?.file === note && view.containerEl.contains(image) && this.resolveImageFile(image, note.path)?.path === file.path) {
        image.setAttribute("data-path", target.path);
        image.src = this.refreshedSource(target, outputHash);
      } else if (!selection) {
        this.refreshMarkdownImages(note, target, outputHash);
      }
      return text;
    };
  }

  async trashOriginal(file: TFile, path: string, expectedHash: string, replaced?: { note: TFile; text: string }): Promise<boolean> {
    const { vault, metadataCache, workspace } = this.app;
    if (vault.getAbstractFileByPath(path) !== file || vault.getAbstractFileByPath(path + SIDECAR)) return false;
    const { mtime, size } = file.stat;
    if (await hash(await vault.readBinary(file)) !== expectedHash) return false;

    const name = file.name.normalize("NFC").toLowerCase();
    const mentionsOriginal = (text: string): boolean => text
      .replace(/(?:%[\da-f]{2})+/gi, encoded => { try { return decodeURIComponent(encoded); } catch { return encoded; } })
      .replace(/\\([!-/:-@[-`{-~])/g, "$1")
      .normalize("NFC").toLowerCase().includes(name);
    const notes = vault.getFiles().filter(candidate => ["md", "canvas", "base"].includes(candidate.extension.toLowerCase()));
    if (replaced && !notes.includes(replaced.note)) return false;
    // The rewritten note's backlink entry can lag its saved contents.
    if (notes.some(note => note !== replaced?.note && metadataCache.resolvedLinks[note.path]?.[path] > 0)) return false;
    for (let i = 0; i < notes.length; i += 16) {
      const referenced = await Promise.all(notes.slice(i, i + 16).map(async note => {
        const text = await vault.read(note);
        return (note === replaced?.note && text !== replaced.text) || mentionsOriginal(text);
      }));
      if (referenced.some(Boolean)) return false;
    }
    for (const { view } of workspace.getLeavesOfType("markdown")) {
      if (isMarkdownFileView(view) && view.getMode() === "source" && mentionsOriginal(view.editor.getValue())) return false;
    }
    if (file.path !== path || vault.getAbstractFileByPath(path) !== file || file.stat.mtime !== mtime || file.stat.size !== size) return false;
    // Automatic cleanup must stay recoverable even when manual deletion is permanent.
    await vault.trash(file, false);
    return true;
  }

  private refreshedSource(file: TFile, outputHash: string): string {
    const resource = this.app.vault.getResourcePath(file);
    return `${resource}${resource.includes("?") ? "&" : "?"}annotator=${outputHash}`;
  }

  refreshMarkdownImages(note: TFile, file: TFile, outputHash: string): void {
    const refreshedSource = this.refreshedSource(file, outputHash);
    for (const leaf of this.app.workspace.getLeavesOfType("markdown")) {
      if (!isMarkdownFileView(leaf.view) || leaf.view.file?.path !== note.path) continue;
      for (const image of Array.from(leaf.view.containerEl.querySelectorAll<HTMLImageElement>("img"))) {
        if (this.resolveImageFile(image, note.path)?.path === file.path) image.src = refreshedSource;
      }
    }
  }

  private addAnnotateItem(menu: Menu, file: TFile, noteImage?: NoteImageContext): void {
    if (!this.menuIntegrationActive || this.augmentedMenus.has(menu)) return;
    menu.addItem(item => item.setTitle(tr("标注图片", "Annotate image")).setIcon("square-dashed").onClick(() => this.openAnnotator(file, noteImage)));
    this.augmentedMenus.add(menu);
  }

  private registerImageMenuIntegration(): void {
    // Obsidian has no public image-menu event in Reading View. Wrap only the
    // public presentation methods, preserving the existing menu and its items.
    const contexts = this.imageMenuContexts;
    const addItem = (menu: Menu, context: ImageMenuContext) => {
      try { this.addAnnotateItem(menu, context.file, context.noteImage); }
      catch (error) { console.error("Image Annotator Plus: could not extend image menu", error); }
    };
    const activeContext = () => this.activeImageContext;
    // Preserve the dynamic Menu receiver when forwarding below.
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Forwarded with the original Menu receiver.
    const originalMouse = Menu.prototype.showAtMouseEvent;
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Forwarded with the original Menu receiver.
    const originalPosition = Menu.prototype.showAtPosition;
    const showAtMouseEvent: typeof originalMouse = function(this: Menu, event: MouseEvent) {
      const context = contexts.get(event);
      if (context) addItem(this, context);
      return originalMouse.call(this, event) as typeof this;
    };
    const showAtPosition: typeof originalPosition = function(this: Menu, position: MenuPositionDef, doc?: Document) {
      const context = activeContext();
      if (context) addItem(this, context);
      return originalPosition.call(this, position, doc) as typeof this;
    };
    Menu.prototype.showAtMouseEvent = showAtMouseEvent;
    Menu.prototype.showAtPosition = showAtPosition;
    this.register(() => {
      this.menuIntegrationActive = false;
      this.activeImageContext = null;
      // Leave later wrappers intact; any retained wrapper becomes a no-op.
      if (Menu.prototype.showAtMouseEvent === showAtMouseEvent) Menu.prototype.showAtMouseEvent = originalMouse;
      if (Menu.prototype.showAtPosition === showAtPosition) Menu.prototype.showAtPosition = originalPosition;
    });
  }

  private isImageElement(value: unknown): value is HTMLImageElement { return Boolean(value && typeof value === "object" && (value as Element).tagName === "IMG"); }
  private resolveImageElement(target: EventTarget | null): HTMLImageElement | null {
    if (!target || typeof target !== "object") return null;
    if (this.isImageElement(target)) return target;
    const wrapper = (target as Element).closest?.(".image-wrapper, .image-embed");
    const image = wrapper?.querySelector(".image-resize-container img, img");
    return this.isImageElement(image) ? image : null;
  }

  private resolveImageFile(image: HTMLImageElement, notePath = this.app.workspace.getActiveFile()?.path ?? ""): TFile | null {
    const wrapper = image.closest(".image-wrapper, .image-embed, .internal-embed");
    const path = image.getAttribute("data-path") ?? image.getAttribute("data-src") ?? wrapper?.getAttribute("data-path") ?? wrapper?.getAttribute("data-src") ?? wrapper?.getAttribute("src");

    if (path) {
      const linked = this.app.metadataCache.getFirstLinkpathDest(path, notePath);
      if (linked && isImageFile(linked)) return linked;
      const direct = this.app.vault.getAbstractFileByPath(normalizePath(path));
      if (direct instanceof TFile && isImageFile(direct)) return direct;
    }
    let src = (image.currentSrc || image.src).split("?")[0].split("#")[0];
    try { src = decodeURIComponent(src); } catch { /* Keep literal source when URI decoding fails. */ }
    const linked = this.app.metadataCache.getFirstLinkpathDest(src.split("/").pop() ?? "", notePath);
    return linked && isImageFile(linked) ? linked : null;
  }
}
