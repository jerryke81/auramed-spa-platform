/**
 * The site's top menu and footer for pages that do not carry their own copy (blog, cart, product page).
 * Put <div id="siteHeader" data-active="shop"></div> and <div id="siteFooter"></div> in the page and
 * load /css/site-chrome.css. The links match the rest of the site.
 */
(function () {
  var active = (document.getElementById("siteHeader") || { dataset: {} }).dataset.active || "";
  var on = function (k) { return active === k ? ' style="color: var(--accent);"' : ""; };

  var header =
    '<header>' +
      '<a href="index.html" class="logo">AURAMED<span>Spa &amp; Wellness</span></a>' +
      '<nav><ul>' +
        '<li><a href="who-we-are.html">Who We Are</a></li>' +
        '<li><a href="treatments.html">Treatments</a></li>' +
        '<li><a href="shop.html"' + on("shop") + '>Shop</a></li>' +
        '<li class="dropdown"><a href="blog.html"' + on("blog") + '>Matrix &#9662;</a>' +
          '<div class="dropdown-menu">' +
            '<a href="blog.html">Blog</a><a href="#">FAQs</a><a href="#">Terms</a><a href="results.html">Our Results</a>' +
          '</div></li>' +
        '<li><a href="team.html">Our Team</a></li>' +
        '<li><a href="contact.html">Get In Touch</a></li>' +
      '</ul></nav>' +
      '<a href="appointment.html" class="cta-btn" style="width: auto;">Book Appointment</a>' +
    '</header>';

  var footer =
    '<footer>' +
      '<div class="footer-grid">' +
        '<div class="footer-brand"><h3>AURAMED</h3><p>Setting a premium standard in clinical medspa environments through plant-powered biological treatments and meticulous precision.</p></div>' +
        '<div class="footer-column"><h4>Navigation</h4><ul>' +
          '<li><a href="who-we-are.html">Who We Are</a></li><li><a href="treatments.html">Treatments</a></li>' +
          '<li><a href="shop.html">Shop Products</a></li><li><a href="appointment.html">Online Booking</a></li>' +
        '</ul></div>' +
        '<div class="footer-column"><h4>Matrix</h4><ul>' +
          '<li><a href="blog.html">Blog</a></li><li><a href="#">FAQs</a></li>' +
          '<li><a href="results.html">Our Results</a></li><li><a href="#">Terms of Care</a></li>' +
        '</ul></div>' +
        '<div class="footer-newsletter"><h4>Get In Touch</h4><p>Questions about a treatment or an order? We are happy to help.</p>' +
          '<a href="contact.html" class="cta-btn" style="width:auto;">Contact Us</a></div>' +
      '</div>' +
      '<div class="footer-bottom"><p>&copy; 2026 AuraMed Spa &amp; Wellness.</p><p>Privacy Policy &nbsp;&middot;&nbsp; Terms of Service</p></div>' +
    '</footer>';

  var h = document.getElementById("siteHeader"); if (h) h.outerHTML = header;
  var f = document.getElementById("siteFooter"); if (f) f.outerHTML = footer;
})();
