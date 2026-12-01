// Home page: big "Upload picture" button opens the photo picker and reveals the estimate tool.
{
  const btn = document.getElementById("uploadBtn");
  const sec = document.getElementById("estimate-tool");
  const input = document.getElementById("estPhotos");
  if (btn && sec && input) {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      sec.hidden = false;
      input.click();
    });
    input.addEventListener("change", () => {
      sec.hidden = false;
      setTimeout(() => sec.scrollIntoView({ behavior: "smooth", block: "start" }), 150);
    });
  }
}
