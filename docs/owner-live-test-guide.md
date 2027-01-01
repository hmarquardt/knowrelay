# Owner Live Coaching Test Guide — Act III Hexagonal Origami Box

This guide prepares a **real, honest novice apprenticeship session** for Hank Marquardt (no staged mistakes, no fabricated outcomes).

## 1. Materials & Workspace Setup

- **Paper:** One clean square or rectangular sheet of **solid-color matte paper** (e.g., standard printer paper or solid origami paper, 15–21 cm). Avoid glossy patterned magazine paper — glare and printed photos reduce fold-edge visibility.
- **Tabletop:** Flat surface contrasting with your paper color (e.g., white paper on dark table, or colored paper on light mat).
- **Lighting:** Bright, diffuse overhead or front-side lighting so creases cast gentle shadows without blowing out white paper.
- **Camera placement:** Position webcam or phone mount slightly above and in front of your hands (angled ~45° downward) so both hands and all four paper edges remain inside the frame.

## 2. Starting on Production (Recommended) or Local Dev

1. Open **`https://knowrelay.elasticbanana.com/learn/origami-p3-part1-full/`** in Chrome/Chromium.
   - Your owner authorization token is stored locally in git-ignored `~/.config/secrets/knowrelay.env` (`KNOWRELAY_OWNER_TOKEN`, mode `0600`) and mirrored as a Cloudflare Worker secret. Never commit or paste it publicly.
2. *(Optional local dev)*:
   ```sh
   cd ~/knowrelay/app && npm run dev
   ```
   and open `http://127.0.0.1:4173/learn/origami-p3-part1-full/`.

## 3. Running the Live Session

1. Read the **Materials checklist** and confirm the first step's **Show source demo** video clip if helpful.
2. In **Learner workspace & camera**, paste your local `KNOWRELAY_OWNER_TOKEN` into the password input (held in browser memory only — never stored in `localStorage` or URLs).
3. Keep model set to **`gemini-live-1`** (recommended; supports voice, 1 FPS video, structured `report_observation` tool calls, and text questions).
4. Leave **Enable camera** and **Enable microphone** checked, then click **Start Live Coaching** and approve the browser permission prompt.
5. Work through the folds naturally:
   - Click **Check my fold** after completing or pausing on a fold so the coach receives a crisp snapshot frame.
   - Ask questions by voice or using the **Ask coach** text box.
   - Notice the distinction between **AI-Observed Consistent (Advisory)** and **Learner Confirmed** — click **Mark step complete** yourself only when satisfied.
   - If you hit a snag, click **Needs retry** to see documented recovery guidance and jump to the reference video segment.
6. Click **Stop session** when finished so camera/mic tracks stop and the backend calls `DELETE /v1beta/interactions/{id}` and logs estimated duration cost into `reports/local/phase3/live-ledger.json`.

## 4. Recording an Honest Hackathon Demo

- Record both the KnowRelay studio screen (reference video + live transcript + structured observation card) and your real physical paper.
- If a genuine mistake or low-visibility request happens, keep it — that shows KnowRelay's uncertainty handling and recovery workflow honestly.
- Label any intentionally introduced error explicitly as an evaluation test rather than an unplanned novice mistake.
