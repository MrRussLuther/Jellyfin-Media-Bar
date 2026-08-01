/* PageBackdrop harness -- generated from the sync-page-backdrop branch.
 *
 * Run at http://192.168.11.10:30096/web/ (DIRECT host port, no proxy) so the
 * production rns hero-sync script is not present to fight this for the same
 * DOM. It polls on a 400ms interval and evicts any backdrop layer that is not
 * its own, so testing through watch.russnets.org would measure that fight
 * rather than this patch.
 */
(function () {
  "use strict";

  var sp = window.slideshowPure;
  if (!sp) return console.error("Media Bar not loaded on this page");
  if (document.querySelector(".rns-hero-backdrop"))
    return console.error("rns hero-sync is present -- use the :30096 URL");

  var CONFIG = sp.CONFIG,
    STATE = sp.STATE,
    SlideUtils = sp.SlideUtils,
    SlideCreator = sp.SlideCreator;

  CONFIG.syncPageBackdrop = true;

const PageBackdrop = {
  LAYER_CLASS: "slideshow-page-backdrop",
  observer: null,
  isWriting: false,
  currentItemId: null,

  /**
   * Jellyfin creates .backdropContainer lazily, so it may not exist yet
   * @returns {HTMLElement} The backdrop container
   */
  getOrCreateContainer() {
    let container = document.querySelector(".backdropContainer");
    if (!container) {
      container = SlideUtils.createElement("div", {
        className: "backdropContainer",
      });
      document.body.insertBefore(container, document.body.firstChild);
    }
    return container;
  },

  /**
   * @param {HTMLElement} container - The backdrop container
   * @returns {HTMLElement} Our own backdrop layer, created if needed
   */
  getOrCreateLayer(container) {
    let layer = container.querySelector(`.${this.LAYER_CLASS}`);
    if (!layer || !layer.isConnected) {
      layer = SlideUtils.createElement("div", {
        className: `backdropImage ${this.LAYER_CLASS}`,
      });
      container.appendChild(layer);
    }
    return layer;
  },

  /**
   * Jellyfin runs its own backdrop rotator into the same container: it adds
   * .backdropImage siblings and cycles them on a timer, which paints over
   * whatever we set. While the slideshow owns the screen, keep our layer the
   * only one and make sure it stays last.
   * @param {HTMLElement} container - The backdrop container
   */
  evictForeignLayers(container) {
    const layers = container.querySelectorAll(".backdropImage");
    layers.forEach((layer) => {
      if (!layer.classList.contains(this.LAYER_CLASS)) {
        layer.remove();
      }
    });

    const ours = container.querySelector(`.${this.LAYER_CLASS}`);
    if (ours && ours !== container.lastElementChild) {
      container.appendChild(ours);
    }
  },

  /**
   * Reacts to the rotator instead of polling for it
   */
  startObserver(container) {
    if (this.observer) return;

    this.observer = new MutationObserver(() => {
      // Our own eviction mutates the container, which would re-enter here
      if (this.isWriting) return;

      this.isWriting = true;
      try {
        this.evictForeignLayers(container);
      } finally {
        this.isWriting = false;
      }
    });

    this.observer.observe(container, { childList: true });
  },

  stopObserver() {
    if (!this.observer) return;
    this.observer.disconnect();
    this.observer = null;
  },

  /**
   * Points the page backdrop at the given item
   * @param {string} itemId - Id of the item the slideshow is showing
   */
  update(itemId) {
    if (!CONFIG.syncPageBackdrop) return;

    const item = STATE.slideshow.loadedItems[itemId];
    // Item data arrives with the slide. Until it does, leave the previous
    // backdrop up rather than clearing it, so the page does not flash.
    if (!item) return;

    const src = SlideCreator.buildImageUrl(
      item,
      "Backdrop",
      0,
      STATE.jellyfinData.serverAddress,
      60,
    );
    if (!src) return;

    const container = this.getOrCreateContainer();

    this.isWriting = true;
    try {
      const layer = this.getOrCreateLayer(container);

      if (this.currentItemId !== itemId || layer.style.backgroundImage === "") {
        layer.style.backgroundImage = `url("${src.replace(/"/g, "%22")}")`;
        layer.classList.remove("backdropImageFadeIn");
        // Force a reflow so the fade replays for the new image
        void layer.offsetWidth;
        layer.classList.add("backdropImageFadeIn");
        this.currentItemId = itemId;
      }

      this.evictForeignLayers(container);
    } finally {
      this.isWriting = false;
    }

    document
      .querySelector(".backgroundContainer")
      ?.classList.add("withBackdrop");
    this.startObserver(container);
  },

  /**
   * Hands the backdrop back to Jellyfin
   */
  clear() {
    this.stopObserver();
    this.currentItemId = null;

    document.querySelector(`.${this.LAYER_CLASS}`)?.remove();
    document
      .querySelector(".backgroundContainer")
      ?.classList.remove("withBackdrop");
  },
};

  // Same two call sites the patch edits, applied by wrapping instead.
  var mgr = sp.SlideshowManager;
  var origUpdate = mgr.updateCurrentSlide;
  mgr.updateCurrentSlide = async function (index) {
    var r = await origUpdate.apply(this, arguments);
    PageBackdrop.update(STATE.slideshow.itemIds[STATE.slideshow.currentSlideIndex]);
    return r;
  };

  /* ⚠️ DIVERGENCE FROM THE PATCH, on purpose. The patch calls
   * PageBackdrop.clear() inline inside VisibilityObserver.updateVisibility.
   * A harness cannot reach that call site: VisibilityObserver.init() passed
   * `this.updateVisibility.bind(this)` to its MutationObserver, hashchange and
   * click listeners, so they all hold a reference to the ORIGINAL function and
   * reassigning the property would never fire. Watching the same wasVisible
   * transition from outside tests the same condition. */
  var vis = sp.VisibilityObserver;
  var wasVisible = vis.wasVisible;
  setInterval(function () {
    if (wasVisible && !vis.wasVisible) PageBackdrop.clear();
    wasVisible = vis.wasVisible;
  }, 250);

  window.__pbTest = {
    PageBackdrop: PageBackdrop,
    /* Compare what the slideshow says is featured against what is painted. */
    check: function () {
      var st = STATE.slideshow;
      var id = st.itemIds[st.currentSlideIndex];
      var item = st.loadedItems[id];
      var layer = document.querySelector(".slideshow-page-backdrop");
      var container = document.querySelector(".backdropContainer");
      var expected = item
        ? SlideCreator.buildImageUrl(
            item, "Backdrop", 0, STATE.jellyfinData.serverAddress, 60)
        : null;
      var painted = layer
        ? (layer.style.backgroundImage.match(/url\(["']?([^"')]+)/) || [])[1]
        : null;
      return {
        featuredTitle: item ? item.Name : null,
        featuredId: id,
        layerPresent: !!layer,
        layerIsLast: !!layer && layer === container.lastElementChild,
        // The whole point: 1 means Jellyfin's rotator is not overdrawing us.
        backdropLayerCount: container
          ? container.querySelectorAll(".backdropImage").length
          : 0,
        withBackdrop: !!document.querySelector(
          ".backgroundContainer.withBackdrop"),
        urlsMatch: !!expected && !!painted && painted === expected,
        expected: expected,
        painted: painted,
      };
    },
    next: function () { sp.nextSlide(); },
  };

  PageBackdrop.update(STATE.slideshow.itemIds[STATE.slideshow.currentSlideIndex]);
  console.log("PageBackdrop harness armed. __pbTest.check() / __pbTest.next()");
})();
