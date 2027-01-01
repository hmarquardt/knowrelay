# Origami Part 1 — Hexagonal Ring Coaching Unit (Internal Source Review)

- **Date:** 2026-12-31
- **Package ID:** `origami-p3-part1-full` (`reports/local/phase3/origami_part1_full.package.json`, git-ignored)
- **Source Video:** `File:Hexagonal_origami_box_part_1.ogv` (`Slashme`, CC BY-SA 3.0, `715.4s` / `11:55`)
- **Review Status:** **Internal source review — `preliminary_unverified`.** Checked against extracted verification stills (`verify_frames/frame_{15,100,180,300,450,600,690}s.jpg`) and full source-aligned `playable_full.webm`. This is **not** independent origami-expert verification.

## Coverage & Extraction Summary

- **Timeline Span:** `00:00.0–11:54.0` (`714.0s` of `715.4s`, **100% contiguous** across 16 overlapping windows: 3 cached head windows + 13 Phase 3 tail windows).
- **Skipped / Safety-Blocked Windows:** **0** (`seg02_075000_125000` reused cleanly from Phase 1 cache `$0.00`).
- **Extracted Structure:** `25` stages, `44` actions, `93` atomic claims (`75 spoken_instruction`, `17 observed_action`, `1 model_inference`), `73` evidence intervals, `23` terminology entries, `9` recovery transitions, `7` open uncertainties, `2` terminology conflicts (`one eighth`, `sixths`), `0` quarantined timestamps.
- **Known Overlap Artifact:** Because adjacent windows overlap by `10s`, a few neighboring actions describe the same transition from slightly different angles (e.g., `520–530s` double-fold edge, `340–350s` line-up verification). Preserved transparently pending human curation.

## Materials & Starting Orientation

- **Starting paper:** One **A4 sheet** (`210 × 297 mm`), halved into two **A5 sheets** (one sheet builds the box half in Part 1; the second builds the lid in Part 2). For novice live coaching, use **solid-color matte paper** on a contrasting tabletop (the source video uses glossy printed magazine pages, which create glare and busy contrast).
- **Additional materials:** Flat, evenly lit tabletop. No scissors, tape, or glue required (reversible crease + hand tear).

## Major Phases & Visual Assessability

| Phase | Source Window | Expected Intermediate Paper State | Visual Assessability (at 1 FPS camera) | Documented Recovery / Mistakes |
| --- | --- | --- | --- | --- |
| 1. Halve A4 → A5 | `00:20–00:52` | Firm center crease reversed both ways, cleanly separated A5 sheet | **High** — flat fold & two separated halves clearly visible | Refold crease firmly if paper resists tearing (`00:30–00:45`) |
| 2. Mark `1/2`, `1/4`, fold `1/8` tab | `00:52–02:13` | Soft pinch marks (not full creases) at midpoint & quarter; `1/8` narrow tab folded back | **Medium** — pinch marks subtle on busy print; better on matte paper | **Creator's real mistake (`01:25–01:45`):** accidentally creasing `1/4` flat instead of pinching → lift paper & re-form at `1/8` |
| 3. Divide remainder into 6ths | `02:14–04:20` | S-curve thirds adjusted flat, then halved into 6 equal pleated panels | **Medium** — edge alignment clear when laid flat; mid-air S-curve partially occluded | Re-adjust S-curve edges until flush before creasing flat (`02:40–02:56`) |
| 4. Corner guide & height crease | `04:22–05:55` | Corner triangles folded to establish base height, horizontal crease pressed across width | **High** — triangle guides and continuous straight fold visible flat | Re-align lines if horizontal fold is crooked (`05:36–05:55`) |
| 5. Panel diagonals & inward tabs | `06:00–08:44` | Each base rectangle creased cleanly along its diagonal + shorter end tab folded | **Low–Medium** — rapid mid-air diagonal folds and glossy glare obscure exact crease polarity | Ask learner to lay strip flat and angle camera slightly down |
| 6. Double-fold rim edge | `08:32–10:19` | Top edge folded down twice cleanly above the base height | **Medium–High** — folded rim band thickens visibly flat on table | Straighten edge if folds bunch or twist |
| 7. Link ends into hexagonal ring | `10:10–10:47` | Two terminal panels interlocked into a closed 6-sided ring | **Medium** — closed hexagon clearly visible from above; tuck slot briefly occluded | Pull gently back and re-seat if ends jam or deform (`10:10–10:47`) |
| 8. Spiral base closure & inspect | `10:47–11:54` | All six base panels folded inward sequentially and pressed flat so ring stands upright | **Low–High** — exact tab tuck order is occluded inside ring (`frame_690s.jpg`), while final standing hexagonal base is **clearly visible** | Release and re-tuck if base flaps buckle (`11:17–11:49`) |

## Explicit Uncertainty & Unobservable Details

- **7 open questions preserved** in the package (including exact base-flap interlock order inside the cup, exact severing technique on unseen early frames, and full lid assembly in Part 2).
- **Coaching rule:** For **Low** or **occluded** steps (pinch marks, diagonal polarity, inside-ring spiral tuck order), the Live coach must request a flat tabletop view or closer angle and must **never** claim certainty unsupported by the frame.
