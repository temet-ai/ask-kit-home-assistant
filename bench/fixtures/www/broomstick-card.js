// A small custom card for the bench: Granny Weatherwax's broomstick, and whether the wind allows flying.
class BroomstickCard extends HTMLElement {
  setConfig(config) {
    this.config = config;
  }
  set hass(hass) {
    const wind = Number(hass.states["input_number.wind"]?.state);
    const say = Number.isNaN(wind) ? "no wind reading" : wind > 40 ? `${wind} km/h: stay home` : `${wind} km/h: good flying weather`;
    if (this.said === say) return;
    this.said = say;
    const card = document.createElement("ha-card");
    card.header = this.config.title ?? "Broomstick";
    const row = Object.assign(document.createElement("div"), { style: "padding:0 16px 16px;display:flex;gap:12px;align-items:center" });
    const img = Object.assign(document.createElement("img"), { src: this.config.picture ?? "", width: 56, height: 56, alt: "" });
    const text = Object.assign(document.createElement("span"), { className: "say", textContent: say });
    row.append(img, text);
    card.append(row);
    this.replaceChildren(card);
  }
  getCardSize() {
    return 2;
  }
}
customElements.define("broomstick-card", BroomstickCard);
console.info("broomstick-card 1.0.0");
