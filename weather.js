// 5-day Nashville-area forecast strip (Open-Meteo, free, no API key).
{
  const box = document.getElementById("wx");
  if (box) {
    const url = "https://api.open-meteo.com/v1/forecast?latitude=36.16&longitude=-86.78" +
      "&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum" +
      "&temperature_unit=fahrenheit&precipitation_unit=inch&timezone=America%2FChicago&forecast_days=5";
    const icon = (c) => c >= 95 ? "⛈️" : c >= 71 && c <= 86 && !(c >= 80 && c <= 82) ? "❄️"
      : (c >= 51 && c <= 67) || (c >= 80 && c <= 82) ? "🌧️" : c >= 45 && c <= 48 ? "🌫️"
      : c === 3 ? "☁️" : c >= 1 ? "⛅" : "☀️";
    const dayName = (iso, i) => i === 0 ? "Today" : new Date(iso + "T12:00:00").toLocaleDateString("en-US", { weekday: "short" });
    fetch(url).then((r) => r.json()).then((d) => {
      const t = d.daily;
      const days = t.time.map((iso, i) => {
        const pop = t.precipitation_probability_max[i] ?? 0, amt = t.precipitation_sum[i] ?? 0;
        const rainy = pop >= 60 || amt >= 0.15;
        const sunday = new Date(iso + "T12:00:00").getDay() === 0;
        return `<li class="wx-day${rainy ? " wx-rain" : ""}">
          <span class="wx-name">${dayName(iso, i)}</span>
          <span class="wx-icon" aria-hidden="true">${icon(t.weather_code[i])}</span>
          <span class="wx-temp">${Math.round(t.temperature_2m_max[i])}&deg; / ${Math.round(t.temperature_2m_min[i])}&deg;</span>
          <span class="wx-pop">${pop}% rain</span>
          ${sunday ? `<span class="wx-tag wx-off">Closed</span>` : rainy ? `<span class="wx-tag">Likely rain day</span>` : ""}
        </li>`;
      }).join("");
      box.querySelector(".wx-days").innerHTML = days;
      box.hidden = false;
    }).catch(() => { /* leave the strip hidden if the forecast can't load */ });
  }
}
