/**
 * One neutral placeholder for any photo that is missing or fails to load, so the site never shows a
 * broken-image icon or a stock photo. Photos are uploaded in the admin (specialists, products,
 * treatments, blog); until one is, this placeholder is shown. Load this in <head>, before the images.
 */
(function () {
  var PH = "/images/placeholder.svg";

  function use(img) {
    if (!img || img.getAttribute("src") === PH || img.getAttribute("data-ph") === "1") return;
    img.setAttribute("data-ph", "1");
    img.src = PH;
    img.classList.add("is-placeholder");
  }

  // The first photo of a stored list (a JSON string such as '["/uploads/a.jpg"]' or an array), or the placeholder.
  function first(images) {
    try {
      var list = Array.isArray(images) ? images : JSON.parse(images || "[]");
      return (list && typeof list[0] === "string" && list[0]) || PH;
    } catch (e) { return PH; }
  }

  // Image load errors do not bubble, so listen in the capture phase for every <img> on the page.
  document.addEventListener("error", function (e) {
    if (e.target && e.target.tagName === "IMG") use(e.target);
  }, true);

  // Images that already failed before this script got going.
  document.addEventListener("DOMContentLoaded", function () {
    Array.prototype.forEach.call(document.images, function (img) {
      if (img.complete && img.naturalWidth === 0 && img.getAttribute("src")) use(img);
    });
  });

  window.SiteImages = { placeholder: PH, first: first, use: use };
})();
