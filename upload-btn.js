// Home page: the big "Upload picture" buttons open the photo picker and reveal the estimate tool.
// Each button says which job to price with data-service ("removal" or "trimming").
{
  const btns = document.querySelectorAll(".upload-btn[data-service]");
  const sec = document.getElementById("estimate-tool");
  const input = document.getElementById("estPhotos");
  if (btns.length && sec && input) {
    btns.forEach((btn) => btn.addEventListener("click", (e) => {
      e.preventDefault();
      if (window.setEstService) window.setEstService(btn.dataset.service);
      sec.hidden = false;
      input.click();
    }));
    input.addEventListener("change", () => {
      sec.hidden = false;
      setTimeout(() => sec.scrollIntoView({ behavior: "smooth", block: "start" }), 150);
    });
  }
}
