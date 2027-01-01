import { renderAdmin } from "../pages/admin";
import "../styles/studio.css";

const root = document.getElementById("app");
if (root) {
  void renderAdmin(root);
}
