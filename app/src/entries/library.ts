import "../styles/studio.css";
import { initAnalytics } from "../lib/analytics";
import { renderLibrary } from "../pages/library";

initAnalytics(false);
const root = document.getElementById("app");
if (root) void renderLibrary(root);
