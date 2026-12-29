import { checkImageMenus } from "./menus";
import { installDom, createApp, Menu } from "./obsidian";
import { ImageAnnotatorModal } from "../src/editor";
import Plugin from "../src/main";
import * as storage from "../src/storage";
import * as model from "../src/model";
import { replaceReference } from "../src/embeds";

installDom();
window.notices = [];
window.api = { storage, model, replaceReference };
window.checkImageMenus = checkImageMenus;
window.initialize = async () => {
  window.app = createApp();
  window.plugin = new Plugin(window.app);
  await window.plugin.onload();
  const image = document.createElement("canvas"); image.width = 1200; image.height = 720;
  const ctx = image.getContext("2d"); ctx.fillStyle = "#ffffff"; ctx.fillRect(0, 0, 1200, 720);
  ctx.fillStyle = "#e5e7eb"; ctx.fillRect(0, 0, 1200, 70); ctx.fillStyle = "#171717"; ctx.font = "bold 25px sans-serif"; ctx.fillText("Image Annotator 1.0.2", 32, 44);
  ctx.font = "22px sans-serif"; ctx.fillText("Case 2026-0907", 50, 138); ctx.fillText("Account: 1234 5678", 50, 205);
  ctx.fillStyle = "#d1fae5"; ctx.fillRect(730, 116, 310, 74); ctx.fillStyle = "#166534"; ctx.fillText("Export evidence", 770, 161);
  ctx.fillStyle = "#f1f5f9"; for (let i = 0; i < 5; i++) ctx.fillRect(50, 270 + i * 68, 1080, 44);
  const bytes = await new Promise(resolve => image.toBlob(async blob => resolve(await blob.arrayBuffer())));
  window.source = await window.app.vault.createBinary("sample.png", bytes);
  window.note = await window.app.vault.create("note.md", "First\n![[sample.png|640]]\nSecond\n![[sample.png|320]]\n");
  window.app.activeFile = window.note;
};
window.openEditor = (path = "sample.png", fromNote = false) => {
  window.editor = new ImageAnnotatorModal(window.app, window.app.vault.getAbstractFileByPath(path), fromNote ? window.note : null, window.plugin);
  window.editor.open();
};
window.openImageFromFileMenu = path => {
  const menu = new Menu();
  app.workspace.trigger("file-menu", menu, app.vault.getAbstractFileByPath(path), "file-explorer-context-menu");
  window.editor = menu.items.find(item => item.title === "标注图片").action();
};
window.openImageFromNote = (paths, index, mode = "preview", sourceEditor, detachWidget = false) => {
  const containerEl = document.createElement("div");
  const root = containerEl.createDiv({ cls: mode === "source" ? "markdown-source-view" : "markdown-preview-view" });
  const images = paths.map(path => root.createEl("img", { attr: { "data-path": path, src: app.vault.getResourcePath(app.vault.getAbstractFileByPath(path)) } }));
  const getLeaves = app.workspace.getLeavesOfType;
  app.workspace.getLeavesOfType = () => [{ view: { file: note, containerEl, editor: sourceEditor, getMode: () => mode, getViewType: () => "markdown", save: () => app.vault.modify(note, sourceEditor.getValue()) } }];
  window.restoreLeaves = () => { app.workspace.getLeavesOfType = getLeaves; };
  const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 });
  containerEl.hidden = true;
  document.body.append(containerEl);
  images[index].dispatchEvent(event);
  if (detachWidget) images[index].remove();
  containerEl.remove();
  const menu = new Menu();
  menu.showAtMouseEvent(event);
  window.editor = menu.items.find(item => item.title === "标注图片").action();
  return images;
};
window.initialize();
