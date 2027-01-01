import { renderCreate } from "../pages/create";
import "../styles/studio.css";

const root = document.getElementById("app");
if (root) {
  void renderCreate(root);
}
