import "../styles/studio.css";
import { initAnalytics } from "../lib/analytics";
import { renderMethodology } from "../pages/methodology";

initAnalytics(false);
const root = document.getElementById("app");
if (root) renderMethodology(root);
