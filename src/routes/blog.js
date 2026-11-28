// Blog. Public: published articles only (list without bodies, one full article). Admin (Super Admin and
// Staff): list everything, add, edit, delete, publish and unpublish.
const express = require("express");
const prisma = require("../lib/prisma");
const { requireAuth, requireRole } = require("../middleware/auth");
const { autoExcerpt } = require("../lib/blogFormat");

const router = express.Router();
const ADMIN = [requireAuth, requireRole("SUPER_ADMIN", "STAFF")];

const L = { title: 200, author: 120, excerpt: 500, body: 100000 };
const IMAGE_RE = /^\/uploads\/[A-Za-z0-9._-]{1,200}$/; // only files uploaded through the admin

// Checks what the admin sent. partial = true for edits (only the fields sent are checked and changed).
// Returns { data } or { error }; messages never echo the input.
function parsePost(b, partial) {
  b = b || {};
  const data = {};
  const text = (key, label, max, required) => {
    if (b[key] === undefined && partial) return null;
    const v = typeof b[key] === "string" ? b[key].trim() : "";
    if (!v && required) return `Please add ${label}.`;
    if (v.length > max) return `The ${label} can be up to ${max.toLocaleString("en-US")} characters.`;
    data[key] = v;
    return null;
  };
  const err = text("title", "a title", L.title, true) || text("author", "an author", L.author, true) || text("body", "the article text", L.body, true);
  if (err) return { error: err };
  if (b.excerpt !== undefined || !partial) {
    const v = typeof b.excerpt === "string" ? b.excerpt.trim() : "";
    if (v.length > L.excerpt) return { error: `The excerpt can be up to ${L.excerpt} characters.` };
    data.excerpt = v || null; // blank means "make it from the body"
  }
  if (b.imageUrl !== undefined || !partial) {
    const v = typeof b.imageUrl === "string" ? b.imageUrl.trim() : "";
    if (v && !IMAGE_RE.test(v)) return { error: "Please upload the photo again." };
    data.imageUrl = v || null;
  }
  return { data };
}

// What the public sees: no draft state, and the excerpt is made from the body when none was written.
const excerptOf = (p) => p.excerpt || autoExcerpt(p.body);
function publicCard(p) {
  return { id: p.id, title: p.title, author: p.author, imageUrl: p.imageUrl || null, excerpt: excerptOf(p), publishedAt: p.publishedAt };
}
function publicArticle(p) {
  return { ...publicCard(p), body: p.body };
}
function adminRow(p) {
  return { id: p.id, title: p.title, author: p.author, imageUrl: p.imageUrl || null, excerpt: p.excerpt || null, isPublished: !!p.isPublished, publishedAt: p.publishedAt || null, updatedAt: p.updatedAt || null };
}

// ---- Public ----
router.get("/", async (req, res) => {
  const posts = await prisma.blogPost.findMany({ where: { isPublished: true }, orderBy: { publishedAt: "desc" } });
  res.json(posts.map(publicCard));
});

// ---- Admin (literal paths before /:id) ----
router.get("/admin/all", ...ADMIN, async (req, res) => {
  const posts = await prisma.blogPost.findMany({ orderBy: { createdAt: "desc" } });
  res.json(posts.map(adminRow));
});

router.get("/admin/:id", ...ADMIN, async (req, res) => {
  const p = await prisma.blogPost.findUnique({ where: { id: req.params.id } });
  if (!p) return res.status(404).json({ error: "We could not find that article." });
  res.json({ ...adminRow(p), body: p.body });
});

router.post("/", ...ADMIN, async (req, res) => {
  const r = parsePost(req.body, false);
  if (r.error) return res.status(400).json({ error: r.error });
  const wantPublished = !!(req.body && req.body.isPublished === true);
  const post = await prisma.blogPost.create({
    data: { ...r.data, isPublished: wantPublished, publishedAt: wantPublished ? new Date() : null },
  });
  res.status(201).json({ ...adminRow(post), body: post.body });
});

router.put("/:id", ...ADMIN, async (req, res) => {
  const r = parsePost(req.body, true);
  if (r.error) return res.status(400).json({ error: r.error });
  if (!Object.keys(r.data).length) return res.status(400).json({ error: "There was nothing to change." });
  const post = await prisma.blogPost.update({ where: { id: req.params.id }, data: r.data }); // a missing article is a 404 (see errorHandler)
  res.json({ ...adminRow(post), body: post.body });
});

router.patch("/:id/publish", ...ADMIN, async (req, res) => {
  const existing = await prisma.blogPost.findUnique({ where: { id: req.params.id } });
  if (!existing) return res.status(404).json({ error: "We could not find that article." });
  const on = !!(req.body && req.body.isPublished === true);
  const post = await prisma.blogPost.update({
    where: { id: existing.id },
    data: { isPublished: on, publishedAt: on && !existing.publishedAt ? new Date() : existing.publishedAt }, // keeps the first publication date
  });
  res.json(adminRow(post));
});

router.delete("/:id", ...ADMIN, async (req, res) => {
  await prisma.blogPost.delete({ where: { id: req.params.id } }); // a missing article is a 404 (see errorHandler)
  res.status(204).send();
});

// ---- Public: one article (after the literal paths above) ----
router.get("/:id", async (req, res) => {
  const p = await prisma.blogPost.findUnique({ where: { id: req.params.id } });
  if (!p || !p.isPublished) return res.status(404).json({ error: "We could not find that article." });
  res.json(publicArticle(p));
});

module.exports = router;
module.exports.parsePost = parsePost;
