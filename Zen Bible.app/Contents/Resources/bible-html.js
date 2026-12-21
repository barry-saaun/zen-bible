// Vendored from @youversion/platform-core 1.23.0 (Apache-2.0), src/bible-html-transformer.ts.
// Sanitises API HTML and wraps each verse in <span class="yv-v" v="N">. Exposes transformBibleHtmlForBrowser.
// src/bible-html-transformer.ts
var NON_BREAKING_SPACE = "\xA0";
var FOOTNOTE_KEY_ATTR = "data-footnote-key";
var NEEDS_SPACE_BEFORE = /^[^\s.,;:!?)}\]'"'»›]/;
var ALLOWED_TAGS = /* @__PURE__ */ new Set([
  "DIV",
  "P",
  "SPAN",
  "SUP",
  "SUB",
  "EM",
  "STRONG",
  "I",
  "B",
  "SMALL",
  "BR",
  "SECTION",
  "TABLE",
  "THEAD",
  "TBODY",
  "TR",
  "TD",
  "TH"
]);
var DROP_ENTIRELY_TAGS = /* @__PURE__ */ new Set([
  "SCRIPT",
  "STYLE",
  "IFRAME",
  "OBJECT",
  "EMBED",
  "SVG",
  "MATH",
  "FORM",
  "INPUT",
  "BUTTON",
  "TEXTAREA",
  "SELECT",
  "TEMPLATE",
  "LINK",
  "META",
  "BASE",
  "NOSCRIPT"
]);
var ALLOWED_ATTRS = /* @__PURE__ */ new Set(["class", "v", "colspan", "rowspan", "dir", "usfm"]);
function sanitizeBibleHtmlDocument(doc) {
  const root = doc.body ?? doc.documentElement;
  for (const el of Array.from(root.querySelectorAll("*"))) {
    const tag = el.tagName;
    if (DROP_ENTIRELY_TAGS.has(tag)) {
      el.remove();
      continue;
    }
    if (!ALLOWED_TAGS.has(tag)) {
      el.replaceWith(...Array.from(el.childNodes));
      continue;
    }
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      if (name.startsWith("on")) {
        el.removeAttribute(attr.name);
        continue;
      }
      if (!ALLOWED_ATTRS.has(name) && !name.startsWith("data-")) {
        el.removeAttribute(attr.name);
      }
    }
  }
}
function wrapVerseContent(doc) {
  // From platform-core 3.5.0: poetry and indented blocks count as verse paragraphs, so a verse spanning several lines is wrapped on every line.
  const verseBlockSelector = ".p, p, .d, .q, .q1, .q2, .q3, .q4, .qm, .qm1, .qm2, .qm3, .qm4, .qr, .qc, .m, .mi, .pi, .pi1, .pi2, .pi3, .pi4, .pc, .pr, .pm, .pmo, .pmc, .pmr, .li, .li1, .li2, .li3, .li4";

  function wrapParagraphContent(doc2, paragraph, verseNum) {
    const children = Array.from(paragraph.childNodes);
    if (children.length === 0) return;
    const wrapper = doc2.createElement("span");
    wrapper.className = "yv-v";
    wrapper.setAttribute("v", verseNum);
    const firstChild = children[0];
    if (firstChild) {
      paragraph.insertBefore(wrapper, firstChild);
    }
    children.forEach((child) => {
      wrapper.appendChild(child);
    });
  }
  function wrapParagraphsUntilBoundary(doc2, verseNum, startParagraph, endParagraph) {
    if (!startParagraph) return;
    let currentParagraph = startParagraph.nextElementSibling;
    while (currentParagraph && currentParagraph !== endParagraph) {
      const isHeading = currentParagraph.classList.contains("yv-h") || currentParagraph.matches(
        ".s1, .s2, .s3, .s4, .ms, .ms1, .ms2, .ms3, .ms4, .mr, .sp, .sr, .qa, .r"
      );
      if (isHeading) {
        currentParagraph = currentParagraph.nextElementSibling;
        continue;
      }
      if (currentParagraph.querySelector(".yv-v[v]")) break;
      if (currentParagraph.matches(verseBlockSelector)) {
        wrapParagraphContent(doc2, currentParagraph, verseNum);
      }
      currentParagraph = currentParagraph.nextElementSibling;
    }
  }
  function handleParagraphWrapping(doc2, currentParagraph, nextParagraph, verseNum) {
    if (!currentParagraph) return;
    if (!nextParagraph) {
      wrapParagraphsUntilBoundary(doc2, verseNum, currentParagraph);
      return;
    }
    if (currentParagraph !== nextParagraph) {
      wrapParagraphsUntilBoundary(doc2, verseNum, currentParagraph, nextParagraph);
    }
  }
  function processVerseMarker(marker, index, markers) {
    const verseNum = marker.getAttribute("v");
    if (!verseNum) return;
    const nextMarker = markers[index + 1];
    const nodesToWrap = collectNodesBetweenMarkers(marker, nextMarker);
    if (nodesToWrap.length === 0) return;
    const currentParagraph = marker.closest(verseBlockSelector);
    const nextParagraph = nextMarker?.closest(verseBlockSelector) || null;
    const doc2 = marker.ownerDocument;
    wrapNodesInVerse(marker, verseNum, nodesToWrap);
    handleParagraphWrapping(doc2, currentParagraph, nextParagraph, verseNum);
  }
  function wrapNodesInVerse(marker, verseNum, nodes) {
    const wrapper = marker.ownerDocument.createElement("span");
    wrapper.className = "yv-v";
    wrapper.setAttribute("v", verseNum);
    const firstNode = nodes[0];
    if (firstNode) {
      marker.parentNode?.insertBefore(wrapper, firstNode);
    }
    nodes.forEach((node) => {
      wrapper.appendChild(node);
    });
    marker.remove();
  }
  function shouldStopCollecting(node, endMarker) {
    if (node === endMarker) return true;
    if (endMarker && node.nodeType === 1 && node.contains(endMarker)) return true;
    return false;
  }
  function shouldSkipNode(node) {
    return node.nodeType === 1 && node.classList.contains("yv-h");
  }
  function collectNodesBetweenMarkers(startMarker, endMarker) {
    const nodes = [];
    let current = startMarker.nextSibling;
    while (current && !shouldStopCollecting(current, endMarker)) {
      if (shouldSkipNode(current)) {
        current = current.nextSibling;
        continue;
      }
      nodes.push(current);
      current = current.nextSibling;
    }
    return nodes;
  }
  const verseMarkers = Array.from(doc.querySelectorAll(".yv-v[v]"));
  verseMarkers.forEach(processVerseMarker);
}
function assignFootnoteKeys(doc) {
  let introIdx = 0;
  doc.querySelectorAll(".yv-n.f").forEach((fn) => {
    const verseNum = fn.closest(".yv-v[v]")?.getAttribute("v");
    fn.setAttribute(FOOTNOTE_KEY_ATTR, verseNum ?? `intro-${introIdx++}`);
  });
}
function replaceFootnotesWithAnchors(doc, footnotes) {
  for (const fn of footnotes) {
    const key = fn.getAttribute(FOOTNOTE_KEY_ATTR);
    if (!key) continue;
    const prev = fn.previousSibling;
    const next = fn.nextSibling;
    const prevText = prev?.textContent ?? "";
    const nextText = next?.textContent ?? "";
    const prevNeedsSpace = prevText.length > 0 && !/\s$/.test(prevText);
    const nextNeedsSpace = nextText.length > 0 && NEEDS_SPACE_BEFORE.test(nextText);
    if (prevNeedsSpace && nextNeedsSpace && fn.parentNode) {
      fn.parentNode.insertBefore(doc.createTextNode(" "), fn);
    }
    const anchor = doc.createElement("span");
    anchor.setAttribute("data-verse-footnote", key);
    anchor.setAttribute("data-verse-footnote-content", fn.innerHTML);
    fn.replaceWith(anchor);
  }
}
function addNbspToVerseLabels(doc) {
  doc.querySelectorAll(".yv-vlbl").forEach((label) => {
    const text = label.textContent || "";
    if (!text.endsWith(NON_BREAKING_SPACE)) {
      label.textContent = text + NON_BREAKING_SPACE;
    }
  });
}
function fixIrregularTables(doc) {
  doc.querySelectorAll("table").forEach((table) => {
    const rows = table.querySelectorAll("tr");
    if (rows.length === 0) return;
    let maxColumns = 0;
    rows.forEach((row) => {
      let count = 0;
      row.querySelectorAll("td, th").forEach((cell) => {
        count += parseInt(cell.getAttribute("colspan") || "1", 10);
      });
      maxColumns = Math.max(maxColumns, count);
    });
    if (maxColumns > 1) {
      rows.forEach((row) => {
        const cells = row.querySelectorAll("td, th");
        if (cells.length === 1) {
          const existing = parseInt(cells[0].getAttribute("colspan") || "1", 10);
          if (existing < maxColumns) {
            cells[0].setAttribute("colspan", maxColumns.toString());
          }
        }
      });
    }
  });
}
function transformBibleHtml(html, options) {
  const doc = options.parseHtml(html);
  sanitizeBibleHtmlDocument(doc);
  wrapVerseContent(doc);
  assignFootnoteKeys(doc);
  const footnotes = Array.from(doc.querySelectorAll(".yv-n.f"));
  replaceFootnotesWithAnchors(doc, footnotes);
  addNbspToVerseLabels(doc);
  fixIrregularTables(doc);
  const transformedHtml = options.serializeHtml(doc);
  return { html: transformedHtml };
}
function transformBibleHtmlForBrowser(html) {
  if (typeof globalThis.DOMParser === "undefined") {
    throw new Error("DOMParser is required to transform Bible HTML in browser environments");
  }
  return transformBibleHtml(html, {
    parseHtml: (h) => new DOMParser().parseFromString(h, "text/html"),
    serializeHtml: (doc) => doc.body.innerHTML
  });
}

