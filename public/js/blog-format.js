/**
 * Basic formatting for blog posts, shared by the browser (blog page, admin preview) and the server
 * (automatic excerpts). Authors write plain text with a few marks; everything is escaped first, then
 * only these marks become HTML, so a post can never inject markup or script.
 *
 *   ## Heading        ### Smaller heading
 *   - list item       (consecutive lines make one list)
 *   **bold**   *italic*   [link text](https://example.com)   (links: http, https or a /site/path only)
 *   A blank line starts a new paragraph.
 */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.BlogFormat = factory();
})(this, function () {
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  // Inline marks on text that is ALREADY escaped.
  function inline(escaped) {
    let t = escaped.replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (m, label, url) => {
      // The URL was escaped with the rest of the text, so quotes and angle brackets are already harmless.
      if (!/^(https?:\/\/|\/(?!\/))/.test(url)) return label;
      return `<a href="${url}" target="_blank" rel="noopener noreferrer">${label}</a>`;
    });
    t = t.replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>");
    t = t.replace(/\*([^*\n]+)\*/g, "<em>$1</em>");
    return t;
  }

  function toHtml(text) {
    const lines = String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n");
    const out = [];
    let para = [];
    let list = [];
    const flushPara = () => { if (para.length) { out.push("<p>" + inline(esc(para.join(" "))) + "</p>"); para = []; } };
    const flushList = () => { if (list.length) { out.push("<ul>" + list.map((i) => "<li>" + inline(esc(i)) + "</li>").join("") + "</ul>"); list = []; } };
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) { flushPara(); flushList(); continue; }
      let m;
      if ((m = /^(#{2,3})\s+(.+)$/.exec(line))) {
        flushPara(); flushList();
        const tag = m[1].length === 2 ? "h2" : "h3";
        out.push(`<${tag}>${inline(esc(m[2]))}</${tag}>`);
      } else if ((m = /^[-*]\s+(.+)$/.exec(line))) {
        flushPara(); list.push(m[1]);
      } else {
        flushList(); para.push(line);
      }
    }
    flushPara(); flushList();
    return out.join("\n");
  }

  // The text without any marks, whitespace collapsed.
  function toPlain(text) {
    return String(text == null ? "" : text)
      .replace(/\r\n?/g, "\n")
      .replace(/^\s*#{2,3}\s+/gm, "")
      .replace(/^\s*[-*]\s+/gm, "")
      .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, "$1")
      .replace(/\*\*([^*\n]+)\*\*/g, "$1")
      .replace(/\*([^*\n]+)\*/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
  }

  // A short excerpt made from the body: up to `max` characters, cut at a word boundary.
  function autoExcerpt(body, max) {
    max = max || 200;
    const plain = toPlain(body);
    if (plain.length <= max) return plain;
    const cut = plain.slice(0, max);
    const at = cut.lastIndexOf(" ");
    return (at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s.,;:!?-]+$/, "") + "…";
  }

  return { toHtml, toPlain, autoExcerpt, esc };
});
