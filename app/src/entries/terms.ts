import { renderTerms } from "../pages/terms";
import "../styles/studio.css";

const root = document.getElementById("app");
if (root) {
  renderTerms(root);
}
