import "../styles/studio.css";
import { initAnalytics } from "../lib/analytics";
import { renderLearn } from "../pages/learn";

initAnalytics(false);
const root = document.getElementById("app");
if (root) void renderLearn(root);
