/**
 * Cameras Decoded blog article — desktop 3-column enhancement.
 *
 * On viewports >= 1100px, wraps the <article> in a grid with:
 *   Left rail:  4 latest articles (from search-index.json, excluding current)
 *   Right rail: table of contents (from h2s) + share buttons
 *
 * Mobile is untouched — the rails are display:none below 1100px.
 * Safe to include on every blog article page; no-ops if no <article> found.
 */
(function () {
  "use strict";

  // UTM first-touch capture: articles are a search/Facebook landing surface
  // with no master-loader. No Firebase here, so counters queue in
  // localStorage and flush on the next app page; the tag itself stamps signup.
  if (!window.CDUTM && !document.querySelector('script[src*="utm-capture.js"]')) {
    var utmScript = document.createElement("script");
    utmScript.src = "/scripts/utm-capture.js?v=20261230a";
    document.head.appendChild(utmScript);
  }

  var MIN_WIDTH = 1100;
  var INDEX_URL = "/blog/search-index.json";

  function escHtml(s) {
    return String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function slugify(text) {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
  }

  function buildTOC(article) {
    var headings = article.querySelectorAll("h2");
    if (headings.length < 2) return null; // not worth a TOC

    var nav = document.createElement("nav");
    nav.className = "cd-rail-right";
    nav.setAttribute("aria-label", "Table of contents");

    var heading = document.createElement("div");
    heading.className = "cd-rail-heading";
    heading.textContent = "On this page";
    nav.appendChild(heading);

    var list = document.createElement("ul");
    list.className = "cd-toc-list";

    headings.forEach(function (h) {
      if (!h.id) h.id = slugify(h.textContent);
      var li = document.createElement("li");
      var a = document.createElement("a");
      a.href = "#" + h.id;
      a.textContent = h.textContent;
      a.dataset.target = h.id;
      li.appendChild(a);
      list.appendChild(li);
    });
    nav.appendChild(list);

    // Highlight active section on scroll
    var links = list.querySelectorAll("a");
    var observer = new IntersectionObserver(
      function (entries) {
        entries.forEach(function (e) {
          if (e.isIntersecting) {
            links.forEach(function (l) {
              l.classList.toggle("cd-toc-active", l.dataset.target === e.target.id);
            });
          }
        });
      },
      { rootMargin: "-20% 0px -70% 0px" }
    );
    headings.forEach(function (h) {
      observer.observe(h);
    });

    // Share buttons
    var shareLabel = document.createElement("div");
    shareLabel.className = "cd-rail-heading";
    shareLabel.textContent = "Share";
    shareLabel.style.marginTop = "20px";
    nav.appendChild(shareLabel);

    var shareRow = document.createElement("div");
    shareRow.className = "cd-share-row";
    var pageUrl = encodeURIComponent(window.location.href);
    var pageTitle = encodeURIComponent(document.title);
    shareRow.innerHTML =
      '<a class="cd-share-btn" href="https://twitter.com/intent/tweet?url=' +
      pageUrl +
      "&text=" +
      pageTitle +
      '" target="_blank" rel="noopener">X</a>' +
      '<a class="cd-share-btn" href="https://www.facebook.com/sharer/sharer.php?u=' +
      pageUrl +
      '" target="_blank" rel="noopener">Facebook</a>' +
      '<a class="cd-share-btn" href="#" id="cd-copy-link">Copy link</a>';
    nav.appendChild(shareRow);

    shareRow.querySelector("#cd-copy-link").addEventListener("click", function (e) {
      e.preventDefault();
      var done = function () {
        e.target.textContent = "Copied!";
        setTimeout(function () {
          e.target.textContent = "Copy link";
        }, 1500);
      };
      if (navigator.clipboard) {
        navigator.clipboard.writeText(window.location.href).then(done, done);
      } else {
        done();
      }
    });

    return nav;
  }

  function buildLatestRail(currentSlug) {
    var aside = document.createElement("aside");
    aside.className = "cd-rail-left";
    aside.setAttribute("aria-label", "Latest articles");

    var heading = document.createElement("div");
    heading.className = "cd-rail-heading";
    heading.textContent = "Latest field notes";
    aside.appendChild(heading);

    var placeholder = document.createElement("div");
    placeholder.style.cssText = "font-size:12px;color:rgba(232,245,233,.4)";
    placeholder.textContent = "Loading…";
    aside.appendChild(placeholder);

    fetch(INDEX_URL, { credentials: "same-origin", cache: "no-cache" })
      .then(function (r) {
        if (!r.ok) throw new Error("index fetch failed");
        return r.json();
      })
      .then(function (data) {
        placeholder.remove();
        var others = (data.articles || [])
          .filter(function (a) {
            return a.slug !== currentSlug;
          })
          .slice(0, 4);
        others.forEach(function (a) {
          var card = document.createElement("a");
          card.className = "cd-rail-card";
          card.href = a.url;
          card.innerHTML =
            '<div class="cd-rail-card-title">' +
            escHtml(a.title) +
            "</div>" +
            (a.date
              ? '<div class="cd-rail-card-meta">' + escHtml(a.date) + "</div>"
              : "");
          aside.appendChild(card);
        });
        if (!others.length) {
          aside.style.display = "none";
        }
      })
      .catch(function () {
        placeholder.textContent = "";
      });

    return aside;
  }


  /* --- Article template v2: entrance, dek, byline, caption, ending, related --- */

  function buildEntrance() {
    if (document.querySelector(".cd-entrance")) return;
    var bar = document.createElement("header");
    bar.className = "cd-entrance";
    bar.innerHTML =
      '<a class="cd-entrance-brand" href="/">' +
      '<span class="cd-entrance-name">Cameras <span>Decoded</span></span>' +
      '<span class="cd-entrance-tag">Judged blind. Proven nightly.</span></a>' +
      '<a class="cd-entrance-cta" href="/missions.html">Enter tonight\u2019s challenge free</a>';
    document.body.insertBefore(bar, document.body.firstChild);
  }

  function buildDekAndByline(article) {
    var h1 = article.querySelector("h1");
    var metaDesc = document.querySelector('meta[name="description"]');
    if (h1 && metaDesc && metaDesc.content && !article.querySelector(".cd-dek")) {
      var dek = document.createElement("p");
      dek.className = "cd-dek";
      dek.textContent = metaDesc.content;
      h1.insertAdjacentElement("afterend", dek);
    }
    var meta = article.querySelector(".meta");
    if (meta && !meta.querySelector(".cd-byline")) {
      var by = document.createElement("span");
      by.className = "cd-byline";
      by.textContent = "By Cameras Decoded";
      meta.insertBefore(document.createTextNode(" \u00b7 "), meta.firstChild);
      meta.insertBefore(by, meta.firstChild);
    }
  }

  function buildCaption(article) {
    var img = article.querySelector("img.hero-img");
    if (!img || img.closest("figure")) return;
    var caption = img.getAttribute("data-caption") || "";
    var credit = img.getAttribute("data-credit") || "";
    if (!caption && !credit) return;
    var fig = document.createElement("figure");
    fig.className = "cd-hero";
    img.parentNode.insertBefore(fig, img);
    fig.appendChild(img);
    var cap = document.createElement("figcaption");
    cap.className = "cd-caption";
    cap.textContent = caption + (caption && credit ? " " : "") + credit;
    fig.appendChild(cap);
  }

  function buildEnding(article) {
    if (article.querySelector(".cd-ending")) return;
    var sec = document.createElement("section");
    sec.className = "cd-ending";
    sec.innerHTML =
      "<h2>Put your eye to the test</h2>" +
      "<p>Reading builds knowledge. Proof builds reputation. Enter one photo " +
      "tonight, judged blind where no names or followers count, or start " +
      "learning your mirrorless camera from Chapter 1.</p>" +
      '<div class="cd-ending-actions">' +
      '<a class="cd-ending-primary" href="/missions.html">Enter tonight\u2019s challenge free</a>' +
      '<a class="cd-ending-secondary" href="/learn.html">Start Chapter 1 free</a>' +
      "</div>";
    var back = article.querySelector(".back");
    if (back) article.insertBefore(sec, back);
    else article.appendChild(sec);
  }

  function buildRelated(article, currentSlug) {
    if (article.querySelector(".cd-related")) return;
    fetch("/scripts/learn-index.json", { credentials: "same-origin" })
      .then(function (r) { if (!r.ok) throw new Error("index"); return r.json(); })
      .then(function (data) {
        var items = (data.items || []).filter(function (i) { return i.type === "article"; });
        var current = items.filter(function (i) {
          return i.url === "/blog/" + currentSlug + ".html";
        })[0];
        var topics = current && current.topics ? current.topics : [];
        var scored = items
          .filter(function (i) { return i.url !== "/blog/" + currentSlug + ".html"; })
          .map(function (i) {
            var score = (i.topics || []).filter(function (t) {
              return topics.indexOf(t) !== -1;
            }).length;
            return { item: i, score: score };
          })
          .sort(function (a, b) {
            return b.score - a.score ||
              String(b.item.date || "").localeCompare(String(a.item.date || ""));
          })
          .slice(0, 3);
        if (!scored.length) return;
        var sec = document.createElement("section");
        sec.className = "cd-related";
        sec.setAttribute("aria-label", "Related field notes");
        var h = document.createElement("h2");
        h.textContent = "Related field notes";
        sec.appendChild(h);
        scored.forEach(function (s) {
          var a = document.createElement("a");
          a.className = "cd-related-row";
          a.href = s.item.url;
          a.innerHTML =
            (s.item.img ? '<img src="' + escHtml(s.item.img) + '" alt="" loading="lazy">' : "") +
            '<span><span class="cd-related-title">' + escHtml(s.item.title) + "</span>" +
            (s.item.date ? '<span class="cd-related-meta" style="display:block">' + escHtml(new Date(s.item.date + "T12:00:00").toLocaleDateString("en-US",{month:"long",day:"numeric",year:"numeric"})) + "</span>" : "") +
            "</span>";
          sec.appendChild(a);
        });
        var back = article.querySelector(".back");
        if (back) article.insertBefore(sec, back);
        else article.appendChild(sec);
      })
      .catch(function () { /* related is enhancement only */ });
  }

  function enhance() {
    var article = document.querySelector("article");
    if (!article || document.querySelector(".cd-rail-left")) return;

    // Current slug from URL: /blog/some-slug.html
    var m = window.location.pathname.match(/\/blog\/([^/]+)\.html/);
    var currentSlug = m ? m[1] : "";

    buildEntrance();
    buildDekAndByline(article);
    buildCaption(article);
    buildEnding(article);
    buildRelated(article, currentSlug);

    // Fixed-position sidebars — appended to body, no grid needed.
    // The article stays exactly as-is, centered by its own styles.
    var leftRail = buildLatestRail(currentSlug);
    var rightRail = buildTOC(article);

    document.body.appendChild(leftRail);
    if (rightRail) {
      document.body.appendChild(rightRail);
    }
  }

  // Run on load; re-check on resize crossing the breakpoint
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", enhance);
  } else {
    enhance();
  }

  var wasDesktop = window.innerWidth >= MIN_WIDTH;
  window.addEventListener("resize", function () {
    var isDesktop = window.innerWidth >= MIN_WIDTH;
    if (isDesktop && !wasDesktop && !document.querySelector(".cd-rail-left")) {
      enhance();
    }
    wasDesktop = isDesktop;
  });
})();
