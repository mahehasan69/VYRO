import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";
import "./design-system.css";
import "./tiazentalk-polish.css";
import "./messages-redesign.css";
import "./messages-messenger.css";
import "./messages-reference.css";
import "./mobile-experience.css";

// Keep browser chrome aligned with VYRO's dark, mint visual identity.
document.title = "TiazenTalk — Connect. Share. Discover.";
document.documentElement.dataset.product = "tiazentalk";
let themeColor = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
if (!themeColor) {
  themeColor = document.createElement("meta");
  themeColor.name = "theme-color";
  document.head.appendChild(themeColor);
}
themeColor.content = "#080b12";

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
