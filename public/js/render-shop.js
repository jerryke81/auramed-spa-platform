/**
 * Renders product cards into .shop-grid from GET /api/products.
 * Needs /js/product-format.js for the size and the 25-word description.
 * The card shows a short description only: the full text is on the product's View page.
 * Note: the previous static build had a "Skin Type" meta field per product
 * that isn't part of the Product model — dropped here rather than invented.
 */
(function () {
  // The first uploaded photo, or the neutral placeholder when none has been uploaded yet.
  function firstImage(images) {
    return window.SiteImages ? SiteImages.first(images) : "/images/placeholder.svg";
  }

  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  // "50 ml", or nothing at all when no size and unit have been saved for the product.
  const measure = (p) => ProductFormat.measurement(p);

  function cardHtml(p) {
    return `
      <article class="product-card">
        <div class="product-image-box">
          <img src="${firstImage(p.images)}" alt="${esc(p.name)}">
        </div>
        <div class="product-details-box">
          <span class="product-tag">Category: ${esc(p.category)}</span>
          <h2>${esc(p.name)}</h2>
          ${measure(p) ? `<div class="product-meta-strip">
            <div class="meta-item"><span class="meta-label">Size</span><span class="meta-value">${esc(measure(p))}</span></div>
          </div>` : ""}
          <p class="product-description">${esc(ProductFormat.shortDescription(p.description))}</p>
          <div class="product-price">$${p.priceUsd}</div>
          <div class="product-actions">
            ${p.stock === 0 ? '<span class="cta-btn" style="opacity:0.5;cursor:default;" aria-disabled="true">Out of stock</span>' : `<a href="#" class="cta-btn" onclick="addToCart('${p.id}'); return false;">Add to Cart</a>`}
            <a href="product-detail.html?id=${p.id}" class="cta-btn outline-btn">View Details</a>
          </div>
        </div>
      </article>`;
  }

  // A short message with a link to the cart, instead of a pop-up.
  function toast(text, withLink) {
    let t = document.getElementById("cartToast");
    if (!t) {
      t = document.createElement("div"); t.id = "cartToast";
      t.style.cssText = "position:fixed;left:50%;bottom:90px;transform:translateX(-50%);background:#1c2b24;color:#fff;padding:0.9rem 1.4rem;font-size:0.92rem;z-index:10000;box-shadow:0 8px 30px rgba(0,0,0,.25);max-width:90vw;";
      document.body.appendChild(t);
    }
    t.textContent = text + " ";
    if (withLink) { const a = document.createElement("a"); a.href = "cart.html"; a.textContent = "View your cart"; a.style.cssText = "color:#d4af37;text-decoration:underline;"; t.appendChild(a); }
    t.style.display = "block";
    clearTimeout(t._timer); t._timer = setTimeout(() => { t.style.display = "none"; }, 6000);
  }

  // The cart belongs to a logged-in client (no guest cart). Logged-out visitors
  // are sent to log in or register and come straight back to this page.
  window.addToCart = async function (productId) {
    if (!MemberAuth.requireAuth()) return;
    try {
      const cart = await MemberAuth.authFetch("/api/products/cart/add", {
        method: "POST",
        body: JSON.stringify({ productId, quantity: 1 }),
      });
      window.dispatchEvent(new CustomEvent("cart-changed", { detail: { count: cart.count } }));
      toast("Added to your cart.", true);
    } catch (err) {
      if (err.sessionEnded) return MemberAuth.goToLogin();
      toast(/out of stock/i.test(err.message || "") ? err.message : "We could not add that to your cart. Please try again.", false);
    }
  };

  document.addEventListener("DOMContentLoaded", async function () {
    const grid = document.querySelector(".shop-grid");
    const emptyMsg = document.getElementById("emptyMsg");
    if (!grid) return;

    try {
      const res = await fetch("/api/products");
      const products = await res.json();
      if (!products.length) {
        emptyMsg.style.display = "block";
        return;
      }
      emptyMsg.style.display = "none";
      grid.insertAdjacentHTML("beforeend", products.map(cardHtml).join(""));
    } catch (err) {
      console.error("Failed to load products:", err);
      emptyMsg.textContent = "Couldn't load products right now — please refresh.";
      emptyMsg.style.display = "block";
    }
  });
})();
