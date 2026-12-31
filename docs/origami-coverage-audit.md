# Origami Part 1 — Hexagonal Ring Procedural Coverage Audit

- **Date:** 2026-12-31
- **Source:** `File:Hexagonal_origami_box_part_1.ogv` (`Slashme`, CC BY-SA 3.0, `715.4s` / `11:55`)
- **Declared Wikimedia Commons description:** *"How to fold an origami box, part 1: fold 1/8 away, then fold the remainder into 6ths. Fold one edge up, using a corner fold as a guide, fold each base rectangle along the diagonal, fold the side down twice, link the ends to make a hexagonal ring, and fold the base in a spiral."*
- **Approved Act III Target (subject to coverage confirmation):** Part 1 hexagonal ring sequence (full two-part box retained as stretch goal).

## Current Phase 1 Coverage (Zero New Inference Run in Phase 2)

| Range | Duration | Status | Observed / Missing Content |
| --- | ---: | --- | --- |
| `00:00–00:30` | `30.0s` | **MISSING** | Opening introduction & initial paper sheet fold before tear. |
| `00:30–02:05` | `95.0s` | **EXTRACTED** (2 windows) | Creasing both ways, tearing in half, 1/2 & 1/4 pinch marks, mistake-crease recovery, folding 1/8 tab allowance, hexagonal sixths geometry explanation. |
| `02:05–11:55` | `590.4s` | **MISSING** | Folding remainder into 6ths, folding edge up using corner guide, diagonal base-rectangle folds, folding side down twice, linking ends into the hexagonal ring, and folding spiral base. |

*(Part 2 lid opening `00:00–00:55` is also extracted to demonstrate multi-video cross-part assembly, while `00:55–11:17` of Part 2 remains unextracted as stretch scope.)*

## Exact Budget Estimate to Complete Part 1 Coverage (Requires Separate Owner Authorization)

Using `tools/run_segmented_pipeline.py` defaults (`window=55s`, `overlap=10s`, `fps=1.0`, `media_resolution=high`, `gemini-3.8-flash`, `max_output_tokens=16384`, Jan 1, 2027 conservative rate `$1.50/$7.50`):

- **`00:00–00:30` (1 short window, 30s):** worst-case **`~$0.14`**, expected actual **`~$0.06–$0.08`**
- **`01:55–11:55` (10s overlap with existing `02:05`, ~13 overlapping 55s windows):** worst-case **`~$1.97`**, expected actual **`~$0.85–$1.15`**
- **Total to complete 100% of Part 1 (`00:00–11:55`):** **14 windows**, worst-case **`~$2.11`**, expected actual **`~$0.90–$1.25` conservative**

**Honest recommendation:** Request a separate owner authorization of **`$2.50 USD`** before Phase 3 live coaching begins to extract the missing Part 1 windows (using `01:55` overlap). Do **not** reconstruct unobserved steps from the Wikimedia description.
