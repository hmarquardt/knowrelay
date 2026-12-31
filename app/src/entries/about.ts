import "../styles/studio.css";
import { initAnalytics } from "../lib/analytics";
import { renderAbout } from "../pages/about";

initAnalytics(false);
const root = document.getElementById("app");
if (root) renderAbout(root);
