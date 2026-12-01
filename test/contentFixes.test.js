// Blog, products (validated edits, cart), uploads and the 404/409/400 error mapping.
// Routes run for real on a local port; prisma is an in-memory fake; EMAIL_ENABLED is off (no mail).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

process.env.JWT_SECRET = "test-secret";
process.env.JWT_EXPIRES_IN = "1h";
delete process.env.EMAIL_ENABLED;

const { emptyDb, install } = require("./helpers/fakePrisma");
const db = emptyDb();
install(db);

const express = require("express");
require("express-async-errors");
const cookieParser = require("cookie-parser");
const jwt = require("jsonwebtoken");
const BF = require("../src/lib/blogFormat");
const { errorHandler } = require("../src/lib/errorHandler");

const app = express();
app.use(express.json());
app.use(cookieParser());
app.use("/api/blog", require("../src/routes/blog"));
app.use("/api/products", require("../src/routes/products"));
app.use("/api/treatments", require("../src/routes/treatments"));
app.use("/api/specialists", require("../src/routes/specialists"));
app.use("/api/staff", require("../src/routes/staff"));
app.use("/api/uploads", require("../src/routes/uploads"));
app.get("/boom/:code", () => { const e = new Error("db says: secret-detail"); e.name = "PrismaClientKnownRequestError"; e.code = req_code; throw e; });
let req_code = "P2025";
app.use(errorHandler);

let base, server;
test.before(async () => { await new Promise((r) => { server = app.listen(0, r); }); base = `http://127.0.0.1:${server.address().port}`; });
test.after(() => server.close());

async function call(method, p, { token, body, form } = {}) {
  const res = await fetch(base + p, {
    method, headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: "Bearer " + token } : {}) },
    body: form || (body ? JSON.stringify(body) : undefined),
  });
  const text = await res.text(); let json = null; try { json = JSON.parse(text); } catch (e) {}
  return { status: res.status, json, text };
}
const tok = (sub, role) => jwt.sign({ sub, role }, process.env.JWT_SECRET, { expiresIn: "1h" });
const SUPER = () => tok("a1", "SUPER_ADMIN");
const STAFF = () => tok("a2", "STAFF");
const SPEC = () => tok("u1", "SPECIALIST");
const C1 = () => tok("c1", "CLIENT");
const C2 = () => tok("c2", "CLIENT");

function reset() {
  for (const k of Object.keys(db)) db[k].length = 0;
  db.member.push({ id: "c1", firstName: "A", lastName: "B", email: "a@x.test", mobile: "1", passwordHash: "H" }, { id: "c2", firstName: "C", lastName: "D", email: "c@x.test", mobile: "2", passwordHash: "H" });
}

// ---------- blog formatting ----------

test("blog formatting turns a few marks into HTML and escapes everything else", () => {
  const html = BF.toHtml("## Title\n\nHello **bold** and *soft* [site](https://example.com/a?x=1&y=2) end.\n\n- one\n- two\n\n### Small");
  assert.match(html, /<h2>Title<\/h2>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>soft<\/em>/);
  assert.match(html, /<a href="https:\/\/example\.com\/a\?x=1&amp;y=2" target="_blank" rel="noopener noreferrer">site<\/a>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(html, /<h3>Small<\/h3>/);
  // nothing the author types can become markup or script
  const evil = BF.toHtml('<script>alert(1)</script> <img src=x onerror=alert(1)> [x](javascript:alert(1)) [y](data:text/html,hi) [z](//evil.test) "quoted" **<b>x</b>**');
  assert.ok(!/<script|<img|<b>/i.test(evil), evil);
  assert.ok(!/href="(javascript|data):/i.test(evil) && !/href="\/\//.test(evil), evil);
  assert.match(evil, /&lt;script&gt;/);
  assert.match(BF.toHtml("[ok](/blog.html)"), /<a href="\/blog\.html"/);
  assert.equal(BF.toHtml(""), "");
  assert.equal(BF.toHtml(null), "");
});

test("automatic excerpt: plain text from the body, cut at a word, with an ellipsis only when cut", () => {
  assert.equal(BF.autoExcerpt("## Hi\n\nShort **text** [here](https://x.test)."), "Hi Short text here.");
  const long = "word ".repeat(100);
  const ex = BF.autoExcerpt(long, 50);
  assert.ok(ex.length <= 52 && ex.endsWith("…") && !ex.includes("**"));
  assert.ok(!ex.slice(0, -1).endsWith(" "));
  assert.equal(BF.autoExcerpt("", 50), "");
  assert.ok(!BF.toPlain("- a\n- b\n\n## c").includes("-") && BF.toPlain("- a\n- b\n\n## c") === "a b c");
});

// ---------- blog routes ----------

const POST = { title: "Winter skin care", author: "Dr Suzanne Gunn", body: "## Hello\n\nThis is the **full** article body about winter skin care and what to do.", imageUrl: "/uploads/photo-1.jpg" };

test("blog admin: Super Admin and Staff manage articles; clients, specialists and visitors cannot", async () => {
  reset();
  for (const [m, p, b] of [["GET", "/api/blog/admin/all"], ["GET", "/api/blog/admin/x"], ["POST", "/api/blog", POST], ["PUT", "/api/blog/x", { title: "t" }], ["PATCH", "/api/blog/x/publish", { isPublished: true }], ["DELETE", "/api/blog/x"]]) {
    assert.equal((await call(m, p, { body: b })).status, 401, `${m} ${p}`);
    for (const t of [C1(), SPEC()]) assert.equal((await call(m, p, { token: t, body: b })).status, 403, `${m} ${p}`);
  }
  for (const t of [SUPER(), STAFF()]) {
    const created = await call("POST", "/api/blog", { token: t, body: POST });
    assert.equal(created.status, 201);
    assert.equal(created.json.isPublished, false); // new articles are drafts
    const id = created.json.id;
    assert.equal((await call("GET", `/api/blog/admin/${id}`, { token: t })).json.body, POST.body);
    assert.equal((await call("PUT", `/api/blog/${id}`, { token: t, body: { title: "Edited title" } })).json.title, "Edited title");
    assert.equal((await call("PUT", `/api/blog/${id}`, { token: t, body: { title: "Edited title" } })).json.author, POST.author); // untouched fields stay
    assert.equal((await call("DELETE", `/api/blog/${id}`, { token: t })).status, 204);
  }
  assert.equal(db.blogPost.length, 0);
});

test("blog validation: title, author and body are required; limits; only uploaded photos", async () => {
  reset();
  const T = SUPER();
  const bad = [
    { ...POST, title: "" }, { ...POST, author: "  " }, { ...POST, body: "" }, { ...POST, title: "x".repeat(201) },
    { ...POST, author: "x".repeat(121) }, { ...POST, excerpt: "x".repeat(501) }, { ...POST, body: "x".repeat(100001) },
    { ...POST, imageUrl: "https://evil.test/x.jpg" }, { ...POST, imageUrl: "/uploads/../secret.png" }, { ...POST, imageUrl: "javascript:alert(1)" },
  ];
  for (const b of bad) { const r = await call("POST", "/api/blog", { token: T, body: b }); assert.equal(r.status, 400); assert.ok(!r.text.includes("evil.test")); }
  assert.equal(db.blogPost.length, 0);
  const noPhoto = await call("POST", "/api/blog", { token: T, body: { ...POST, imageUrl: "" } });
  assert.equal(noPhoto.status, 201); assert.equal(noPhoto.json.imageUrl, null);
  assert.equal((await call("PUT", `/api/blog/${noPhoto.json.id}`, { token: T, body: {} })).status, 400);
  assert.equal((await call("PUT", `/api/blog/${noPhoto.json.id}`, { token: T, body: { title: "" } })).status, 400);
});

test("blog public pages: published articles only, no bodies in the list, excerpt made from the body when blank", async () => {
  reset();
  const T = STAFF();
  const LONG = ["## Intro", "", "Some **opening** words. " + "filler words here ".repeat(40) + "THE-VERY-END"].join("\n");
  const a = (await call("POST", "/api/blog", { token: T, body: { ...POST, body: LONG, title: "Auto excerpt" } })).json;
  const b = (await call("POST", "/api/blog", { token: T, body: { ...POST, body: LONG, title: "Manual excerpt", excerpt: "My own summary." } })).json;
  const draft = (await call("POST", "/api/blog", { token: T, body: { ...POST, body: LONG, title: "Still a draft" } })).json;
  assert.equal((await call("GET", "/api/blog")).json.length, 0); // nothing published yet
  assert.equal((await call("GET", `/api/blog/${a.id}`)).status, 404);
  for (const x of [a, b]) assert.equal((await call("PATCH", `/api/blog/${x.id}/publish`, { token: T, body: { isPublished: true } })).json.isPublished, true);
  const list = await call("GET", "/api/blog");
  assert.equal(list.status, 200); assert.equal(list.json.length, 2);
  assert.ok(!list.text.includes("Still a draft"));
  assert.ok(!list.text.includes("THE-VERY-END")); // the list never carries the whole body
  assert.deepEqual(Object.keys(list.json[0]).sort(), ["author", "excerpt", "id", "imageUrl", "publishedAt", "title"]);
  const byTitle = Object.fromEntries(list.json.map((p) => [p.title, p]));
  assert.equal(byTitle["Manual excerpt"].excerpt, "My own summary.");
  assert.match(byTitle["Auto excerpt"].excerpt, /^Intro Some opening words\. filler words here/);
  assert.ok(byTitle["Auto excerpt"].excerpt.length <= 201 && byTitle["Auto excerpt"].excerpt.endsWith("…"));
  assert.ok(!byTitle["Auto excerpt"].excerpt.includes("**") && !byTitle["Auto excerpt"].excerpt.includes("##"));
  const one = await call("GET", `/api/blog/${a.id}`);
  assert.equal(one.json.body, LONG); assert.equal(one.json.author, POST.author); assert.equal(one.json.imageUrl, POST.imageUrl);
  assert.ok(!("isPublished" in one.json));
  assert.equal((await call("GET", `/api/blog/${draft.id}`)).status, 404); // a draft is not public
  // editing the body updates an automatic excerpt, and unpublishing hides the article again
  await call("PUT", `/api/blog/${a.id}`, { token: T, body: { body: "Completely new text." } });
  assert.equal((await call("GET", `/api/blog/${a.id}`)).json.excerpt, "Completely new text.");
  await call("PATCH", `/api/blog/${a.id}/publish`, { token: T, body: { isPublished: false } });
  assert.equal((await call("GET", `/api/blog/${a.id}`)).status, 404);
  assert.equal((await call("GET", "/api/blog")).json.length, 1);
  const first = db.blogPost.find((p) => p.id === b.id).publishedAt;
  await call("PATCH", `/api/blog/${b.id}/publish`, { token: T, body: { isPublished: false } });
  await call("PATCH", `/api/blog/${b.id}/publish`, { token: T, body: { isPublished: true } });
  assert.equal(String(db.blogPost.find((p) => p.id === b.id).publishedAt), String(first)); // the first publication date is kept
  assert.equal((await call("GET", "/api/blog/admin/all", { token: T })).json.length, 3); // admin sees drafts too
});

// ---------- not found / linked / too long ----------

test("deleting or editing something that does not exist is a 404, not a 500", async () => {
  reset();
  const S = SUPER();
  for (const p of ["/api/products/nope", "/api/treatments/nope", "/api/specialists/nope", "/api/staff/nope", "/api/blog/nope"]) {
    const t = p.includes("/blog/") ? STAFF() : S;
    const r = await call("DELETE", p, { token: t });
    assert.equal(r.status, 404, `DELETE ${p} gave ${r.status}`);
    assert.match(r.json.error, /could not find|not found/i);
  }
  assert.equal((await call("PUT", "/api/products/nope", { token: S, body: { name: "x" } })).status, 404);
  assert.equal((await call("PUT", "/api/blog/nope", { token: S, body: { title: "x" } })).status, 404);
  assert.equal((await call("PUT", "/api/treatments/nope", { token: S, body: { name: "x" } })).status, 404);
});

test("the error handler maps database errors without leaking details", async () => {
  for (const [code, status] of [["P2025", 404], ["P2003", 409], ["P2000", 400], ["P9999", 500]]) {
    req_code = code;
    const r = await call("GET", "/boom/x");
    assert.equal(r.status, status, code);
    assert.ok(!r.text.includes("secret-detail"), code);
  }
});

// ---------- products ----------

const PRODUCT = { name: "Serum", category: "Skincare", weightValue: 30, weightUnit: "GRAMS", priceUsd: 45, description: "A serum.", images: ["/uploads/p1.jpg"] };

test("product edits are validated and only the fields sent change; bad input is a clear 400, never a 500", async () => {
  reset();
  const S = SUPER();
  const made = await call("POST", "/api/products", { token: S, body: PRODUCT });
  assert.equal(made.status, 201);
  const id = made.json.id;
  const put = (b) => call("PUT", `/api/products/${id}`, { token: S, body: b });
  // the cases that used to be a bare 500 (or silently corrupted the row)
  for (const bad of [
    { weightValue: "abc" }, { weightValue: -1 }, { priceUsd: NaN }, { priceUsd: "x" },
    { weightUnit: "OUNCES" }, { name: "" }, { name: "x".repeat(192) }, { category: " " }, { description: "" },
    { images: "not a list" }, { images: [5] }, { images: ["/uploads/" + "a".repeat(200) + ".jpg"] },
    // the optional measurement: a bad unit, a size that is not a number, and one of the pair on its own
    { unit: "OUNCES" }, { sizeValue: "abc", unit: "ml" }, { sizeValue: 0, unit: "ml" }, { sizeValue: -5, unit: "ml" },
    { sizeValue: 50, unit: "" }, { sizeValue: "", unit: "ml" },
  ]) {
    const r = await put(bad);
    assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 60));
    assert.equal(typeof r.json.error, "string");
  }
  assert.deepEqual({ n: db.product[0].name, w: db.product[0].weightValue, u: db.product[0].weightUnit }, { n: "Serum", w: 30, u: "GRAMS" }); // nothing was changed by the refused edits
  assert.equal((await put({})).status, 400);
  // partial edit: only what was sent changes; unknown fields (id, createdAt, anything) are ignored
  const ok = await put({ priceUsd: "49.5", weightValue: "12.5", id: "other", createdAt: "2000-01-01", bogus: 1 });
  assert.equal(ok.status, 200);
  assert.equal(db.product[0].priceUsd, 49.5); assert.equal(db.product[0].weightValue, 12.5);
  assert.equal(db.product[0].id, id); assert.equal(db.product[0].name, "Serum"); assert.ok(!("bogus" in db.product[0]));
  // removing the photo is a valid edit
  assert.equal((await put({ images: [] })).status, 200);
  assert.equal(db.product[0].images, "[]");
  // create is validated the same way
  assert.equal((await call("POST", "/api/products", { token: S, body: { ...PRODUCT, weightValue: "x" } })).status, 400);
  assert.equal((await call("PUT", `/api/products/${id}`, { token: STAFF(), body: { name: "Hacked" } })).status, 403);
});

test("product descriptions: long ones are accepted (about 10,000 words); only a huge one is refused, with a message", async () => {
  reset();
  const S = SUPER();
  const long = ("word ".repeat(9000)).trim(); // about 9,000 words, 44,999 characters
  const made = await call("POST", "/api/products", { token: S, body: { ...PRODUCT, description: long } });
  assert.equal(made.status, 201);
  assert.equal(db.product[0].description.length, long.length);
  const edit = await call("PUT", `/api/products/${made.json.id}`, { token: S, body: { description: long + " more" } });
  assert.equal(edit.status, 200);
  const huge = await call("PUT", `/api/products/${made.json.id}`, { token: S, body: { description: "x".repeat(70000) } });
  assert.equal(huge.status, 400); assert.match(huge.json.error, /too long/);
});

// ---------- cart ----------

test("cart: add, merge duplicates, change quantity, remove, totals in cents, own cart only", async () => {
  reset();
  db.product.push({ id: "p1", name: "Serum", priceUsd: 10.1, images: "[]" }, { id: "p2", name: "Cream", priceUsd: 0.1, images: '["/uploads/c.jpg"]' });
  assert.equal((await call("GET", "/api/products/cart")).status, 401);
  assert.equal((await call("POST", "/api/products/cart/add", { body: { productId: "p1" } })).status, 401);
  assert.equal((await call("GET", "/api/products/cart", { token: SUPER() })).status, 403);
  assert.deepEqual((await call("GET", "/api/products/cart", { token: C1() })).json, { items: [], count: 0, subtotalUsd: 0 });

  const a1 = await call("POST", "/api/products/cart/add", { token: C1(), body: { productId: "p1", quantity: 2 } });
  assert.equal(a1.status, 201); assert.equal(a1.json.items.length, 1); assert.equal(a1.json.count, 2);
  const a2 = await call("POST", "/api/products/cart/add", { token: C1(), body: { productId: "p1" } }); // same product again
  assert.equal(a2.json.items.length, 1); assert.equal(a2.json.items[0].quantity, 3); // merged, not a second line
  await call("POST", "/api/products/cart/add", { token: C1(), body: { productId: "p2", quantity: 3 } });
  const cart = await call("GET", "/api/products/cart", { token: C1() });
  assert.equal(cart.json.count, 6);
  assert.equal(cart.json.subtotalUsd, 30.6); // 3 x 10.10 + 3 x 0.10, added up in cents (no 30.599999...)
  assert.deepEqual(cart.json.items.map((i) => i.lineUsd).sort(), [0.3, 30.3]);
  assert.deepEqual(Object.keys(cart.json.items[0].product).sort(), ["id", "images", "name", "priceUsd"]);
  assert.ok(!cart.text.includes("memberId") && !cart.text.includes("cartToken"));
  assert.equal((await call("POST", "/api/products/cart/add", { token: C1(), body: { productId: "nope" } })).status, 400);

  const line = cart.json.items.find((i) => i.product.id === "p1");
  for (const q of [0, -1, 100, 1.5, "2", null]) assert.equal((await call("PATCH", `/api/products/cart/items/${line.id}`, { token: C1(), body: { quantity: q } })).status, 400, String(q));
  const patched = await call("PATCH", `/api/products/cart/items/${line.id}`, { token: C1(), body: { quantity: 5 } });
  assert.equal(patched.status, 200); assert.equal(patched.json.items.find((i) => i.id === line.id).quantity, 5);
  // another client cannot touch this line (it is a 404 for them), and their own cart is separate
  assert.equal((await call("PATCH", `/api/products/cart/items/${line.id}`, { token: C2(), body: { quantity: 1 } })).status, 404);
  assert.equal((await call("DELETE", `/api/products/cart/items/${line.id}`, { token: C2() })).status, 404);
  assert.equal((await call("GET", "/api/products/cart", { token: C2() })).json.count, 0);
  const removed = await call("DELETE", `/api/products/cart/items/${line.id}`, { token: C1() });
  assert.equal(removed.status, 200); assert.equal(removed.json.items.length, 1); assert.equal(removed.json.count, 3);
  assert.equal((await call("DELETE", `/api/products/cart/items/${line.id}`, { token: C1() })).status, 404); // already gone
  // quantity is capped at 99
  await call("POST", "/api/products/cart/add", { token: C1(), body: { productId: "p2", quantity: 98 } });
  assert.equal((await call("GET", "/api/products/cart", { token: C1() })).json.items[0].quantity, 99);
});

// ---------- uploads ----------

test("uploads: Staff may upload blog photos; the stored extension follows the real image type", async () => {
  reset();
  assert.equal((await call("POST", "/api/uploads", { token: C1() })).status, 403);
  assert.equal((await call("POST", "/api/uploads", { token: SPEC() })).status, 403);
  assert.equal((await call("POST", "/api/uploads")).status, 401);
  assert.equal((await call("POST", "/api/uploads", { token: STAFF() })).status, 400); // allowed in, but no file sent
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const form = new FormData();
  form.append("image", new Blob([png], { type: "image/png" }), "evil.html");
  const r = await call("POST", "/api/uploads", { token: STAFF(), form });
  assert.equal(r.status, 201);
  assert.match(r.json.url, /^\/uploads\/[0-9]+-[0-9a-f]{32}\.png$/); // .png from the image type, not ".html" from the filename
  fs.unlinkSync(path.join("uploads", path.basename(r.json.url)));
  const bad = new FormData();
  bad.append("image", new Blob(["<html>"], { type: "text/html" }), "x.png");
  const rb = await call("POST", "/api/uploads", { token: SUPER(), form: bad });
  assert.equal(rb.status, 400);
});

// ---------- product measurement and the 25-word shop card description (added 2026-12-01) ----------

const ProductFormat = require("../public/js/product-format.js");

test("product measurement: optional size and unit are saved, cleared together, and shown as '50 ml'", async () => {
  reset();
  const S = SUPER();
  // No measurement at all: both fields stay empty and the product still saves.
  const bare = await call("POST", "/api/products", { token: S, body: { name: "Mask", category: "Skincare", priceUsd: 20, description: "A mask.", images: [] } });
  assert.equal(bare.status, 201);
  assert.equal(bare.json.unit, null);
  assert.equal(bare.json.sizeValue, null);
  assert.equal(ProductFormat.measurement(bare.json), "");

  // With a measurement. The unit is stored lower case whatever case it arrives in.
  const made = await call("POST", "/api/products", { token: S, body: { name: "Serum", category: "Skincare", priceUsd: 45, description: "A serum.", images: [], sizeValue: "50", unit: "ML" } });
  assert.equal(made.status, 201);
  assert.equal(made.json.unit, "ml");
  assert.equal(made.json.sizeValue, 50);
  assert.equal(ProductFormat.measurement(made.json), "50 ml");

  // Clearing the measurement is a valid edit; both go back to empty together.
  const cleared = await call("PUT", `/api/products/${made.json.id}`, { token: S, body: { sizeValue: "", unit: "" } });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.unit, null);
  assert.equal(cleared.json.sizeValue, null);

  // Every unit on the admin dropdown is accepted, and nothing else is.
  for (const u of ProductFormat.UNITS) {
    const r = await call("PUT", `/api/products/${made.json.id}`, { token: S, body: { sizeValue: 1, unit: u.code } });
    assert.equal(r.status, 200, u.code);
    assert.equal(r.json.unit, u.code);
  }
  for (const u of ["oz", "pint", "ML/L", "1"]) {
    assert.equal((await call("PUT", `/api/products/${made.json.id}`, { token: S, body: { sizeValue: 1, unit: u } })).status, 400, u);
  }
  // Only a Super Admin can set it.
  assert.equal((await call("PUT", `/api/products/${made.json.id}`, { token: STAFF(), body: { sizeValue: 2, unit: "l" } })).status, 403);
});

test("product measurement falls back to the retired weight pair, so products saved before it still read", () => {
  assert.equal(ProductFormat.measurement({ weightValue: 30, weightUnit: "GRAMS" }), "30 g");
  assert.equal(ProductFormat.measurement({ weightValue: 2, weightUnit: "KG" }), "2 kg");
  assert.equal(ProductFormat.measurement({ weightValue: 1.5, weightUnit: "LITER" }), "1.5 l");
  // The new fields win when both are present.
  assert.equal(ProductFormat.measurement({ sizeValue: 50, unit: "ml", weightValue: 30, weightUnit: "GRAMS" }), "50 ml");
  // Nothing usable gives nothing at all, never "null undefined".
  assert.equal(ProductFormat.measurement({ weightValue: null, weightUnit: null }), "");
  assert.equal(ProductFormat.measurement({}), "");
  assert.equal(ProductFormat.measurement(null), "");
});

test("shop card descriptions are cut to 25 words with an ellipsis; the full text is untouched", () => {
  const words = (n) => Array.from({ length: n }, (_, i) => `word${i + 1}`).join(" ");
  const short = words(25);
  assert.equal(ProductFormat.shortDescription(short), short, "exactly 25 words is left alone");
  assert.equal(ProductFormat.shortDescription(words(24)), words(24));
  const cut = ProductFormat.shortDescription(words(26));
  assert.equal(cut, words(25) + "...");
  assert.equal(cut.replace("...", "").trim().split(/\s+/).length, 25);
  // Line breaks and runs of spaces do not count as words.
  assert.equal(ProductFormat.shortDescription("one\n\ntwo   three"), "one two three");
  assert.equal(ProductFormat.shortDescription(""), "");
  assert.equal(ProductFormat.shortDescription(null), "");
});
