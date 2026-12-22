/* global document */

const dialog = document.querySelector("#capture-dialog");
const image = document.querySelector("#capture-image");
const original = document.querySelector("#capture-original");
const title = document.querySelector("#capture-title");
const placement = document.querySelector(".dialog-image");
let trigger;

if (typeof dialog.showModal === "function") {
  for (const capture of document.querySelectorAll("[data-capture]")) {
    capture.addEventListener("click", (event) => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
        return;

      event.preventDefault();
      trigger = capture;
      const thumbnail = capture.querySelector("img");
      const caption = capture.parentElement.querySelector(
        "figcaption strong, h3",
      );
      title.textContent = caption.textContent;
      image.alt = thumbnail.alt;
      image.width = Number(thumbnail.getAttribute("width"));
      image.height = Number(thumbnail.getAttribute("height"));
      image.src = capture.href;
      original.href = capture.href;
      dialog.showModal();
      placement.scrollTop = 0;
    });
  }

  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });

  dialog.addEventListener("close", () => {
    trigger?.focus();
  });
}
