import "../styles/studio.css";
import { initAnalytics } from "../lib/analytics";
import { renderNotFound } from "../pages/notFound";

initAnalytics(true);
const root = document.getElementById("app");
if (root) renderNotFound(root);
