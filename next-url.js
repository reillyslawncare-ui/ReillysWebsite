// Send people back to the thanks page on whatever address they used (onrender.com or the custom domain).
document.querySelectorAll('input[name="_next"]').forEach((el) => { el.value = location.origin + "/thanks/"; });
