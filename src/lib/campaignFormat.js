// Turns the campaign's text (subject excluded) into email-safe HTML. Same plain-text marks as the blog
// (## heading, - list, **bold**, *italic*, [text](link)) plus images:
//   ![describe the picture](/uploads/photo.jpg)      on a line of its own
// Everything is escaped first (src/lib/blogFormat.js); only these marks become HTML. Links may be http(s) or a
// /site/path; images may be a file uploaded in the admin (/uploads/...) or an https address. Anything else is dropped.
// Email clients ignore style sheets, so the styles are written into the tags, and site paths become full addresses.
const BF = require("./blogFormat");

const IMAGE_LINE = /^!\[([^\]\n]*)\]\(([^)\s]+)\)$/;
const UPLOAD = /^\/uploads\/[A-Za-z0-9._-]{1,200}$/;
const HTTPS = /^https:\/\/[^\s"'<>]{1,500}$/;

function imageSrc(url, site) {
  if (UPLOAD.test(url)) return site + url;
  if (HTTPS.test(url)) return url;
  return null;
}

function style(html, site) {
  return html
    .replace(/<p>/g, '<p style="margin:0 0 14px;">')
    .replace(/<h2>/g, '<h2 style="margin:22px 0 10px;font-size:19px;color:#1c2b24;">')
    .replace(/<h3>/g, '<h3 style="margin:18px 0 8px;font-size:16px;color:#1c2b24;">')
    .replace(/<ul>/g, '<ul style="margin:0 0 14px 20px;padding:0;">')
    .replace(/<li>/g, '<li style="margin:0 0 6px;">')
    .replace(/<a href="\/(?!\/)/g, `<a href="${site}/`) // a /site/path link becomes a full address
    .replace(/<a href=/g, '<a style="color:#1c2b24;text-decoration:underline;" href=');
}

function toEmailHtml(text, site) {
  site = String(site || "").replace(/\/+$/, "");
  const out = [];
  let buffer = [];
  const flush = () => { if (buffer.length) { const h = BF.toHtml(buffer.join("\n")); if (h) out.push(style(h, site)); buffer = []; } };
  for (const raw of String(text == null ? "" : text).replace(/\r\n?/g, "\n").split("\n")) {
    const m = IMAGE_LINE.exec(raw.trim());
    if (!m) { buffer.push(raw); continue; }
    flush();
    const src = imageSrc(m[2], site);
    if (src) out.push(`<p style="margin:0 0 14px;"><img src="${BF.esc(src)}" alt="${BF.esc(m[1])}" style="max-width:100%;height:auto;display:block;border:0;border-radius:6px;"></p>`);
  }
  flush();
  return out.join("\n");
}

module.exports = { toEmailHtml, imageSrc };
