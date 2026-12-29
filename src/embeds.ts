import { getFrontMatterInfo, parseLinktext } from "obsidian";
import type { App, Editor, TFile } from "obsidian";
import { fromMarkdown } from "mdast-util-from-markdown";
import { toMarkdown } from "mdast-util-to-markdown";
import type { Root, RootContent } from "mdast";

interface EmbedPosition { start: number; end: number; raw: string }

function liveEmbedPositions(app: App, note: TFile, source: TFile, text: string): EmbedPosition[] {
  const positions: EmbedPosition[] = [];
  const contentStart = getFrontMatterInfo(text).contentStart;
  const matches = (link: string, markdown = false): boolean => {
    const { path } = parseLinktext(link);
    let decoded = path;
    if (markdown) { try { decoded = decodeURIComponent(path); } catch { /* Keep a literal percent sign. */ } }
    return app.metadataCache.getFirstLinkpathDest(decoded, note.path)?.path === source.path;
  };
  const visit = (node: Root | RootContent): void => {
    const start = node.position?.start.offset, end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) {
      const offset = contentStart + start;
      const raw = text.slice(offset, contentStart + end);
      if (node.type === "image" && matches(node.url, true)) positions.push({ start: offset, end: contentStart + end, raw });
      if (node.type === "text") {
        // CommonMark leaves Obsidian's wiki embeds in plain text nodes.
        for (const match of raw.matchAll(/!\[\[([^\]\r\n]+)\]\]/g)) {
          const start = offset + match.index;
          const slashes = text.slice(offset, start).match(/\\+$/)?.[0].length ?? 0;
          const link = match[1].split("|", 1)[0].replace(/\\$/, "").trim();
          if (slashes % 2 === 0 && matches(link)) positions.push({ start, end: start + match[0].length, raw: match[0] });
        }
      }
    }
    if ("children" in node) for (const child of node.children) visit(child);
  };
  visit(fromMarkdown(text.slice(contentStart)));
  return positions;
}

export async function captureEmbed(app: App, note: TFile, source: TFile, selection?: { index: number; renderedCount: number }, editor?: Editor): Promise<{ position: EmbedPosition; text: string } | null> {
  const text = editor?.getValue() ?? await app.vault.read(note);
  const cached = editor ? [] : (app.metadataCache.getFileCache(note)?.embeds ?? [])
    .filter(embed => app.metadataCache.getFirstLinkpathDest(parseLinktext(embed.link).path, note.path)?.path === source.path)
    .map(embed => ({ start: embed.position.start.offset, end: embed.position.end.offset, raw: embed.original }));
  const positions = liveEmbedPositions(app, note, source, text);
  if (!selection) {
    if (positions.length > 1 || cached.length > 1) throw new Error("The note has more than one occurrence of this image");
    if (positions.length === 0 && cached.length) throw new Error("The note image position could not be verified");
    return positions[0] ? { position: positions[0], text } : null;
  }
  const { index, renderedCount } = selection;
  if (index < 0) return null;
  const verified = cached.length > 0 && cached.every(({ start, end, raw }) => text.slice(start, end) === raw) ? cached : positions;
  if (verified.length !== renderedCount || !verified[index]) return null;
  return { position: verified[index], text };
}

export function replaceReference(raw: string, link: string): string {
  if (raw.startsWith("![[") && raw.endsWith("]]")) {
    const pipe = raw.indexOf("|");
    return `![[${link}${pipe >= 0 ? raw.slice(pipe, -2) : ""}]]`;
  }
  const tree = fromMarkdown(raw);
  const paragraph = tree.children[0];
  const node = paragraph?.type === "paragraph" && paragraph.children.length === 1 ? paragraph.children[0] : null;
  if (node?.type !== "image") throw new Error("Unsupported image reference");
  return toMarkdown({ ...node, url: link.split("/").map(encodeURIComponent).join("/") }).trimEnd();
}

export async function replaceEmbed(app: App, note: TFile, target: TFile, snapshot: Awaited<ReturnType<typeof captureEmbed>>, editor?: Editor): Promise<string> {
  if (!snapshot) throw new Error("Could not identify the selected image reference");
  const { position: { start, end, raw }, text } = snapshot;
  const link = app.metadataCache.fileToLinktext(target, note.path, true);
  const replacement = replaceReference(raw, link);
  const updated = text.slice(0, start) + replacement + text.slice(end);
  const check = (current: string): void => {
    if (current !== text) throw new Error("Note changed while annotating");
  };
  if (editor) {
    check(editor.getValue());
    editor.replaceRange(replacement, editor.offsetToPos(start), editor.offsetToPos(end));
  } else {
    await app.vault.process(note, current => {
      check(current);
      return updated;
    });
  }
  return updated;
}
