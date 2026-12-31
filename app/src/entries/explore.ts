import "../styles/studio.css";
import { initAnalytics } from "../lib/analytics";
import { renderExplore } from "../pages/explore";

initAnalytics(false);
const root = document.getElementById("app");
if (root) void renderExplore(root);
