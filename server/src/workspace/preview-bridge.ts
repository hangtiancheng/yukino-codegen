// Injected into built HTML by the isolated static preview service.
export const previewBridge = `(function () {
  let isEditMode = false;
  let currentHoverElement = null;
  let currentSelectedElement = null;
  let frame = null;
  let layer = null;
  let hoverBox;
  let selectedBox;

  // Keep outlines inside the viewport and outside the app's style and layout trees.
  function createLayer() {
    if (layer) return;
    layer = document.createElement("div");
    layer.setAttribute("aria-hidden", "true");
    const shadow = layer.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent =
      ":host { all: initial !important; position: fixed !important; inset: 0 !important;" +
      " pointer-events: none !important; z-index: 2147483647 !important; overflow: hidden !important; }" +
      "div { position: absolute; box-sizing: border-box; border: 2px dashed #1683ef;" +
      " background: rgba(22,131,239,.07); box-shadow: inset 0 0 0 1px white; }" +
      "div:last-of-type { border: 3px solid #16a34a; background: rgba(22,163,74,.09); }" +
      "span { position: absolute; top: 12px; right: 12px; padding: 8px 12px; border-radius: 6px;" +
      " background: #1264b5; color: white; font: 13px system-ui; }";
    hoverBox = document.createElement("div");
    selectedBox = document.createElement("div");
    hoverBox.hidden = selectedBox.hidden = true;
    const tip = document.createElement("span");
    tip.textContent = "Hover to inspect, click to select";
    shadow.append(style, hoverBox, selectedBox, tip);
    setTimeout(() => tip.remove(), 3000);
    document.documentElement.appendChild(layer);
  }

  function position(box, element) {
    if (!element || !element.isConnected) {
      if (!box.hidden) box.hidden = true;
      return null;
    }
    const rect = element.getBoundingClientRect();
    const hidden = !rect.width && !rect.height;
    if (box.hidden !== hidden) box.hidden = hidden;
    box.style.transform = "translate(" + rect.left + "px," + rect.top + "px)";
    box.style.width = rect.width + "px";
    box.style.height = rect.height + "px";
    return element;
  }

  // Follow scrolling, nested scroll containers and animated layout changes.
  function draw() {
    frame = null;
    currentHoverElement = position(hoverBox, currentHoverElement);
    currentSelectedElement = position(selectedBox, currentSelectedElement);
    if (currentHoverElement || currentSelectedElement) frame = requestAnimationFrame(draw);
  }

  function refresh() {
    if (frame !== null) cancelAnimationFrame(frame);
    if (currentHoverElement || currentSelectedElement) layer.shadowRoot.querySelector("span")?.remove();
    draw();
  }

  function generateSelector(element) {
    const path = [];
    let current = element;
    while (current && current !== document.body) {
      const root = current.getRootNode();
      let selector = current.localName;
      if (current.id) {
        selector += "#" + CSS.escape(current.id);
      } else {
        for (const name of current.classList) selector += "." + CSS.escape(name);
        const index = Array.prototype.indexOf.call(current.parentNode.children, current) + 1;
        selector += ":nth-child(" + index + ")";
      }
      path.unshift(selector);
      if (!current.id && current.parentElement) {
        current = current.parentElement;
      } else if (root instanceof ShadowRoot) {
        path.unshift("::shadow");
        current = root.host;
      } else {
        break;
      }
    }
    return path.join(" > ");
  }

  function getElementInfo(element) {
    const rect = element.getBoundingClientRect();
    const pagePath = window.location.search + window.location.hash || "";

    return {
      tagName: element.tagName,
      id: element.id || "",
      className: typeof element.className === "string" ? element.className : "",
      textContent: (element.textContent || "").trim().substring(0, 100),
      selector: generateSelector(element),
      pagePath: pagePath,
      rect: {
        top: rect.top,
        left: rect.left,
        width: rect.width,
        height: rect.height,
      },
    };
  }

  function targetOf(event) {
    // event.target is the outer host for events from a web component.
    const target = event.composedPath()[0];
    if (!(target instanceof Element) || target.matches("html, body, script, style")) return null;
    return target;
  }

  function hover(event) {
    if (!isEditMode) return;
    const target = targetOf(event);
    const next = target === currentSelectedElement ? null : target;
    if (currentHoverElement === next) return;
    currentHoverElement = next;
    refresh();
  }

  document.addEventListener("mouseover", hover, true);
  // Moving between siblings inside one shadow root may not emit mouseover outside it.
  document.addEventListener("mousemove", hover, true);
  document.addEventListener("mouseout", function (event) {
    if (!isEditMode || event.relatedTarget) return;
    currentHoverElement = null;
    refresh();
  }, true);

  document.addEventListener("click", function (event) {
    if (!isEditMode) return;
    event.preventDefault();
    event.stopPropagation();
    const target = targetOf(event);
    if (!target) return;
    currentSelectedElement = target;
    currentHoverElement = null;
    refresh();
    window.parent.postMessage({ type: "ELEMENT_SELECTED", elementInfo: getElementInfo(target) }, "*");
  }, true);

  function exitEditMode() {
    isEditMode = false;
    currentSelectedElement = currentHoverElement = null;
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    if (layer) layer.remove();
    layer = null;
    hoverBox = selectedBox = null;
  }

  window.addEventListener("message", function (event) {
    if (event.source !== window.parent) return;
    const msg = event.data;
    if (!msg || !msg.type) return;

    switch (msg.type) {
      case "TOGGLE_EDIT_MODE":
        isEditMode = !!msg.editMode;
        if (isEditMode) {
          createLayer();
        } else {
          exitEditMode();
        }
        break;
      case "CLEAR_SELECTION":
        currentSelectedElement = null;
        if (layer) refresh();
        break;
      case "CLEAR_ALL_EFFECTS":
        exitEditMode();
        break;
    }
  });
})();

(function () {
  function send(message) { window.parent.postMessage(message, "*"); }
  function describe(value) {
    if (value instanceof Error) return value.message;
    if (typeof value === "string") return value;
    try { var encoded = JSON.stringify(value); return typeof encoded === "string" ? encoded : String(value); } catch (_) { return String(value); }
  }
  window.addEventListener("error", function (event) {
    send({ type: "PREVIEW_UNCAUGHT_EXCEPTION", message: event.message || "Runtime error", stack: event.error instanceof Error ? event.error.stack : undefined });
  });
  window.addEventListener("unhandledrejection", function (event) {
    send({ type: "PREVIEW_UNHANDLED_REJECTION", message: describe(event.reason), stack: event.reason instanceof Error ? event.reason.stack : undefined });
  });
  var original = console.error;
  console.error = function () {
    send({ type: "PREVIEW_CONSOLE_ERROR", args: Array.from(arguments).map(describe) });
    original.apply(console, arguments);
  };
})();
`;
