// A card resource that no dashboard uses: the bench's example of one that slows every phone for nothing.
class OctarineCard extends HTMLElement {
  setConfig(config) {
    this.config = config;
  }
  set hass(_) {
    const card = document.createElement("ha-card");
    card.header = "Octarine";
    card.append("The eighth colour");
    this.replaceChildren(card);
  }
}
customElements.define("octarine-card", OctarineCard);
