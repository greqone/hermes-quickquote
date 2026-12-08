// src/plugin.tsx
import {
  COMPOSER_AREAS,
  icons as icons3,
  KEYBINDS_AREA,
  PALETTE_AREA
} from "@hermes/plugin-sdk";

// src/actions.ts
import { haptic, writeClipboardText } from "@hermes/plugin-sdk";

// src/composer-bridge.ts
import { host } from "@hermes/plugin-sdk";

// src/format.ts
var DEFAULT_MAX_QUOTE_CHARS = 4e3;
var PREVIEW_MAX_CHARS = 110;
function safeTruncate(input, maxChars) {
  if (maxChars <= 0 || input.length <= maxChars) {
    return { text: input, truncated: false };
  }
  let cut = Math.max(1, maxChars - 1);
  const lastCode = input.charCodeAt(cut - 1);
  if (lastCode >= 55296 && lastCode <= 56319) {
    cut -= 1;
  }
  const head = input.slice(0, cut).trimEnd();
  return {
    text: `${head}\u2026`,
    truncated: true
  };
}
function normalizeQuotedText(raw, maxChars = DEFAULT_MAX_QUOTE_CHARS, preserveTrailingWhitespace = false) {
  const unified = raw.replace(/\r\n?/g, "\n");
  const rawLines = unified.split("\n");
  let start = 0;
  while (start < rawLines.length && (rawLines[start] ?? "").trim() === "") {
    start += 1;
  }
  let end = rawLines.length - 1;
  while (end >= start && (rawLines[end] ?? "").trim() === "") {
    end -= 1;
  }
  if (start > end) {
    return { text: "", truncated: false };
  }
  const sliced = rawLines.slice(start, end + 1);
  let sharedPrefix = null;
  for (const line of sliced) {
    if (line.trim().length === 0) continue;
    const match = line.match(/^[ \t]*/);
    const prefix = match ? match[0] : "";
    if (sharedPrefix === null) {
      sharedPrefix = prefix;
    } else {
      let i = 0;
      const limit = Math.min(sharedPrefix.length, prefix.length);
      while (i < limit && sharedPrefix[i] === prefix[i]) {
        i += 1;
      }
      sharedPrefix = sharedPrefix.slice(0, i);
    }
    if (sharedPrefix.length === 0) break;
  }
  const prefixLen = sharedPrefix?.length ?? 0;
  const dedented = prefixLen > 0 ? sliced.map((line) => line.trim().length === 0 ? "" : line.slice(prefixLen)) : sliced;
  const cleaned = dedented.map((line) => preserveTrailingWhitespace ? line : line.replace(/[ \t]+$/g, "")).join("\n");
  return safeTruncate(cleaned, maxChars);
}
function safeFenceFor(code) {
  const runs = code.match(/`+/g);
  let longest = 2;
  if (runs) {
    for (const run of runs) {
      if (run.length > longest) longest = run.length;
    }
  }
  return "`".repeat(longest + 1);
}
function sanitizeLanguage(lang) {
  if (!lang) return "";
  return lang.replace(/[^a-zA-Z0-9_+#.-]/g, "").slice(0, 32);
}
function prefixBlockquote(body) {
  return body.split("\n").map((line) => line.length === 0 ? ">" : `> ${line}`).join("\n");
}
function formatQuoteBlock(raw, opts) {
  const { text } = normalizeQuotedText(raw, opts.maxChars ?? DEFAULT_MAX_QUOTE_CHARS, Boolean(opts.isCode));
  if (!text) return "";
  const shouldFence = Boolean(opts.isCode && (opts.wrapCodeBlocks ?? true));
  const lang = shouldFence ? sanitizeLanguage(opts.codeLanguage) : "";
  const fence = shouldFence ? safeFenceFor(text) : "";
  const payload = shouldFence ? `${fence}${lang}
${text}
${fence}` : text;
  switch (opts.style) {
    case "xml": {
      const safeBody = payload.replace(/<\/quote>/gi, "&lt;/quote&gt;");
      return `<quote>
${safeBody}
</quote>`;
    }
    case "labeled": {
      return `> Quote:
${prefixBlockquote(payload)}`;
    }
    case "markdown":
    default: {
      return prefixBlockquote(payload);
    }
  }
}
function composeDraftParts(existingDraft, quoteBlock) {
  const block = quoteBlock.trim();
  if (!block) return { prefix: existingDraft, draft: existingDraft };
  if (existingDraft.trim().length === 0) {
    return { prefix: "", draft: `${block}

` };
  }
  const trimmedEnd = existingDraft.replace(/[ \t]+$/g, "");
  const sep = trimmedEnd.endsWith("\n\n") ? "" : trimmedEnd.endsWith("\n") ? "\n" : "\n\n";
  const prefix = `${trimmedEnd}${sep}`;
  return { prefix, draft: `${prefix}${block}

` };
}
function composeDraftWithQuote(existingDraft, quoteBlock) {
  return composeDraftParts(existingDraft, quoteBlock).draft;
}
function diffDrafts(prev, next, suffixFirst = false) {
  if (prev === next) return null;
  const max = Math.min(prev.length, next.length);
  const commonPrefix = (limit) => {
    let p2 = 0;
    while (p2 < limit && prev.charCodeAt(p2) === next.charCodeAt(p2)) p2 += 1;
    return p2;
  };
  const commonSuffix = (limit) => {
    let s2 = 0;
    while (s2 < limit && prev.charCodeAt(prev.length - 1 - s2) === next.charCodeAt(next.length - 1 - s2)) s2 += 1;
    return s2;
  };
  let p;
  let s;
  if (suffixFirst) {
    s = commonSuffix(max);
    p = commonPrefix(max - s);
  } else {
    p = commonPrefix(max);
    s = commonSuffix(max - p);
  }
  return { start: p, oldEnd: prev.length - s, newEnd: next.length - s };
}
function isLineBoundedAt(draft, start, block) {
  const end = start + block.length;
  if (start < 0 || end > draft.length || draft.slice(start, end) !== block) return false;
  return (start === 0 || draft[start - 1] === "\n") && (end === draft.length || draft[end] === "\n");
}
function overlaps(aStart, aLen, bStart, bLen) {
  return aStart < bStart + bLen && bStart < aStart + aLen;
}
function freeOccurrences(draft, block, taken) {
  const hits = [];
  let from = 0;
  for (; ; ) {
    const idx = draft.indexOf(block, from);
    if (idx === -1) break;
    if (isLineBoundedAt(draft, idx, block) && !taken.some((t) => overlaps(idx, block.length, t.start, t.block.length))) {
      hits.push(idx);
    }
    from = idx + 1;
  }
  return hits;
}
function shiftThroughEdit(spans, edit) {
  return spans.map((span) => {
    if (!edit) return span.start;
    if (span.start + span.block.length <= edit.start) return span.start;
    if (span.start >= edit.oldEnd) return span.start + (edit.newEnd - edit.oldEnd);
    return null;
  });
}
var REPLACE_SLACK = 2;
function reanchorKnown(prev, next, spans, claimed, edit, result) {
  spans.forEach((span, i) => {
    if (result[i] !== null) return;
    const othersPrev = spans.filter((_, j) => j !== i);
    const othersNext = [...claimed];
    result.forEach((start, j) => {
      if (j !== i && start !== null) othersNext.push({ start, block: spans[j].block });
    });
    const before = freeOccurrences(prev, span.block, othersPrev).length;
    const after = freeOccurrences(next, span.block, othersNext);
    if (before !== after.length) return;
    const lo = edit.start - span.block.length;
    const hi = edit.newEnd + span.block.length;
    const inWindow = after.filter((idx) => idx >= lo && idx + span.block.length <= hi);
    result[i] = inWindow.length === 1 ? inWindow[0] : null;
  });
}
function reconcileSpans(prev, next, spans, options = {}) {
  const { claimed = [], knownEdit = false, replacedLength = 0, opaque = false } = options;
  const validate = (starts) => starts.map((start, i) => start !== null && isLineBoundedAt(next, start, spans[i].block) ? start : null);
  const primary = diffDrafts(prev, next);
  if (!primary) {
    if (!knownEdit && (opaque || replacedLength > 0)) return spans.map(() => null);
    return validate(spans.map((span) => span.start));
  }
  if (!knownEdit && opaque) return spans.map(() => null);
  if (knownEdit) {
    const result = shiftThroughEdit(spans, primary);
    reanchorKnown(prev, next, spans, claimed, primary, result);
    return validate(result);
  }
  const alternate = diffDrafts(prev, next, true);
  const viaPrefix = shiftThroughEdit(spans, primary);
  const viaSuffix = shiftThroughEdit(spans, alternate);
  const agreed = viaPrefix.map((start, i) => start === viaSuffix[i] ? start : null);
  if (replacedLength > 0) {
    const lo = Math.min(primary.start, alternate.start) - replacedLength - REPLACE_SLACK;
    const hi = Math.max(primary.oldEnd, alternate.oldEnd) + replacedLength + REPLACE_SLACK;
    spans.forEach((span, i) => {
      if (overlaps(span.start, span.block.length, lo, hi - lo)) agreed[i] = null;
    });
  }
  return validate(agreed);
}
function removeSpanWithEdit(draft, start, length) {
  const before = draft.slice(0, start);
  const after = draft.slice(start + length);
  const beforeClean = before.trim() === "" ? "" : before.replace(/\n\s*$/, "");
  const afterClean = after.trim() === "" ? "" : after.replace(/^\s*\n/, "");
  let joiner;
  if (!beforeClean) {
    joiner = "";
  } else if (!afterClean) {
    const lastLine = beforeClean.slice(beforeClean.lastIndexOf("\n") + 1);
    const endsOnQuote = lastLine.trimStart().startsWith(">") || lastLine.trimEnd().endsWith("</quote>");
    joiner = endsOnQuote ? "\n\n" : "";
  } else {
    joiner = "\n\n";
  }
  const editStart = beforeClean.length;
  const oldEnd = draft.length - afterClean.length;
  return {
    text: `${beforeClean}${joiner}${afterClean}`,
    edit: { start: editStart, oldEnd, newEnd: editStart + joiner.length }
  };
}
function removeSpan(draft, start, length) {
  return removeSpanWithEdit(draft, start, length).text;
}
var DESKTOP_REFERENCE_TOKEN = /@(file|folder|url|image|tool|line|terminal|session):(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)/g;
var DESKTOP_TERMINAL_REF_TOKEN = /@terminal:(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)/g;
function isFencedRefValue(raw) {
  if (raw.length < 2) return false;
  const head = raw[0];
  return (head === "`" || head === '"' || head === "'") && raw[raw.length - 1] === head;
}
function hasTerminalSelectionDirective(text) {
  DESKTOP_TERMINAL_REF_TOKEN.lastIndex = 0;
  for (const match of text.matchAll(DESKTOP_TERMINAL_REF_TOKEN)) {
    const raw = match[1] ?? "";
    const value = (isFencedRefValue(raw) ? raw.slice(1, -1) : raw).replace(/[,.;!?]+$/, "").trim();
    if (value.length > 0) return true;
  }
  return false;
}
function fenceRefStem(stem) {
  if (stem.length === 0) return null;
  if (!stem.includes("`")) return `\`${stem}\``;
  if (!stem.includes('"')) return `"${stem}"`;
  if (!stem.includes("'")) return `'${stem}'`;
  return null;
}
function preserveBareRefPunctuation(text) {
  let lossless = true;
  const edits = [];
  const next = text.replace(DESKTOP_REFERENCE_TOKEN, (match, kind, raw, offset) => {
    if (isFencedRefValue(raw)) return match;
    const trailing = raw.match(/^(.*?)([,.;!?]+)$/);
    if (!trailing) return match;
    const stem = trailing[1];
    const punct = trailing[2];
    if (raw === "..") {
      const replacement2 = `@${kind}:\`..\``;
      edits.push({ start: offset, oldEnd: offset + match.length, newEnd: offset + replacement2.length });
      return replacement2;
    }
    const fenced = fenceRefStem(stem);
    if (!fenced) {
      lossless = false;
      return match;
    }
    const replacement = `@${kind}:${fenced}${punct}`;
    edits.push({ start: offset, oldEnd: offset + match.length, newEnd: offset + replacement.length });
    return replacement;
  });
  return { text: next, lossless, edits };
}
function predictDesktopHydration(text) {
  const edits = [];
  const next = text.replace(DESKTOP_REFERENCE_TOKEN, (match, kind, raw, offset) => {
    const value = isFencedRefValue(raw) ? raw.slice(1, -1) : raw.replace(/[,.;!?]+$/, "");
    const quoted = value.length === 0 ? "``" : fenceRefStem(value) ?? value;
    const replacement = `@${kind}:${quoted}`;
    if (replacement === match) return match;
    edits.push({ start: offset, oldEnd: offset + match.length, newEnd: offset + replacement.length });
    return replacement;
  });
  return { text: next, edits };
}
function shiftSpansThroughEdits(spans, edits) {
  if (edits.length === 0) return spans.map((s) => s.start);
  return spans.map((span) => {
    const spanEnd = span.start + span.block.length;
    let delta = 0;
    for (const edit of edits) {
      if (edit.oldEnd <= span.start) {
        delta += edit.newEnd - edit.oldEnd;
      } else if (edit.start >= spanEnd) {
        break;
      } else {
        return null;
      }
    }
    return span.start + delta;
  });
}
function mapSpansThroughKnownRewrite(before, after, spans, options = {}) {
  const { claimed = [], prefixOnly = false } = options;
  const pre = preserveBareRefPunctuation(before);
  const hyd = predictDesktopHydration(pre.text);
  if (prefixOnly) {
    const prefix = hyd.text.trim().length === 0 ? "" : hyd.text.replace(/[ \t]+$/g, "").replace(/\n+$/, "");
    if (!after.startsWith(prefix)) return null;
    if (prefix.length > 0 && after.length > prefix.length && after[prefix.length] !== "\n") {
      return null;
    }
  } else if (after !== hyd.text) {
    return null;
  }
  const afterPre = shiftSpansThroughEdits(spans, pre.edits);
  const used = claimed.map((c) => [c.start, c.start + c.block.length]);
  const overlapsUsed = (start, end) => used.some(([a, b]) => start < b && end > a);
  return spans.map((span, i) => {
    const midStart = afterPre[i];
    if (midStart === null || midStart === void 0) return null;
    const [finalStart] = shiftSpansThroughEdits([{ start: midStart, block: span.block }], hyd.edits);
    if (finalStart === null || finalStart === void 0) return null;
    const finalEnd = finalStart + span.block.length;
    if (finalStart < 0 || finalEnd > after.length) return null;
    if (after.slice(finalStart, finalEnd) !== span.block) return null;
    if (!isLineBoundedAt(after, finalStart, span.block)) return null;
    if (overlapsUsed(finalStart, finalEnd)) return null;
    used.push([finalStart, finalEnd]);
    return finalStart;
  });
}
function canonicalReferences(text) {
  return text.replace(DESKTOP_REFERENCE_TOKEN, (_match, kind, raw) => {
    return `@${kind}:${isFencedRefValue(raw) ? raw.slice(1, -1) : raw.replace(/[,.;!?]+$/, "")}`;
  });
}
function locateAppendedBlock(readback, block) {
  const trimmed = readback.replace(/\s+$/, "");
  const lineCount = block.split("\n").length;
  const lines = trimmed.split("\n");
  if (lines.length < lineCount) return null;
  const candidate = lines.slice(-lineCount).join("\n");
  const preserved = preserveBareRefPunctuation(block).text;
  const canonCandidate = canonicalReferences(candidate);
  if (candidate !== block && candidate !== preserved && canonCandidate !== canonicalReferences(block) && canonCandidate !== canonicalReferences(preserved)) {
    return null;
  }
  return { start: trimmed.length - candidate.length, block: candidate };
}
function createQuotePreview(raw, maxChars = PREVIEW_MAX_CHARS) {
  const { text } = normalizeQuotedText(raw);
  if (!text) {
    return { singleLine: "", lineCount: 0, charCount: 0, truncated: false };
  }
  const lineCount = text.split("\n").length;
  const collapsed = text.replace(/\s+/g, " ").trim();
  const truncated = safeTruncate(collapsed, maxChars);
  return {
    singleLine: truncated.text,
    lineCount,
    charCount: text.length,
    truncated: truncated.truncated
  };
}

// src/composer-bridge.ts
var sessionQueues = /* @__PURE__ */ new Map();
function enqueueComposerOp(queueKey, task) {
  const prev = sessionQueues.get(queueKey) ?? Promise.resolve();
  let resultPromise;
  const next = prev.catch(() => {
  }).then(task);
  resultPromise = next;
  const cleanup = next.then(
    () => void 0,
    () => void 0
  ).finally(() => {
    if (sessionQueues.get(queueKey) === cleanup) {
      sessionQueues.delete(queueKey);
    }
  });
  sessionQueues.set(queueKey, cleanup);
  return resultPromise;
}
async function readComposerDraft(address) {
  const getDraft = host.composer?.getDraft;
  if (typeof getDraft !== "function") return null;
  try {
    return await getDraft(address);
  } catch {
    return null;
  }
}
async function writeComposerDraft(address, text) {
  const composer = host.composer;
  if (!composer || typeof composer.setDraft !== "function") return null;
  try {
    if (!await composer.setDraft(address, text)) return null;
  } catch {
    return null;
  }
  const readback = await readComposerDraft(address);
  return readback ?? text;
}
function focusComposer(address) {
  try {
    host.composer?.focus?.(address);
  } catch {
  }
}
async function appendQuoteToComposer(address, formattedBlock, onBeforeWrite) {
  const block = formattedBlock.trim();
  if (!block) return null;
  const before = await readComposerDraft(address);
  if (before === null) return null;
  const safeBefore = preserveBareRefPunctuation(before);
  if (!safeBefore.lossless) return null;
  const safeBlock = preserveBareRefPunctuation(block);
  if (!safeBlock.lossless) return null;
  if (hasTerminalSelectionDirective(block) || hasTerminalSelectionDirective(safeBlock.text)) return null;
  onBeforeWrite?.(before);
  const after = await writeComposerDraft(address, composeDraftWithQuote(safeBefore.text, safeBlock.text));
  if (after === null) return null;
  focusComposer(address);
  return { before, after, span: locateAppendedBlock(after, safeBlock.text) };
}

// src/selection.ts
var POPOVER_CLEARANCE_TOP_PX = 64;
var MIN_SELECTION_CHARS = 1;
var CLIP_OVERFLOW_RE = /auto|scroll|hidden|clip/;
function asElement(node) {
  if (!node) return null;
  if (node.nodeType === 1) return node;
  return node.parentElement;
}
function isEditableElement(el) {
  if (!el) return false;
  if (el.closest('input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]')) {
    return true;
  }
  return false;
}
function isInsideQuickQuoteUi(el) {
  return Boolean(el?.closest("[data-quickquote-ui]"));
}
function findMessageRoot(el, scope) {
  if (!el) return null;
  const selector = scope === "all" ? '[data-role="assistant"], [data-role="user"]' : '[data-role="assistant"]';
  const root = el.closest(selector);
  if (!root) return null;
  const roleAttr = root.getAttribute("data-role");
  if (roleAttr !== "assistant" && roleAttr !== "user") return null;
  return { root, role: roleAttr };
}
function resolveEffectiveEndElement(range) {
  if (range.endOffset > 0) {
    if (range.endContainer.nodeType === 1) {
      const child = range.endContainer.childNodes[range.endOffset - 1] ?? range.endContainer;
      return asElement(child);
    }
    return asElement(range.endContainer);
  }
  let cursor = range.endContainer;
  while (cursor && cursor !== range.commonAncestorContainer) {
    if (cursor.previousSibling) {
      let leaf = cursor.previousSibling;
      while (leaf.lastChild) {
        leaf = leaf.lastChild;
      }
      if (leaf === range.startContainer || range.intersectsNode(leaf)) {
        return asElement(leaf);
      }
      return asElement(leaf);
    }
    cursor = cursor.parentNode;
  }
  return asElement(range.endContainer);
}
function resolveEffectiveStartElement(range) {
  if (range.startContainer.nodeType === 1 && range.startOffset < range.startContainer.childNodes.length) {
    return asElement(range.startContainer.childNodes[range.startOffset] ?? range.startContainer);
  }
  return asElement(range.startContainer);
}
function resolveSessionTargetFromElement(el) {
  const surface = el?.closest("[data-chat-surface]");
  if (!surface) {
    return { sessionTarget: null, composerTarget: null };
  }
  const rawTarget = surface.getAttribute("data-composer-target");
  if (!rawTarget) {
    return { sessionTarget: null, composerTarget: null };
  }
  if (rawTarget.startsWith("tile:")) {
    const id = rawTarget.slice("tile:".length).trim();
    return { sessionTarget: id || null, composerTarget: rawTarget };
  }
  return { sessionTarget: null, composerTarget: rawTarget };
}
function detectCodeContext(range) {
  const startEl = resolveEffectiveStartElement(range);
  const endEl = resolveEffectiveEndElement(range);
  const startPre = startEl?.closest("pre") ?? null;
  const endPre = endEl?.closest("pre") ?? null;
  if (!startPre || startPre !== endPre) {
    return { isCode: false, codeLanguage: null };
  }
  const codeEl = startEl?.closest("code") ?? startPre.querySelector("code");
  const candidates = [codeEl, startPre, startPre.parentElement];
  for (const node of candidates) {
    if (!node) continue;
    const dataLang = node.getAttribute("data-language") || node.getAttribute("data-lang");
    if (dataLang && dataLang.trim()) {
      return { isCode: true, codeLanguage: dataLang.trim().toLowerCase() };
    }
    const cls = node.getAttribute("class") ?? "";
    const match = cls.match(/\blanguage-([a-zA-Z0-9_+#.-]+)/);
    if (match?.[1]) {
      return { isCode: true, codeLanguage: match[1].toLowerCase() };
    }
  }
  return { isCode: true, codeLanguage: null };
}
function computeVisibleClipBounds(el, viewport) {
  let left = 0;
  let top = 0;
  let right = viewport.width;
  let bottom = viewport.height;
  if (!el || typeof window === "undefined" || typeof window.getComputedStyle !== "function") {
    return { left, top, right, bottom };
  }
  let cur = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    const style = window.getComputedStyle(cur);
    const clipsX = CLIP_OVERFLOW_RE.test(style.overflowX || style.overflow || "");
    const clipsY = CLIP_OVERFLOW_RE.test(style.overflowY || style.overflow || "");
    if (clipsX || clipsY) {
      const rect = cur.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        if (clipsX) {
          left = Math.max(left, rect.left);
          right = Math.min(right, rect.right);
        }
        if (clipsY) {
          top = Math.max(top, rect.top);
          bottom = Math.min(bottom, rect.bottom);
        }
      }
    }
    cur = cur.parentElement;
  }
  return { left, top, right, bottom };
}
function computeAnchorRect(range, viewport, clipElement) {
  const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 || r.height > 0);
  const primary = rects[0] ?? range.getBoundingClientRect();
  if (!primary || primary.width === 0 && primary.height === 0) {
    return null;
  }
  const clip = computeVisibleClipBounds(clipElement ?? asElement(range.startContainer), viewport);
  if (clip.right <= clip.left || clip.bottom <= clip.top) {
    return null;
  }
  const visibleRect = rects.find(
    (r) => r.bottom > clip.top + 1 && r.top < clip.bottom - 1 && r.right > clip.left + 1 && r.left < clip.right - 1
  );
  if (!visibleRect) {
    if (rects.length > 0) return null;
    const bounds = range.getBoundingClientRect();
    if (bounds.bottom <= clip.top + 1 || bounds.top >= clip.bottom - 1 || bounds.right <= clip.left + 1 || bounds.left >= clip.right - 1) {
      return null;
    }
  }
  const target = visibleRect ?? primary;
  const clampedLeft = Math.max(clip.left + 8, Math.min(clip.right - 8, target.left));
  const clampedRight = Math.max(clampedLeft + 1, Math.min(clip.right - 8, target.right));
  const clampedTop = Math.max(clip.top + 4, Math.min(clip.bottom - 4, target.top));
  const clampedBottom = Math.max(clampedTop + 1, Math.min(clip.bottom - 4, target.bottom));
  const preferredSide = clampedTop < POPOVER_CLEARANCE_TOP_PX ? "bottom" : "top";
  return {
    left: Math.round(clampedLeft),
    top: Math.round(clampedTop),
    width: Math.round(clampedRight - clampedLeft),
    height: Math.round(clampedBottom - clampedTop),
    preferredSide
  };
}
function captureValidSelection(selection, scope, viewport = {
  width: typeof window !== "undefined" ? window.innerWidth : 1280,
  height: typeof window !== "undefined" ? window.innerHeight : 800
}) {
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) {
    return null;
  }
  const rawText = selection.toString();
  if (rawText.trim().length < MIN_SELECTION_CHARS) {
    return null;
  }
  let range;
  try {
    range = selection.getRangeAt(0);
  } catch {
    return null;
  }
  const startEl = resolveEffectiveStartElement(range);
  const endEl = resolveEffectiveEndElement(range);
  const commonEl = asElement(range.commonAncestorContainer);
  if (isEditableElement(startEl) || isEditableElement(endEl) || isEditableElement(commonEl) || isInsideQuickQuoteUi(startEl) || isInsideQuickQuoteUi(endEl)) {
    return null;
  }
  const startMsg = findMessageRoot(startEl, scope);
  const endMsg = findMessageRoot(endEl, scope);
  if (!startMsg || !endMsg || startMsg.root !== endMsg.root) {
    return null;
  }
  const startSurface = startMsg.root.closest("[data-chat-surface]");
  if (!startSurface) {
    return null;
  }
  if (startEl?.closest("button") && endEl?.closest("button") && startEl.closest("button") === endEl.closest("button")) {
    return null;
  }
  const anchor = computeAnchorRect(range, viewport, startMsg.root);
  if (!anchor) {
    return null;
  }
  const { sessionTarget, composerTarget } = resolveSessionTargetFromElement(startMsg.root);
  if (!composerTarget) {
    return null;
  }
  const { isCode, codeLanguage } = detectCodeContext(range);
  const selectionKey = `${composerTarget}|${startMsg.role}|${isCode ? "c" : "p"}|${rawText.length}|${rawText.slice(0, 64)}`;
  const anchorKey = `${anchor.left}:${anchor.top}:${anchor.width}:${anchor.height}:${anchor.preferredSide}`;
  return {
    text: rawText,
    role: startMsg.role,
    sessionTarget,
    composerTarget,
    surfaceId: startSurface.getAttribute("data-composer-surface-id") || null,
    isCode,
    codeLanguage,
    anchor,
    selectionKey,
    anchorKey
  };
}
function composerSurfaceIdOf(el) {
  return el?.closest("[data-composer-owner]")?.getAttribute("data-composer-owner") ?? el?.closest("[data-composer-surface-id]")?.getAttribute("data-composer-surface-id") ?? null;
}
function composerTargetOf(el) {
  return el?.closest("[data-floating-composer-target]")?.getAttribute("data-floating-composer-target") ?? el?.closest("[data-composer-target]")?.getAttribute("data-composer-target") ?? null;
}

// src/state.ts
import { atom, host as host2 } from "@hermes/plugin-sdk";

// src/editor-dom.ts
var EDITOR_SELECTOR = '[contenteditable="true"]';
var MESSAGE_ANCESTOR_SELECTOR = "[data-role], [data-message-id]";
var COMPOSER_ROOT_SELECTOR = "[data-composer-owner], [data-composer-surface-id], [data-composer-target]";
function findComposerEditor(marker) {
  if (!marker || !marker.isConnected) return null;
  const pickUnique = (root) => {
    if (!root) return null;
    const all = Array.from(root.querySelectorAll(EDITOR_SELECTOR)).filter(
      (el) => !el.closest(MESSAGE_ANCESTOR_SELECTOR)
    );
    if (all.length === 1) return all[0];
    if (all.length > 1) {
      const textboxes = all.filter((el) => el.getAttribute("role") === "textbox");
      if (textboxes.length === 1) return textboxes[0];
    }
    return null;
  };
  return pickUnique(marker.closest("form")) ?? pickUnique(marker.closest(COMPOSER_ROOT_SELECTOR));
}
function walkEditorSegments(editor) {
  const out = [];
  let pos = 0;
  const visit = (node, isRoot) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent || "";
      if (text.length > 0) {
        out.push({ node, start: pos, end: pos + text.length, text, kind: "text" });
        pos += text.length;
      }
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node;
    if (el.dataset.refText) {
      const text = el.dataset.refText;
      out.push({ node: el, start: pos, end: pos + text.length, text, kind: "ref" });
      pos += text.length;
      return;
    }
    if (isRoot && el.childNodes.length === 1 && el.firstChild?.nodeName === "BR") {
      return;
    }
    if (el.tagName === "BR") {
      out.push({ node: el, start: pos, end: pos + 1, text: "\n", kind: "br" });
      pos += 1;
      return;
    }
    const beforeLen = pos;
    for (const child of Array.from(node.childNodes)) {
      visit(child, false);
    }
    const block = el.tagName === "DIV" || el.tagName === "P";
    if (block && !isRoot && pos > beforeLen) {
      out.push({ node: el, start: pos, end: pos + 1, text: "\n", kind: "block-break" });
      pos += 1;
    }
  };
  visit(editor, true);
  return out;
}
function captureDomAnchor(editor, draft, start, block) {
  if (!editor || !editor.isConnected || !block) return null;
  const segments = walkEditorSegments(editor);
  if (segments.map((s) => s.text).join("") !== draft) return null;
  const end = start + block.length;
  const owned = segments.filter((s) => s.end > start && s.start < end);
  if (owned.length === 0) return null;
  if (owned[0].start !== start || owned[owned.length - 1].end !== end) return null;
  if (owned.map((s) => s.text).join("") !== block) return null;
  return {
    editor,
    nodes: owned.map((s) => ({ node: s.node, expectedText: s.text, kind: s.kind })),
    invalidated: false
  };
}
function locateAnchorInSegments(anchor, segments) {
  if (anchor.invalidated || anchor.nodes.length === 0) return null;
  const first = anchor.nodes[0];
  const idx0 = segments.findIndex((s) => s.node === first.node && s.kind === first.kind);
  if (idx0 === -1) return null;
  for (let i = 0; i < anchor.nodes.length; i += 1) {
    const seg = segments[idx0 + i];
    const exp = anchor.nodes[i];
    if (!seg || seg.node !== exp.node || seg.kind !== exp.kind || seg.text !== exp.expectedText) {
      return null;
    }
  }
  return {
    start: segments[idx0].start,
    end: segments[idx0 + anchor.nodes.length - 1].end
  };
}
function resolveDomAnchor(anchor, draft, expectedEditor, block) {
  if (anchor.invalidated || !anchor.editor.isConnected) return null;
  if (!expectedEditor || expectedEditor !== anchor.editor) return null;
  const segments = walkEditorSegments(anchor.editor);
  if (segments.map((s) => s.text).join("") !== draft) return null;
  const range = locateAnchorInSegments(anchor, segments);
  if (!range || range.end - range.start !== block.length) return null;
  if (!isLineBoundedAt(draft, range.start, block)) return null;
  return range.start;
}
function offsetInEditor(editor, target, targetOffset) {
  if (target !== editor && !editor.contains(target)) return null;
  let pos = 0;
  let found = null;
  const visit = (node, isRoot) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const len = (node.textContent || "").length;
      if (node === target) {
        found = pos + Math.max(0, Math.min(targetOffset, len));
        return true;
      }
      pos += len;
      return false;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return false;
    const el = node;
    if (el.dataset.refText) {
      const len = el.dataset.refText.length;
      if (node === target) {
        found = targetOffset <= 0 ? pos : pos + len;
        return true;
      }
      if (el.contains(target)) {
        return true;
      }
      pos += len;
      return false;
    }
    if (isRoot && el.childNodes.length === 1 && el.firstChild?.nodeName === "BR") {
      if (node === target || el.contains(target)) {
        found = 0;
        return true;
      }
      return false;
    }
    if (el.tagName === "BR") {
      if (node === target) {
        found = targetOffset <= 0 ? pos : pos + 1;
        return true;
      }
      pos += 1;
      return false;
    }
    const beforeLen = pos;
    const children = el.childNodes;
    for (let i = 0; i < children.length; i += 1) {
      if (node === target && i === targetOffset) {
        found = pos;
        return true;
      }
      if (visit(children[i], false)) return true;
    }
    if (node === target && targetOffset >= children.length) {
      found = pos;
      return true;
    }
    const block = el.tagName === "DIV" || el.tagName === "P";
    if (block && !isRoot && pos > beforeLen) {
      pos += 1;
    }
    return false;
  };
  visit(editor, true);
  return found;
}
function selectionOffsetsInEditor(editor, selection) {
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return [];
  const ranges = [];
  for (let i = 0; i < selection.rangeCount; i += 1) {
    const range = selection.getRangeAt(i);
    if (range.collapsed) continue;
    const start = offsetInEditor(editor, range.startContainer, range.startOffset);
    const end = offsetInEditor(editor, range.endContainer, range.endOffset);
    if (start === null || end === null || end < start) return null;
    if (end > start) ranges.push({ start, end });
  }
  return ranges;
}

// src/state.ts
function surfaceVisible(surface) {
  try {
    return surface.isVisible();
  } catch {
    return false;
  }
}
var DEFAULT_SETTINGS = {
  style: "markdown",
  sources: "assistant",
  showComposerStrip: true,
  wrapCodeBlocks: true,
  maxChars: DEFAULT_MAX_QUOTE_CHARS
};
var STORAGE_KEY = "settings.v1";
var MAX_QUOTES_PER_SESSION = 32;
var MAX_TRACKED_SESSIONS = 24;
var LAST_SELECTION_TTL_MS = 15e3;
var FRESH_SESSION_KEY = "__new__";
var boundStorage = null;
var entryCounter = 0;
var pluginGeneration = 0;
var lastCapturedSnapshot = null;
var mountedSurfaces = /* @__PURE__ */ new Map();
function surfaceTarget(surface) {
  try {
    return surface.getComposerTarget();
  } catch {
    return null;
  }
}
function surfaceIdOf(surface) {
  try {
    return surface.getSurfaceId();
  } catch {
    return null;
  }
}
function surfaceEditorOf(surface) {
  try {
    return surface.getEditor?.() ?? null;
  } catch {
    return null;
  }
}
function findComposerEditorForKey(key) {
  let found = null;
  for (const surface of mountedSurfaces.values()) {
    if (sessionKeyForComposer(surface) !== key) continue;
    if (found) return null;
    found = surface;
  }
  return found ? surfaceEditorOf(found) : null;
}
var trackedAnchors = /* @__PURE__ */ new Map();
function dropAnchors(entries) {
  if (!entries) return;
  for (const entry of entries) {
    trackedAnchors.delete(entry.id);
  }
}
function captureAnchorsForKey(key, draft, entries) {
  const editor = findComposerEditorForKey(key);
  for (const entry of entries) {
    const anchor = captureDomAnchor(editor, draft, entry.start, entry.formattedBlock);
    if (anchor) trackedAnchors.set(entry.id, anchor);
    else trackedAnchors.delete(entry.id);
  }
}
function invalidateEditorAnchors(editor, ranges) {
  let hasOnEditor = false;
  for (const anchor of trackedAnchors.values()) {
    if (anchor.editor === editor && !anchor.invalidated) {
      hasOnEditor = true;
      break;
    }
  }
  if (!hasOnEditor) return;
  if (ranges === "all") {
    for (const anchor of trackedAnchors.values()) {
      if (anchor.editor === editor) anchor.invalidated = true;
    }
    return;
  }
  if (ranges.length === 0) return;
  const segments = walkEditorSegments(editor);
  for (const anchor of trackedAnchors.values()) {
    if (anchor.editor !== editor || anchor.invalidated) continue;
    const span = locateAnchorInSegments(anchor, segments);
    if (!span || ranges.some((r) => r.start < span.end && span.start < r.end)) {
      anchor.invalidated = true;
    }
  }
}
var MAX_EDIT_HINTS = 512;
var editSeq = 0;
var editHints = [];
function noteComposerEdit(hint) {
  editSeq += 1;
  editHints.push({
    seq: editSeq,
    surfaceId: hint.surfaceId ?? null,
    length: Math.max(0, hint.length ?? 0),
    opaque: hint.opaque === true
  });
  if (editHints.length > MAX_EDIT_HINTS) {
    const dropped = editHints.splice(0, editHints.length - MAX_EDIT_HINTS + 1);
    editHints.unshift({ seq: dropped[dropped.length - 1].seq, surfaceId: null, length: 0, opaque: true });
  }
}
function surfaceIdsForKey(key) {
  const ids = /* @__PURE__ */ new Set();
  for (const surface of mountedSurfaces.values()) {
    if (sessionKeyForComposer(surface) !== key) continue;
    const id = surfaceIdOf(surface);
    if (id) ids.add(id);
  }
  return ids;
}
function currentEditSeq() {
  return editSeq;
}
function editsSince(key, sinceSeq) {
  const own = surfaceIdsForKey(key);
  const applicable = editHints.filter((h) => h.seq > sinceSeq && (h.surfaceId === null || own.has(h.surfaceId)));
  const hasOpaque = applicable.some((h) => h.opaque);
  return {
    hasHints: applicable.length > 0,
    hasOpaque,
    replacedLength: hasOpaque ? 0 : applicable.reduce((sum, h) => sum + h.length, 0)
  };
}
function pruneEditHints() {
  if (trackedSeqs.size === 0) {
    editHints = [];
    return;
  }
  const oldest = Math.min(...trackedSeqs.values());
  editHints = editHints.filter((h) => h.seq > oldest);
}
var trackedDrafts = /* @__PURE__ */ new Map();
var trackedSeqs = /* @__PURE__ */ new Map();
function setTrackedDraft(key, draft, seq) {
  trackedDrafts.set(key, draft);
  trackedSeqs.set(key, seq);
}
function forgetTrackedDraft(key) {
  trackedDrafts.delete(key);
  trackedSeqs.delete(key);
}
var $settings = atom({ ...DEFAULT_SETTINGS });
var $activeSelection = atom(null);
var $quotesBySession = atom({});
var $popoverHostToken = atom(null);
var $surfaceRevision = atom(0);
function getPluginGeneration() {
  return pluginGeneration;
}
function bumpPluginGeneration() {
  pluginGeneration += 1;
  return pluginGeneration;
}
function rememberCapturedSelection(selection) {
  if (selection) {
    lastCapturedSnapshot = { selection, capturedAt: Date.now() };
  }
}
function clearRememberedSelection() {
  lastCapturedSnapshot = null;
}
function getRecentCapturedSelection(now = Date.now()) {
  if (!lastCapturedSnapshot) return null;
  if (now - lastCapturedSnapshot.capturedAt > LAST_SELECTION_TTL_MS) {
    lastCapturedSnapshot = null;
    return null;
  }
  return lastCapturedSnapshot.selection;
}
function reelectPopoverHost() {
  const activeSel = $activeSelection.get();
  const surfaces = Array.from(mountedSurfaces.values());
  if (surfaces.length === 0) {
    if ($popoverHostToken.get() !== null) {
      $popoverHostToken.set(null);
    }
    return;
  }
  const matchingVisible = activeSel?.composerTarget ? surfaces.find((s) => surfaceTarget(s) === activeSel.composerTarget && surfaceVisible(s)) : void 0;
  const current = $popoverHostToken.get();
  const currentSurface = current ? mountedSurfaces.get(current) : void 0;
  if (matchingVisible) {
    if (current !== matchingVisible.token) {
      $popoverHostToken.set(matchingVisible.token);
    }
    return;
  }
  if (currentSurface && surfaceVisible(currentSurface)) {
    return;
  }
  const anyVisible = surfaces.find(surfaceVisible);
  const chosen = anyVisible ?? surfaces[0];
  if (chosen && chosen.token !== current) {
    $popoverHostToken.set(chosen.token);
  }
}
function registerComposerSurface(surface) {
  const previous = mountedSurfaces.get(surface.token);
  if (previous && surfaceSessionId(previous) !== surfaceSessionId(surface)) {
    clearRememberedSelection();
  }
  mountedSurfaces.set(surface.token, surface);
  $surfaceRevision.set($surfaceRevision.get() + 1);
  reelectPopoverHost();
}
function unregisterComposerSurface(token) {
  mountedSurfaces.delete(token);
  $surfaceRevision.set($surfaceRevision.get() + 1);
  reelectPopoverHost();
}
function surfaceSessionId(surface) {
  return surface.storedSessionId ?? surface.sessionId;
}
function ensurePopoverHostForSelection() {
  reelectPopoverHost();
}
function hasAnyTrackedQuotes() {
  const map = $quotesBySession.get();
  for (const key in map) {
    if ((map[key]?.length ?? 0) > 0) return true;
  }
  return false;
}
function sanitizeSettings(raw) {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_SETTINGS };
  }
  const obj = raw;
  const style = obj.style === "markdown" || obj.style === "labeled" || obj.style === "xml" ? obj.style : DEFAULT_SETTINGS.style;
  const sources = obj.sources === "assistant" || obj.sources === "all" ? obj.sources : DEFAULT_SETTINGS.sources;
  const showComposerStrip = typeof obj.showComposerStrip === "boolean" ? obj.showComposerStrip : DEFAULT_SETTINGS.showComposerStrip;
  const wrapCodeBlocks = typeof obj.wrapCodeBlocks === "boolean" ? obj.wrapCodeBlocks : DEFAULT_SETTINGS.wrapCodeBlocks;
  const maxChars = typeof obj.maxChars === "number" && Number.isFinite(obj.maxChars) && obj.maxChars >= 200 && obj.maxChars <= 2e4 ? Math.round(obj.maxChars) : DEFAULT_SETTINGS.maxChars;
  return { style, sources, showComposerStrip, wrapCodeBlocks, maxChars };
}
function initStorage(storage) {
  boundStorage = storage;
  try {
    const saved = storage.get(STORAGE_KEY, null);
    $settings.set(sanitizeSettings(saved));
  } catch {
    $settings.set({ ...DEFAULT_SETTINGS });
  }
}
function updateSettings(patch) {
  const next = sanitizeSettings({ ...$settings.get(), ...patch });
  $settings.set(next);
  try {
    boundStorage?.set(STORAGE_KEY, next);
  } catch {
  }
  return next;
}
function normalizeSessionKey(sessionId) {
  const trimmed = typeof sessionId === "string" ? sessionId.trim() : "";
  return trimmed.length > 0 && trimmed !== "new" ? trimmed : FRESH_SESSION_KEY;
}
function composerAddressFromStripKey(stripKey) {
  return stripKey === FRESH_SESSION_KEY ? "new" : stripKey;
}
function sessionKeyForComposer(info) {
  return normalizeSessionKey(info.storedSessionId ?? info.sessionId);
}
function composerAddressForComposer(info) {
  const id = info.storedSessionId ?? info.sessionId;
  return id && id.trim().length > 0 ? id : "new";
}
function hasDuplicateMountedSession(id) {
  let count = 0;
  for (const surface of mountedSurfaces.values()) {
    const surfaceId = surface.storedSessionId ?? surface.sessionId;
    if (surfaceId === id) {
      count += 1;
      if (count > 1) return true;
    }
  }
  return false;
}
function isStripKeyAmbiguous(stripKey) {
  return stripKey !== FRESH_SESSION_KEY && hasDuplicateMountedSession(stripKey);
}
function resolveDestinationForSelection(selection) {
  if (selection.sessionTarget) {
    const id2 = selection.sessionTarget;
    return {
      stripKey: normalizeSessionKey(id2),
      composerAddress: id2,
      ambiguous: hasDuplicateMountedSession(id2)
    };
  }
  const target = selection.composerTarget;
  if (!target) return null;
  const all = Array.from(mountedSurfaces.values());
  const bySurface = selection.surfaceId ? all.filter((s) => surfaceIdOf(s) === selection.surfaceId) : [];
  const candidates = bySurface.length > 0 ? bySurface : all.filter((s) => surfaceTarget(s) === target);
  const visible = candidates.filter(surfaceVisible);
  const surface = visible.length === 1 ? visible[0] : candidates.length === 1 ? candidates[0] : void 0;
  if (!surface) return null;
  const id = surfaceSessionId(surface);
  if (!id) {
    return { stripKey: FRESH_SESSION_KEY, composerAddress: "new", ambiguous: false };
  }
  return {
    stripKey: normalizeSessionKey(id),
    composerAddress: id,
    ambiguous: hasDuplicateMountedSession(id)
  };
}
function bindSelectionOwner(selection) {
  if (!selection) return null;
  const dest = resolveDestinationForSelection(selection);
  if (!dest) return null;
  return { ...selection, ownerKey: dest.stripKey, selectionKey: `${selection.selectionKey}|${dest.stripKey}` };
}
function resolveFocusedDestination() {
  const focusedStored = host2.state?.focusedStoredSessionId?.get?.() ?? null;
  if (focusedStored) {
    return {
      stripKey: normalizeSessionKey(focusedStored),
      composerAddress: focusedStored,
      ambiguous: hasDuplicateMountedSession(focusedStored)
    };
  }
  const focusedRuntime = host2.state?.focusedSessionId?.get?.() ?? null;
  if (focusedRuntime) {
    return {
      stripKey: normalizeSessionKey(focusedRuntime),
      composerAddress: focusedRuntime,
      ambiguous: hasDuplicateMountedSession(focusedRuntime)
    };
  }
  const activeRuntime = host2.state?.activeSessionId?.get?.() ?? null;
  if (activeRuntime) {
    return {
      stripKey: normalizeSessionKey(activeRuntime),
      composerAddress: activeRuntime,
      ambiguous: hasDuplicateMountedSession(activeRuntime)
    };
  }
  return {
    stripKey: FRESH_SESSION_KEY,
    composerAddress: "new",
    ambiguous: false
  };
}
function keyOf(stripKeyOrSessionId) {
  return stripKeyOrSessionId === FRESH_SESSION_KEY ? FRESH_SESSION_KEY : normalizeSessionKey(stripKeyOrSessionId);
}
function setSessionEntries(key, list) {
  const currentMap = $quotesBySession.get();
  const prevList = currentMap[key];
  if (prevList && prevList.length > 0) {
    const kept = new Set(list.map((e) => e.id));
    for (const entry of prevList) {
      if (!kept.has(entry.id)) trackedAnchors.delete(entry.id);
    }
  }
  const nextMap = { ...currentMap };
  if (list.length === 0) {
    delete nextMap[key];
    forgetTrackedDraft(key);
  } else {
    nextMap[key] = list;
  }
  $quotesBySession.set(nextMap);
}
function followDraft(key, draft, seq, options = {}) {
  const { claimed = [], knownEdit = false } = options;
  const list = $quotesBySession.get()[key] ?? [];
  const prev = trackedDrafts.get(key);
  const prevSeq = trackedSeqs.get(key) ?? 0;
  if (list.length === 0 || prev === void 0) {
    setTrackedDraft(key, draft, seq);
    return list;
  }
  let starts;
  if (knownEdit) {
    const spans = list.map((entry) => ({ start: entry.start, block: entry.formattedBlock }));
    const exact = mapSpansThroughKnownRewrite(prev, draft, spans, {
      claimed,
      prefixOnly: claimed.length > 0
    });
    starts = exact ?? reconcileSpans(prev, draft, spans, { claimed, knownEdit: true });
  } else {
    starts = new Array(list.length).fill(null);
    const expectedEditor = findComposerEditorForKey(key);
    const unanchoredIndices = [];
    list.forEach((entry, i) => {
      const anchor = trackedAnchors.get(entry.id);
      if (anchor) {
        starts[i] = resolveDomAnchor(anchor, draft, expectedEditor, entry.formattedBlock);
      } else {
        unanchoredIndices.push(i);
      }
    });
    if (unanchoredIndices.length > 0) {
      const edits = editsSince(key, prevSeq);
      const opaque = edits.hasOpaque || prev !== draft && !edits.hasHints;
      const fallbackStarts = reconcileSpans(
        prev,
        draft,
        unanchoredIndices.map((idx) => {
          const entry = list[idx];
          return { start: entry.start, block: entry.formattedBlock };
        }),
        { replacedLength: edits.replacedLength, opaque }
      );
      unanchoredIndices.forEach((idx, j) => {
        starts[idx] = fallbackStarts[j] ?? null;
      });
    }
  }
  const next = [];
  list.forEach((entry, i) => {
    const start = starts[i];
    if (start === null || start === void 0) return;
    next.push(start === entry.start ? entry : { ...entry, start });
  });
  setTrackedDraft(key, draft, seq);
  const changed = next.length !== list.length || next.some((entry, i) => entry !== list[i]);
  if (changed) setSessionEntries(key, next);
  pruneEditHints();
  return next;
}
function recordQuoteForSession(stripKeyOrSessionId, payload) {
  const key = keyOf(stripKeyOrSessionId);
  if (!payload.beforeSynced) {
    followDraft(key, payload.before, payload.seq);
  }
  const existing = followDraft(key, payload.after, payload.seq, { claimed: [payload.span], knownEdit: true });
  const preview = createQuotePreview(payload.rawText);
  entryCounter += 1;
  const entry = {
    id: `qq-${Date.now()}-${entryCounter}`,
    rawText: payload.rawText,
    formattedBlock: payload.span.block,
    preview: preview.singleLine,
    lineCount: preview.lineCount,
    isCode: payload.isCode,
    codeLanguage: payload.codeLanguage,
    createdAt: Date.now(),
    start: payload.span.start
  };
  const combined = [...existing, entry];
  const evicted = combined.length > MAX_QUOTES_PER_SESSION ? combined.slice(0, combined.length - MAX_QUOTES_PER_SESSION) : [];
  const finalList = combined.slice(-MAX_QUOTES_PER_SESSION);
  dropAnchors(evicted);
  const currentMap = $quotesBySession.get();
  const nextMap = {
    ...currentMap,
    [key]: finalList
  };
  setTrackedDraft(key, payload.after, payload.seq);
  const keys = Object.keys(nextMap);
  if (keys.length > MAX_TRACKED_SESSIONS) {
    const oldestKey = keys.find((k) => k !== key);
    if (oldestKey) {
      dropAnchors(nextMap[oldestKey]);
      delete nextMap[oldestKey];
      forgetTrackedDraft(oldestKey);
    }
  }
  $quotesBySession.set(nextMap);
  captureAnchorsForKey(key, payload.after, finalList);
  return entry;
}
function clearSessionQuotes(stripKeyOrSessionId) {
  const key = keyOf(stripKeyOrSessionId);
  forgetTrackedDraft(key);
  if (!(key in $quotesBySession.get())) return;
  setSessionEntries(key, []);
}
function syncTrackedQuotes(stripKeyOrSessionId, liveDraft, seq) {
  const key = keyOf(stripKeyOrSessionId);
  const list = $quotesBySession.get()[key];
  if (!list || list.length === 0) return [];
  if (liveDraft.trim().length === 0) {
    clearSessionQuotes(key);
    return [];
  }
  return followDraft(key, liveDraft, seq);
}
function commitTrackedDraft(stripKeyOrSessionId, edited, survivors, painted, seq) {
  const key = keyOf(stripKeyOrSessionId);
  setSessionEntries(key, survivors);
  if (survivors.length === 0) return;
  setTrackedDraft(key, edited, seq);
  const finalList = followDraft(key, painted, seq, { knownEdit: true });
  captureAnchorsForKey(key, painted, finalList);
}
function resetAllState() {
  bumpPluginGeneration();
  boundStorage = null;
  lastCapturedSnapshot = null;
  mountedSurfaces.clear();
  trackedAnchors.clear();
  trackedDrafts.clear();
  trackedSeqs.clear();
  editHints = [];
  editSeq = 0;
  $activeSelection.set(null);
  $quotesBySession.set({});
  $popoverHostToken.set(null);
  $settings.set({ ...DEFAULT_SETTINGS });
}

// src/actions.ts
function resolveActionSelection(explicit) {
  if (explicit) return explicit;
  const active = $activeSelection.get();
  if (active) return active;
  if (typeof window !== "undefined") {
    const live = bindSelectionOwner(captureValidSelection(window.getSelection(), $settings.get().sources));
    if (live) return live;
  }
  return getRecentCapturedSelection();
}
function quotableDestination(selection) {
  if (!selection.ownerKey) return null;
  const dest = resolveDestinationForSelection(selection);
  if (!dest || dest.ambiguous || dest.stripKey !== selection.ownerKey) return null;
  return dest;
}
async function quoteSelection(explicit) {
  const gen = getPluginGeneration();
  const settings = $settings.get();
  const selection = resolveActionSelection(explicit);
  if (!selection) {
    return false;
  }
  const formattedBlock = formatQuoteBlock(selection.text, {
    style: settings.style,
    isCode: selection.isCode,
    codeLanguage: selection.codeLanguage,
    wrapCodeBlocks: settings.wrapCodeBlocks,
    maxChars: settings.maxChars
  });
  if (!formattedBlock) {
    return false;
  }
  if (!quotableDestination(selection)) {
    return false;
  }
  const ownerKey = selection.ownerKey;
  return enqueueComposerOp(ownerKey, async () => {
    if (gen !== getPluginGeneration()) {
      return false;
    }
    const dest = quotableDestination(selection);
    if (!dest) {
      return false;
    }
    const seq = currentEditSeq();
    const result = await appendQuoteToComposer(dest.composerAddress, formattedBlock, (before) => {
      if (gen === getPluginGeneration()) {
        syncTrackedQuotes(dest.stripKey, before, seq);
      }
    });
    if (!result || gen !== getPluginGeneration()) {
      return false;
    }
    if (result.span) {
      recordQuoteForSession(dest.stripKey, {
        rawText: selection.text,
        isCode: selection.isCode,
        codeLanguage: selection.codeLanguage,
        before: result.before,
        after: result.after,
        span: result.span,
        seq,
        beforeSynced: true
      });
    } else {
      syncTrackedQuotes(dest.stripKey, result.after, seq);
    }
    clearRememberedSelection();
    const currentActive = $activeSelection.get();
    if (!currentActive || currentActive.selectionKey === selection.selectionKey) {
      $activeSelection.set(null);
    }
    if (typeof window !== "undefined") {
      try {
        const liveSel = window.getSelection();
        if (liveSel && liveSel.toString() === selection.text) {
          liveSel.removeAllRanges();
        }
      } catch {
      }
    }
    try {
      haptic?.("selection");
    } catch {
    }
    return true;
  });
}
async function copySelectionAsQuote(explicit) {
  const gen = getPluginGeneration();
  const settings = $settings.get();
  const selection = resolveActionSelection(explicit);
  if (!selection) {
    return false;
  }
  const formattedBlock = formatQuoteBlock(selection.text, {
    style: settings.style,
    isCode: selection.isCode,
    codeLanguage: selection.codeLanguage,
    wrapCodeBlocks: settings.wrapCodeBlocks,
    maxChars: settings.maxChars
  });
  if (!formattedBlock) {
    return false;
  }
  try {
    await writeClipboardText(formattedBlock);
    if (gen !== getPluginGeneration()) {
      return false;
    }
    try {
      haptic?.("selection");
    } catch {
    }
    return true;
  } catch {
    return false;
  }
}
function tapHaptic() {
  try {
    haptic?.("tap");
  } catch {
  }
}
function stripKeyOf(stripKeyOrSessionId) {
  return stripKeyOrSessionId === FRESH_SESSION_KEY ? FRESH_SESSION_KEY : normalizeSessionKey(stripKeyOrSessionId);
}
async function removeTrackedQuote(stripKeyOrSessionId, entry, composerAddress) {
  const gen = getPluginGeneration();
  const key = stripKeyOf(stripKeyOrSessionId);
  const address = composerAddress ?? composerAddressFromStripKey(key);
  return enqueueComposerOp(key, async () => {
    if (gen !== getPluginGeneration() || isStripKeyAmbiguous(key)) return false;
    const seq = currentEditSeq();
    const draft = await readComposerDraft(address);
    if (draft === null || gen !== getPluginGeneration()) return false;
    const survivors = syncTrackedQuotes(key, draft, seq);
    const target = survivors.find((item) => item.id === entry.id);
    if (!target) return true;
    const { text, edit } = removeSpanWithEdit(draft, target.start, target.formattedBlock.length);
    const safe = preserveBareRefPunctuation(text);
    if (!safe.lossless) return false;
    const after = await writeComposerDraft(address, safe.text);
    if (after === null || gen !== getPluginGeneration()) return false;
    const rest = survivors.filter((item) => item.id !== entry.id);
    const shifted = shiftThroughEdit(
      rest.map((item) => ({ start: item.start, block: item.formattedBlock })),
      edit
    );
    commitTrackedDraft(
      key,
      text,
      rest.flatMap((item, i) => {
        const start = shifted[i];
        return start === null || start === void 0 ? [] : [{ ...item, start }];
      }),
      after,
      seq
    );
    focusComposer(address);
    tapHaptic();
    return true;
  });
}
async function clearTrackedQuotes(stripKeyOrSessionId, composerAddress) {
  const gen = getPluginGeneration();
  const key = stripKeyOf(stripKeyOrSessionId);
  const address = composerAddress ?? composerAddressFromStripKey(key);
  return enqueueComposerOp(key, async () => {
    if (gen !== getPluginGeneration() || isStripKeyAmbiguous(key)) return false;
    if (($quotesBySession.get()[key] ?? []).length === 0) return false;
    const seq = currentEditSeq();
    const draft = await readComposerDraft(address);
    if (draft === null || gen !== getPluginGeneration()) return false;
    const survivors = syncTrackedQuotes(key, draft, seq);
    if (survivors.length === 0) return true;
    let next = draft;
    for (const item of [...survivors].sort((x, y) => y.start - x.start)) {
      next = removeSpan(next, item.start, item.formattedBlock.length);
    }
    const safe = preserveBareRefPunctuation(next);
    if (!safe.lossless) return false;
    const after = await writeComposerDraft(address, safe.text);
    if (after === null || gen !== getPluginGeneration()) return false;
    clearSessionQuotes(key);
    focusComposer(address);
    tapHaptic();
    return true;
  });
}
async function syncSessionQuotesWithDraft(stripKeyOrSessionId, composerAddress) {
  const gen = getPluginGeneration();
  const key = stripKeyOf(stripKeyOrSessionId);
  const existing = $quotesBySession.get()[key];
  if (!existing || existing.length === 0) {
    return;
  }
  const address = composerAddress ?? composerAddressFromStripKey(key);
  await enqueueComposerOp(key, async () => {
    if (gen !== getPluginGeneration() || isStripKeyAmbiguous(key)) return;
    const current = $quotesBySession.get()[key];
    if (!current || current.length === 0) return;
    const seq = currentEditSeq();
    const draft = await readComposerDraft(address);
    if (draft === null || gen !== getPluginGeneration()) return;
    syncTrackedQuotes(key, draft, seq);
  });
}
async function syncAllTrackedSessions() {
  const keys = Object.keys($quotesBySession.get());
  if (keys.length === 0) return;
  await Promise.all(keys.map((key) => syncSessionQuotesWithDraft(key, composerAddressFromStripKey(key))));
}

// src/components/ComposerQuoteStrip.tsx
import { Button as Button2, cn as cn3, icons as icons2, Tip as Tip2, useComposerSession, useValue as useValue2 } from "@hermes/plugin-sdk";
import { useEffect as useEffect2, useId, useLayoutEffect as useLayoutEffect2, useRef as useRef2 } from "react";

// src/i18n.ts
import { usePluginI18n } from "@hermes/plugin-sdk";
var PLUGIN_ID = "hermes-quickquote";
var plPlural = typeof Intl !== "undefined" && typeof Intl.PluralRules === "function" ? new Intl.PluralRules("pl") : null;
function formatPolishCount(n, one, few, many) {
  const category = plPlural ? plPlural.select(n) : n === 1 ? "one" : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? "few" : "many";
  if (category === "one") return `${n} ${one}`;
  if (category === "few") return `${n} ${few}`;
  return `${n} ${many}`;
}
var EN_MESSAGES = {
  "action.quote": "Quote",
  "action.quoteSelection": "Quote selected text",
  "action.copyQuote": "Copy as quote",
  "action.copied": "Copied",
  "action.removeQuoteNamed": (preview) => `Remove quote: ${preview}`,
  "action.clearAll": "Clear all",
  "popover.ariaLabel": "Quick Quote actions",
  "strip.quoting": "Quoted excerpts",
  "strip.count": (n) => n === 1 ? "1 quote" : `${n} quotes`,
  "strip.lines": (n) => n === 1 ? "1 line" : `${n} lines`,
  "strip.code": "code",
  "strip.locked": "This chat is open in two panes \u2014 close one to remove quotes here.",
  "palette.quoteSelection": "Quick Quote: Quote selected text",
  "palette.copySelection": "Quick Quote: Copy selected text as quote",
  "palette.clearQuotes": "Quick Quote: Clear quoted excerpts in composer",
  "keybind.quoteSelection": "Quote selected text into composer",
  "settings.title": "Quick Quote",
  "settings.subtitle": "Select any text in a reply to quote it straight into your composer.",
  "settings.style.title": "Quote format",
  "settings.style.description": "How quoted excerpts are formatted when inserted into the composer.",
  "settings.style.markdown": "Markdown (>)",
  "settings.style.labeled": "Labeled",
  "settings.style.xml": "Tagged (<quote>)",
  "settings.sources.title": "Selectable messages",
  "settings.sources.description": "Choose whether the Quote popover appears on assistant replies only or on any message in the thread.",
  "settings.sources.assistant": "Assistant only",
  "settings.sources.all": "All messages",
  "settings.strip.label": "Show quote strip above composer",
  "settings.strip.description": "Display a compact, removable summary bar above the input for quoted excerpts in the current session.",
  "settings.code.label": "Preserve code block fences",
  "settings.code.description": "When quoting inside a code block, wrap the excerpt in a fenced code block with its language when available.",
  "settings.preview.title": "Live preview",
  "settings.preview.description": "Exact text inserted into the composer with your current settings.",
  "settings.preview.sampleProse": "Verify the exact failure mode before patching the retry policy.",
  "settings.shortcut.title": "Default shortcut",
  "settings.shortcut.description": "Select text in a reply and press your quote shortcut to insert it immediately. Customize it in Settings \u2192 Keyboard Shortcuts."
};
var PL_MESSAGES = {
  "action.quote": "Cytuj",
  "action.quoteSelection": "Cytuj zaznaczony tekst",
  "action.copyQuote": "Kopiuj jako cytat",
  "action.copied": "Skopiowano",
  "action.removeQuoteNamed": (preview) => `Usu\u0144 cytat: ${preview}`,
  "action.clearAll": "Wyczy\u015B\u0107 wszystko",
  "popover.ariaLabel": "Akcje Quick Quote",
  "strip.quoting": "Cytowane fragmenty",
  "strip.count": (n) => formatPolishCount(n, "cytat", "cytaty", "cytat\xF3w"),
  "strip.lines": (n) => formatPolishCount(n, "linia", "linie", "linii"),
  "strip.code": "kod",
  "strip.locked": "Ten czat jest otwarty w dw\xF3ch panelach \u2014 zamknij jeden, aby usuwa\u0107 tu cytaty.",
  "palette.quoteSelection": "Quick Quote: Cytuj zaznaczony tekst",
  "palette.copySelection": "Quick Quote: Kopiuj zaznaczony tekst jako cytat",
  "palette.clearQuotes": "Quick Quote: Wyczy\u015B\u0107 cytaty w polu tekstowym",
  "keybind.quoteSelection": "Cytuj zaznaczony tekst do pola tekstowego",
  "settings.title": "Quick Quote",
  "settings.subtitle": "Zaznacz dowolny fragment odpowiedzi, aby jednym klikni\u0119ciem wstawi\u0107 go jako cytat do pola tekstowego.",
  "settings.style.title": "Format cytatu",
  "settings.style.description": "Spos\xF3b formatowania cytowanego fragmentu wstawianego do pola tekstowego.",
  "settings.style.markdown": "Markdown (>)",
  "settings.style.labeled": "Z etykiet\u0105",
  "settings.style.xml": "Znacznik (<quote>)",
  "settings.sources.title": "\u0179r\xF3d\u0142a cytowania",
  "settings.sources.description": "Wybierz, czy dymek Cytuj ma pojawia\u0107 si\u0119 tylko przy odpowiedziach modelu, czy tak\u017Ce przy Twoich wiadomo\u015Bciach.",
  "settings.sources.assistant": "Tylko model",
  "settings.sources.all": "Wszystkie",
  "settings.strip.label": "Poka\u017C pasek cytat\xF3w nad polem tekstowym",
  "settings.strip.description": "Wy\u015Bwietla kompaktowy pasek podgl\u0105du nad polem wpisywania z mo\u017Cliwo\u015Bci\u0105 usuni\u0119cia pojedynczych cytat\xF3w.",
  "settings.code.label": "Zachowuj bloki kodu",
  "settings.code.description": "Podczas cytowania z bloku kodu automatycznie otacza fragment znacznikami ``` i nazw\u0105 j\u0119zyka, je\u015Bli jest znana.",
  "settings.preview.title": "Podgl\u0105d na \u017Cywo",
  "settings.preview.description": "Dok\u0142adny tekst, kt\xF3ry trafi do pola tekstowego przy obecnych ustawieniach.",
  "settings.preview.sampleProse": "Zweryfikuj dok\u0142adny tryb awarii przed zmian\u0105 polityki ponowie\u0144.",
  "settings.shortcut.title": "Domy\u015Blny skr\xF3t",
  "settings.shortcut.description": "Zaznacz tekst w odpowiedzi i naci\u015Bnij skr\xF3t cytowania, aby wstawi\u0107 go od razu. Mo\u017Cesz go zmieni\u0107 w Ustawienia \u2192 Skr\xF3ty klawiszowe."
};
var LOCALE_BUNDLES = {
  en: EN_MESSAGES,
  pl: PL_MESSAGES
};
function fallbackTranslate(key, ...args) {
  const entry = EN_MESSAGES[key];
  if (typeof entry === "function") {
    return entry(...args);
  }
  return typeof entry === "string" ? entry : key;
}
function useQuickQuoteI18n() {
  if (typeof usePluginI18n === "function") {
    const t = usePluginI18n(PLUGIN_ID);
    return (key, ...args) => {
      const resolved = t(key, ...args);
      return resolved === key ? fallbackTranslate(key, ...args) : resolved;
    };
  }
  return fallbackTranslate;
}

// src/components/QuickQuotePopover.tsx
import { Button, cn as cn2, icons, KbdGroup, Popover, PopoverContent, PopoverTrigger, Tip, useValue } from "@hermes/plugin-sdk";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

// src/shortcut.ts
import { formatModifierToken } from "@hermes/plugin-sdk";
var DEFAULT_QUOTE_COMBO = "alt+q";
function quoteShortcutKeys() {
  let alt = "Alt";
  try {
    if (typeof formatModifierToken === "function") {
      alt = formatModifierToken("alt") || "Alt";
    }
  } catch {
  }
  return [alt, "Q"];
}

// src/components/QuoteMarkIcon.tsx
import { cn } from "@hermes/plugin-sdk";
import { jsx, jsxs } from "react/jsx-runtime";
function QuoteMarkIcon({ className }) {
  return /* @__PURE__ */ jsxs(
    "svg",
    {
      "aria-hidden": "true",
      className: cn("size-3.5 shrink-0", className),
      fill: "none",
      stroke: "currentColor",
      strokeLinecap: "round",
      strokeLinejoin: "round",
      strokeWidth: 1.85,
      viewBox: "0 0 24 24",
      children: [
        /* @__PURE__ */ jsx("path", { d: "M10 11h-4a1 1 0 0 1 -1 -1v-3a1 1 0 0 1 1 -1h3a1 1 0 0 1 1 1v6c0 2.667 -1.333 4.333 -4 5" }),
        /* @__PURE__ */ jsx("path", { d: "M19 11h-4a1 1 0 0 1 -1 -1v-3a1 1 0 0 1 1 -1h3a1 1 0 0 1 1 1v6c0 2.667 -1.333 4.333 -4 5" })
      ]
    }
  );
}

// src/components/QuickQuotePopover.tsx
import { Fragment, jsx as jsx2, jsxs as jsxs2 } from "react/jsx-runtime";
var COPIED_FEEDBACK_MS = 1200;
function QuickQuotePopover() {
  const selection = useValue($activeSelection);
  const t = useQuickQuoteI18n();
  const probeRef = useRef(null);
  const [originOffset, setOriginOffset] = useState({ x: 0, y: 0 });
  const [copied, setCopied] = useState(false);
  const copiedTimerRef = useRef(null);
  const mountedRef = useRef(true);
  const selectionKey = selection?.selectionKey ?? null;
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  useEffect(() => {
    if (selectionKey === null) return;
    setCopied(false);
    return () => {
      if (copiedTimerRef.current !== null && typeof window !== "undefined") {
        window.clearTimeout(copiedTimerRef.current);
        copiedTimerRef.current = null;
      }
    };
  }, [selectionKey]);
  useLayoutEffect(() => {
    const probe = probeRef.current;
    if (!probe || !selection) return;
    const rect = probe.getBoundingClientRect();
    const nextX = Math.round(rect.left);
    const nextY = Math.round(rect.top);
    setOriginOffset((prev) => prev.x === nextX && prev.y === nextY ? prev : { x: nextX, y: nextY });
  }, [selection]);
  const CopyIcon = icons.Copy;
  const CheckIcon = icons.Check;
  const shortcutKeys = quoteShortcutKeys();
  const handleQuote = () => {
    void quoteSelection($activeSelection.get());
  };
  const handleCopy = () => {
    void copySelectionAsQuote($activeSelection.get()).then((ok) => {
      if (!ok || !mountedRef.current || typeof window === "undefined") return;
      setCopied(true);
      if (copiedTimerRef.current !== null) {
        window.clearTimeout(copiedTimerRef.current);
      }
      copiedTimerRef.current = window.setTimeout(() => {
        setCopied(false);
        copiedTimerRef.current = null;
      }, COPIED_FEEDBACK_MS);
    });
  };
  const copyLabel = copied ? t("action.copied") : t("action.copyQuote");
  return /* @__PURE__ */ jsxs2(Fragment, { children: [
    /* @__PURE__ */ jsx2(
      "span",
      {
        "aria-hidden": "true",
        "data-quickquote-probe": "",
        ref: probeRef,
        style: { position: "fixed", left: 0, top: 0, width: 0, height: 0, pointerEvents: "none", visibility: "hidden" }
      }
    ),
    /* @__PURE__ */ jsx2("span", { "aria-live": "polite", className: "sr-only", role: "status", children: copied ? t("action.copied") : "" }),
    selection ? /* @__PURE__ */ jsxs2(
      Popover,
      {
        modal: false,
        onOpenChange: (open) => {
          if (!open) $activeSelection.set(null);
        },
        open: true,
        children: [
          /* @__PURE__ */ jsx2(PopoverTrigger, { asChild: true, children: /* @__PURE__ */ jsx2(
            "span",
            {
              "aria-hidden": "true",
              "data-quickquote-anchor": "",
              style: {
                position: "fixed",
                left: `${selection.anchor.left - originOffset.x}px`,
                top: `${selection.anchor.top - originOffset.y}px`,
                width: `${Math.max(1, selection.anchor.width)}px`,
                height: `${Math.max(1, selection.anchor.height)}px`,
                pointerEvents: "none",
                visibility: "hidden"
              }
            }
          ) }),
          /* @__PURE__ */ jsx2(
            PopoverContent,
            {
              align: "center",
              "aria-label": t("popover.ariaLabel"),
              arrowPadding: 14,
              className: "w-auto min-w-0 p-1 shadow-nous motion-reduce:animate-none motion-reduce:transition-none",
              collisionPadding: 12,
              "data-quickquote-ui": "popover",
              onCloseAutoFocus: (event) => event.preventDefault(),
              onEscapeKeyDown: () => $activeSelection.set(null),
              onMouseDown: (event) => event.preventDefault(),
              onOpenAutoFocus: (event) => event.preventDefault(),
              role: "toolbar",
              side: selection.anchor.preferredSide,
              sideOffset: 8,
              updatePositionStrategy: "always",
              children: /* @__PURE__ */ jsxs2("div", { className: "flex items-center gap-0.5", "data-quickquote-ui": "actions", children: [
                /* @__PURE__ */ jsxs2(
                  Button,
                  {
                    "aria-label": t("action.quoteSelection"),
                    className: "text-(--ui-text-primary)",
                    "data-quickquote-action": "quote",
                    onClick: handleQuote,
                    onMouseDown: (event) => event.preventDefault(),
                    size: "sm",
                    type: "button",
                    variant: "ghost",
                    children: [
                      /* @__PURE__ */ jsx2(QuoteMarkIcon, { className: "text-(--ui-accent)" }),
                      /* @__PURE__ */ jsx2("span", { children: t("action.quote") }),
                      /* @__PURE__ */ jsx2(KbdGroup, { "aria-hidden": "true", className: "ml-0.5 opacity-80", keys: shortcutKeys, size: "sm" })
                    ]
                  }
                ),
                /* @__PURE__ */ jsx2("span", { "aria-hidden": "true", className: "mx-0.5 h-3.5 w-px bg-(--ui-stroke-tertiary)" }),
                /* @__PURE__ */ jsx2(Tip, { label: copyLabel, side: selection.anchor.preferredSide, children: /* @__PURE__ */ jsx2(
                  Button,
                  {
                    "aria-label": copyLabel,
                    className: cn2(copied && "text-(--ui-green)"),
                    "data-quickquote-action": "copy",
                    onClick: handleCopy,
                    onMouseDown: (event) => event.preventDefault(),
                    size: "icon-xs",
                    type: "button",
                    variant: "ghost",
                    children: copied ? /* @__PURE__ */ jsx2(CheckIcon, { className: "size-3.5" }) : /* @__PURE__ */ jsx2(CopyIcon, { className: "size-3.5" })
                  }
                ) })
              ] })
            }
          )
        ]
      },
      selection.selectionKey
    ) : null
  ] });
}

// src/components/ComposerQuoteStrip.tsx
import { Fragment as Fragment2, jsx as jsx3, jsxs as jsxs3 } from "react/jsx-runtime";
var TIP_PREVIEW_MAX = 280;
function tipPreview(raw) {
  const flat = raw.replace(/\s+/g, " ").trim();
  return flat.length > TIP_PREVIEW_MAX ? `${flat.slice(0, TIP_PREVIEW_MAX - 1)}\u2026` : flat;
}
function QuoteStripRow({
  describedBy,
  disabled,
  entry,
  onRemove,
  t
}) {
  const XIcon = icons2.X;
  const fullText = tipPreview(entry.rawText);
  const hiddenText = entry.lineCount > 1 || fullText !== entry.preview ? fullText : void 0;
  return /* @__PURE__ */ jsxs3("div", { className: "flex min-w-0 items-center gap-1.5 rounded-md py-px", "data-quickquote-ui": "strip-row", children: [
    /* @__PURE__ */ jsx3("span", { "aria-hidden": "true", className: "w-0.5 shrink-0 self-stretch rounded-full bg-(--ui-accent)" }),
    entry.isCode ? /* @__PURE__ */ jsx3("span", { className: "inline-flex shrink-0 items-center rounded bg-(--ui-bg-quaternary) px-1 py-px font-mono text-[0.625rem] text-(--ui-text-secondary)", children: entry.codeLanguage || t("strip.code") }) : null,
    /* @__PURE__ */ jsx3(Tip2, { label: hiddenText, side: "top", children: /* @__PURE__ */ jsx3("span", { className: "min-w-0 flex-1 truncate text-[0.7rem] text-muted-foreground/88", children: entry.preview }) }),
    entry.lineCount > 1 ? /* @__PURE__ */ jsx3("span", { className: "shrink-0 font-mono text-[0.625rem] tabular-nums text-(--ui-text-tertiary)", children: t("strip.lines", entry.lineCount) }) : null,
    /* @__PURE__ */ jsx3(
      Button2,
      {
        "aria-label": t("action.removeQuoteNamed", entry.preview),
        "aria-describedby": describedBy,
        className: "shrink-0 text-(--ui-text-tertiary)",
        "data-quickquote-action": "remove-quote",
        disabled,
        onClick: () => onRemove(entry),
        size: "icon-xs",
        type: "button",
        variant: "ghost",
        children: /* @__PURE__ */ jsx3(XIcon, { className: "size-3" })
      }
    )
  ] });
}
function isMarkerVisible(el) {
  if (!el || !el.isConnected) return false;
  return el.closest("[data-pane-hidden]") === null;
}
function ComposerQuoteSurface() {
  const session = useComposerSession();
  const settings = useValue2($settings);
  const quotesBySession = useValue2($quotesBySession);
  const popoverHostToken = useValue2($popoverHostToken);
  useValue2($surfaceRevision);
  const t = useQuickQuoteI18n();
  const instanceToken = useId();
  const markerRef = useRef2(null);
  const stripKey = sessionKeyForComposer(session);
  const composerAddress = composerAddressForComposer(session);
  useLayoutEffect2(() => {
    registerComposerSurface({
      token: instanceToken,
      // Read live: a popped-out composer is re-parented under `document.body`
      // (Desktop floating-surface.tsx), so cache nothing.
      getSurfaceId: () => composerSurfaceIdOf(markerRef.current),
      getComposerTarget: () => composerTargetOf(markerRef.current),
      getEditor: () => findComposerEditor(markerRef.current),
      sessionId: session.sessionId,
      storedSessionId: session.storedSessionId,
      isVisible: () => isMarkerVisible(markerRef.current)
    });
    return () => unregisterComposerSurface(instanceToken);
  }, [instanceToken, session.sessionId, session.storedSessionId]);
  useEffect2(() => {
    void syncSessionQuotesWithDraft(stripKey, composerAddress);
  }, [stripKey, composerAddress]);
  const entries = quotesBySession[stripKey] ?? [];
  const showStrip = settings.showComposerStrip && entries.length > 0;
  const locked = isStripKeyAmbiguous(stripKey);
  const lockedNoteId = `${instanceToken}-locked`;
  return /* @__PURE__ */ jsxs3(Fragment2, { children: [
    /* @__PURE__ */ jsx3("span", { "data-quickquote-ui": "surface-marker", hidden: true, ref: markerRef }),
    popoverHostToken === instanceToken ? /* @__PURE__ */ jsx3(QuickQuotePopover, {}) : null,
    showStrip ? /* @__PURE__ */ jsxs3(
      "div",
      {
        "aria-label": t("strip.quoting"),
        className: cn3(
          "mb-1.5 flex w-full min-w-0 flex-col gap-0.5 rounded-lg px-2 py-1",
          "border border-[color-mix(in_srgb,var(--dt-composer-ring)_32%,transparent)] bg-accent/18"
        ),
        "data-quickquote-ui": "composer-strip",
        role: "region",
        children: [
          /* @__PURE__ */ jsxs3("div", { className: "flex min-h-6 items-center justify-between gap-2", children: [
            /* @__PURE__ */ jsxs3("div", { className: "flex min-w-0 items-center gap-1.5 text-[0.7rem] font-medium text-muted-foreground/88", children: [
              /* @__PURE__ */ jsx3(QuoteMarkIcon, { className: "size-3 text-(--ui-accent)" }),
              /* @__PURE__ */ jsx3("span", { className: "truncate", children: t("strip.quoting") }),
              entries.length > 1 ? /* @__PURE__ */ jsx3("span", { className: "shrink-0 rounded-full bg-(--ui-bg-quaternary) px-1.5 py-px font-mono text-[0.625rem] tabular-nums text-(--ui-text-tertiary)", children: t("strip.count", entries.length) }) : null
            ] }),
            entries.length > 1 ? /* @__PURE__ */ jsx3(
              Button2,
              {
                "aria-describedby": locked ? lockedNoteId : void 0,
                className: "shrink-0",
                "data-quickquote-action": "clear-all",
                disabled: locked,
                onClick: () => void clearTrackedQuotes(stripKey, composerAddress),
                size: "micro",
                type: "button",
                variant: "text",
                children: t("action.clearAll")
              }
            ) : null
          ] }),
          locked ? /* @__PURE__ */ jsx3("p", { className: "text-[0.66rem] leading-4 text-(--ui-text-tertiary)", id: lockedNoteId, children: t("strip.locked") }) : null,
          /* @__PURE__ */ jsx3("div", { className: "flex max-h-32 min-w-0 flex-col gap-0.5 overflow-y-auto pb-0.5", children: entries.map((entry) => /* @__PURE__ */ jsx3(
            QuoteStripRow,
            {
              describedBy: locked ? lockedNoteId : void 0,
              disabled: locked,
              entry,
              onRemove: (item) => void removeTrackedQuote(stripKey, item, composerAddress),
              t
            },
            entry.id
          )) })
        ]
      }
    ) : null
  ] });
}

// src/components/SettingsPage.tsx
import { KbdGroup as KbdGroup2, ListRow, SegmentedControl, ToggleRow, useValue as useValue3 } from "@hermes/plugin-sdk";
import { jsx as jsx4, jsxs as jsxs4 } from "react/jsx-runtime";
var SAMPLE_CODE = "const next = composeDraftWithQuote(draft, block)";
var PREVIEW_CLASS = "min-w-0 overflow-x-auto whitespace-pre-wrap rounded-lg border border-(--ui-stroke-tertiary) bg-(--ui-bg-quaternary) p-2.5 font-mono text-xs leading-relaxed text-(--ui-text-secondary)";
function QuickQuoteSettingsPage() {
  const settings = useValue3($settings);
  const t = useQuickQuoteI18n();
  const styleOptions = [
    { id: "markdown", label: t("settings.style.markdown") },
    { id: "labeled", label: t("settings.style.labeled") },
    { id: "xml", label: t("settings.style.xml") }
  ];
  const sourceOptions = [
    { id: "assistant", label: t("settings.sources.assistant") },
    { id: "all", label: t("settings.sources.all") }
  ];
  const prosePreview = formatQuoteBlock(t("settings.preview.sampleProse"), {
    style: settings.style,
    wrapCodeBlocks: settings.wrapCodeBlocks
  });
  const codePreview = formatQuoteBlock(SAMPLE_CODE, {
    style: settings.style,
    isCode: true,
    codeLanguage: "ts",
    wrapCodeBlocks: settings.wrapCodeBlocks
  });
  return /* @__PURE__ */ jsxs4("div", { className: "flex flex-col", "data-quickquote-ui": "settings", children: [
    /* @__PURE__ */ jsx4("p", { className: "pb-1 text-[length:var(--conversation-caption-font-size)] text-(--ui-text-tertiary)", children: t("settings.subtitle") }),
    /* @__PURE__ */ jsx4(
      ListRow,
      {
        action: /* @__PURE__ */ jsx4(
          SegmentedControl,
          {
            onChange: (style) => updateSettings({ style }),
            options: styleOptions,
            sizing: "content",
            value: settings.style
          }
        ),
        description: t("settings.style.description"),
        title: t("settings.style.title")
      }
    ),
    /* @__PURE__ */ jsx4(
      ListRow,
      {
        action: /* @__PURE__ */ jsx4(
          SegmentedControl,
          {
            onChange: (sources) => updateSettings({ sources }),
            options: sourceOptions,
            sizing: "content",
            value: settings.sources
          }
        ),
        description: t("settings.sources.description"),
        title: t("settings.sources.title")
      }
    ),
    /* @__PURE__ */ jsx4(
      ToggleRow,
      {
        checked: settings.showComposerStrip,
        description: t("settings.strip.description"),
        label: t("settings.strip.label"),
        onChange: (showComposerStrip) => updateSettings({ showComposerStrip })
      }
    ),
    /* @__PURE__ */ jsx4(
      ToggleRow,
      {
        checked: settings.wrapCodeBlocks,
        description: t("settings.code.description"),
        label: t("settings.code.label"),
        onChange: (wrapCodeBlocks) => updateSettings({ wrapCodeBlocks })
      }
    ),
    /* @__PURE__ */ jsx4(
      ListRow,
      {
        action: /* @__PURE__ */ jsx4(KbdGroup2, { keys: quoteShortcutKeys() }),
        description: t("settings.shortcut.description"),
        title: t("settings.shortcut.title")
      }
    ),
    /* @__PURE__ */ jsx4(
      ListRow,
      {
        below: /* @__PURE__ */ jsxs4("div", { className: "mt-2.5 grid gap-2 @2xl:grid-cols-2", children: [
          /* @__PURE__ */ jsx4("pre", { className: PREVIEW_CLASS, "data-quickquote-preview": "prose", children: prosePreview }),
          /* @__PURE__ */ jsx4("pre", { className: PREVIEW_CLASS, "data-quickquote-preview": "code", children: codePreview })
        ] }),
        description: t("settings.preview.description"),
        title: t("settings.preview.title"),
        wide: true
      }
    )
  ] });
}

// src/plugin.tsx
import { jsx as jsx5 } from "react/jsx-runtime";
var KEYBIND_QUOTE_ID = "quickquote.quoteSelection";
var SELECTION_SETTLE_MS = 45;
var POINTER_SETTLE_MS = 15;
var KEYBOARD_SETTLE_MS = 20;
var DRAFT_SYNC_DEBOUNCE_MS = 160;
var OPAQUE_INPUT_TYPES = /* @__PURE__ */ new Set([
  "historyUndo",
  "historyRedo",
  "insertFromDrop",
  "deleteByDrag",
  "insertReplacementText",
  "insertFromYank",
  "insertTranspose"
]);
function selectionReplacement() {
  const selection = typeof window !== "undefined" ? window.getSelection?.() : null;
  if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return { length: 0 };
  for (let i = 0; i < selection.rangeCount; i += 1) {
    const fragment = selection.getRangeAt(i).cloneContents();
    if (Array.from(fragment.childNodes).some((node) => node.nodeType !== Node.TEXT_NODE)) return { opaque: true };
  }
  const text = selection.toString();
  return text.includes("\n") ? { opaque: true } : { length: Math.max(1, text.length) };
}
function isMutatingKey(kb) {
  if (kb.ctrlKey || kb.metaKey || kb.altKey) return false;
  if (kb.key === "Backspace" || kb.key === "Delete") return true;
  if (kb.key === "Enter") return kb.shiftKey;
  return kb.key.length === 1;
}
function isAttachmentDrop(event) {
  const dt = event.dataTransfer;
  if (!dt) return false;
  const types = Array.from(dt.types || []);
  if (types.includes("application/x-hermes-paths") || types.includes("text/uri-list") || types.includes("Files")) {
    return true;
  }
  return Array.from(dt.items || []).some((item) => item.kind === "file");
}
var TRACKED_DRAFT_WATCH_MS = 1e3;
var TURN_START_EVENT = "message.start";
function registerQuickQuote(ctx) {
  initStorage(ctx.storage);
  ctx.i18n?.register(LOCALE_BUNDLES);
  const translate = (key) => {
    if (ctx.i18n?.t) {
      const val = ctx.i18n.t(key);
      return val === key ? fallbackTranslate(key) : val;
    }
    return fallbackTranslate(key);
  };
  let pointerDown = false;
  let cancelSelectionTimer = null;
  let cancelDraftSyncTimer = null;
  let rafHandle = null;
  const clearSelectionTimer = () => {
    cancelSelectionTimer?.();
    cancelSelectionTimer = null;
  };
  const clearDraftSyncTimer = () => {
    cancelDraftSyncTimer?.();
    cancelDraftSyncTimer = null;
  };
  const cancelPendingRaf = () => {
    if (rafHandle !== null && typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
      window.cancelAnimationFrame(rafHandle);
    }
    rafHandle = null;
  };
  const refreshSelectionNow = () => {
    if (typeof window === "undefined") return;
    const next = bindSelectionOwner(captureValidSelection(window.getSelection(), $settings.get().sources));
    const prev = $activeSelection.get();
    if (!next) {
      if (prev !== null) $activeSelection.set(null);
      return;
    }
    rememberCapturedSelection(next);
    if (prev && prev.selectionKey === next.selectionKey && prev.anchorKey === next.anchorKey) {
      return;
    }
    $activeSelection.set(next);
    ensurePopoverHostForSelection();
  };
  const scheduleSelectionRefresh = (delayMs = SELECTION_SETTLE_MS) => {
    clearSelectionTimer();
    cancelSelectionTimer = ctx.setTimeout(() => {
      cancelSelectionTimer = null;
      if (!pointerDown) refreshSelectionNow();
    }, delayMs);
  };
  const scheduleDraftSync = () => {
    clearDraftSyncTimer();
    cancelDraftSyncTimer = ctx.setTimeout(() => {
      cancelDraftSyncTimer = null;
      void syncAllTrackedSessions();
    }, DRAFT_SYNC_DEBOUNCE_MS);
  };
  const scheduleViewportReposition = () => {
    if (!$activeSelection.get()) return;
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      refreshSelectionNow();
      return;
    }
    if (rafHandle !== null) return;
    rafHandle = window.requestAnimationFrame(() => {
      rafHandle = null;
      refreshSelectionNow();
    });
  };
  const clearFocusedQuotes = () => {
    const dest = resolveFocusedDestination();
    if (dest.ambiguous) return;
    void clearTrackedQuotes(dest.stripKey, dest.composerAddress);
  };
  ctx.registerMany([
    {
      id: "composer-top",
      area: COMPOSER_AREAS.top,
      order: 15,
      render: () => /* @__PURE__ */ jsx5(ComposerQuoteSurface, {})
    },
    {
      id: "submit-reconcile",
      area: COMPOSER_AREAS.middleware,
      order: 1e3,
      data: {
        handler: (draft) => {
          scheduleDraftSync();
          return draft;
        }
      }
    }
  ]);
  const registerLabels = () => {
    const disposeMany = ctx.registerMany([
      {
        id: "keybind-quote",
        area: KEYBINDS_AREA,
        order: 50,
        data: {
          id: KEYBIND_QUOTE_ID,
          category: "composer",
          defaults: [DEFAULT_QUOTE_COMBO],
          label: translate("keybind.quoteSelection"),
          run: () => void quoteSelection()
        }
      },
      {
        id: "palette-quote",
        area: PALETTE_AREA,
        order: 50,
        data: {
          id: "quickquote.quoteSelection",
          action: KEYBIND_QUOTE_ID,
          icon: icons3.CornerDownLeft,
          keywords: ["quote", "reply", "selection", "excerpt", "cytuj", "cytat", "zaznaczenie"],
          label: translate("palette.quoteSelection"),
          run: () => void quoteSelection()
        }
      },
      {
        id: "palette-copy",
        area: PALETTE_AREA,
        order: 51,
        data: {
          id: "quickquote.copySelection",
          icon: icons3.Copy,
          keywords: ["quote", "copy", "clipboard", "kopiuj", "cytat", "schowek"],
          label: translate("palette.copySelection"),
          run: () => void copySelectionAsQuote()
        }
      },
      {
        id: "palette-clear",
        area: PALETTE_AREA,
        order: 52,
        data: {
          id: "quickquote.clearQuotes",
          icon: icons3.Trash2,
          keywords: ["quote", "clear", "remove", "wyczysc", "usun", "cytat"],
          label: translate("palette.clearQuotes"),
          run: clearFocusedQuotes
        }
      }
    ]);
    const disposePage = ctx.registerSettingsPage?.({
      id: "settings",
      title: translate("settings.title"),
      icon: "quote",
      order: 40,
      render: () => /* @__PURE__ */ jsx5(QuickQuoteSettingsPage, {})
    }) ?? (() => {
    });
    return () => {
      disposeMany();
      disposePage();
    };
  };
  let disposeLabels = registerLabels();
  ctx.i18n?.onLocaleChange?.(() => {
    disposeLabels();
    disposeLabels = registerLabels();
  });
  if (typeof document !== "undefined" && typeof window !== "undefined") {
    ctx.addEventListener(document, "pointerdown", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest("[data-quickquote-ui]")) return;
      pointerDown = true;
      clearSelectionTimer();
      clearRememberedSelection();
      if ($activeSelection.get() !== null) $activeSelection.set(null);
    });
    ctx.addEventListener(window, "pointerup", () => {
      if (!pointerDown) return;
      pointerDown = false;
      scheduleSelectionRefresh(POINTER_SETTLE_MS);
    });
    ctx.addEventListener(window, "pointercancel", () => {
      pointerDown = false;
    });
    ctx.addEventListener(document, "selectionchange", () => {
      if (pointerDown) return;
      scheduleSelectionRefresh(SELECTION_SETTLE_MS);
    });
    ctx.addEventListener(document, "keyup", (event) => {
      const kb = event;
      if (kb.key === "Escape") {
        if ($activeSelection.get() !== null) $activeSelection.set(null);
        return;
      }
      if (kb.shiftKey || kb.key.startsWith("Arrow")) {
        scheduleSelectionRefresh(KEYBOARD_SETTLE_MS);
      }
    });
    const editorOf = (event) => {
      const target = event.target instanceof Element ? event.target : null;
      return target?.closest('[contenteditable="true"], textarea') ?? null;
    };
    const noteEdit = (editor, hint) => noteComposerEdit({ ...hint, surfaceId: composerSurfaceIdOf(editor) });
    const noteSelectionEdit = (editor) => {
      if (editor.tagName !== "TEXTAREA") {
        const ranges = selectionOffsetsInEditor(editor, window.getSelection?.() ?? null);
        if (ranges === null) invalidateEditorAnchors(editor, "all");
        else if (ranges.length > 0) invalidateEditorAnchors(editor, ranges);
      }
      noteEdit(editor, selectionReplacement());
    };
    const noteOpaqueEdit = (editor) => {
      if (editor.tagName !== "TEXTAREA") invalidateEditorAnchors(editor, "all");
      noteEdit(editor, { opaque: true });
    };
    ctx.addEventListener(
      document,
      "beforeinput",
      (event) => {
        const editor = editorOf(event);
        if (!editor) return;
        const inputType = event.inputType ?? "";
        if (OPAQUE_INPUT_TYPES.has(inputType)) noteOpaqueEdit(editor);
        else noteSelectionEdit(editor);
      },
      { capture: true }
    );
    ctx.addEventListener(
      document,
      "paste",
      (event) => {
        const editor = editorOf(event);
        if (!editor) return;
        noteSelectionEdit(editor);
        scheduleDraftSync();
      },
      { capture: true }
    );
    ctx.addEventListener(
      document,
      "cut",
      (event) => {
        const editor = editorOf(event);
        if (!editor) return;
        noteSelectionEdit(editor);
        scheduleDraftSync();
      },
      { capture: true }
    );
    ctx.addEventListener(
      document,
      "drop",
      (event) => {
        const editor = editorOf(event);
        if (!editor) return;
        if (!isAttachmentDrop(event)) {
          noteOpaqueEdit(editor);
        }
        scheduleDraftSync();
      },
      { capture: true }
    );
    ctx.addEventListener(
      document,
      "compositionstart",
      (event) => {
        const editor = editorOf(event);
        if (!editor) return;
        const sel = window.getSelection?.();
        if (sel && !sel.isCollapsed) noteSelectionEdit(editor);
      },
      { capture: true }
    );
    ctx.addEventListener(
      document,
      "keydown",
      (event) => {
        const editor = editorOf(event);
        if (!editor) return;
        const kb = event;
        const key = kb.key.toLowerCase();
        const undoRedo = (kb.ctrlKey || kb.metaKey) && !kb.altKey && (key === "z" || key === "y" && !kb.shiftKey);
        if (undoRedo) {
          noteOpaqueEdit(editor);
          scheduleDraftSync();
          return;
        }
        if (isMutatingKey(kb)) {
          noteSelectionEdit(editor);
        }
      },
      { capture: true }
    );
    ctx.addEventListener(document, "input", (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[contenteditable="true"], textarea')) scheduleDraftSync();
    });
    ctx.addEventListener(window, "scroll", scheduleViewportReposition, { capture: true, passive: true });
    ctx.addEventListener(window, "resize", scheduleViewportReposition, { passive: true });
    ctx.addEventListener(window, "blur", () => {
      pointerDown = false;
    });
  }
  ctx.onEvent?.(TURN_START_EVENT, () => scheduleDraftSync());
  ctx.setInterval(() => {
    if (hasAnyTrackedQuotes()) void syncAllTrackedSessions();
  }, TRACKED_DRAFT_WATCH_MS);
  ctx.onDispose(() => {
    clearSelectionTimer();
    clearDraftSyncTimer();
    cancelPendingRaf();
    resetAllState();
  });
}
var plugin = {
  id: PLUGIN_ID,
  name: "Quick Quote",
  description: "Select any text in a reply to quote it directly into the composer.",
  defaultEnabled: true,
  register: registerQuickQuote
};
var plugin_default = plugin;
export {
  KEYBIND_QUOTE_ID,
  plugin_default as default
};
