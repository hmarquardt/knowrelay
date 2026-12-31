import "../styles/studio.css";
import { initAnalytics } from "../lib/analytics";
import { renderHome } from "../pages/home";

initAnalytics(false);
const root = document.getElementById("app");
if (root) renderHome(root);
