// Home page: the big "Upload picture" buttons open the photo picker and reveal the estimate tool.
// A button can pre-pick the job with data-service ("removal" or "trimming"); without it the customer picks in the tool.
{
  const btns = document.querySelectorAll(".upload-btn");
  const sec = document.getElementById("estimate-tool");
  const input = document.getElementById("estPhotos");
  if (btns.length && sec && input) {
    btns.forEach((btn) => btn.addEventListener("click", (e) => {
      e.preventDefault();
      if (window.setEstService && btn.dataset.service) window.setEstService(btn.dataset.service);
      sec.hidden = false;
      input.click();
    }));
    input.addEventListener("change", () => {
      sec.hidden = false;
      setTimeout(() => sec.scrollIntoView({ behavior: "smooth", block: "start" }), 150);
    });
  }
}
