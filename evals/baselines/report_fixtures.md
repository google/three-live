# `three-live` Three.js Codegen & Compiler Eval Report — Arm: `fixtures`

- **Generated:** 2026-12-12T17:35:27.182Z
- **Scripts Evaluated:** 11
- **Compile Success Rate (`valid && meshCount > 0`):** **100.0% (11/11)**
- **Clean Compile Rate (0 silent drops / 0 fallbacks / 0 errors):** **100.0% (11/11)**
- **Temporal & Interactive Simulation Pass Rate (`three-live-cli sim`):** **0.0% (0/0)** (0 moving bodies, 0 events, 0 objectives, 0 audio cues)
- **4-Up Contact Sheet Visual Judge Pass Rate (`--judge`):** **90.9% (10/11)** (Mean Score: **4.27 / 5.00** — Semantic: 5.00, Spatial: 4.18, Framing: 3.91, Material/Lighting: 4.00)
- **Scripts with Unsupported API Diagnostics (`TL110`/`TL111`):** 0.0% (0/11)
- **Scripts with `BoxGeometry(0.5)` Silent Geometry Fallback:** 0.0% (0/11)
- **Scripts with Degraded Primitive/Light Lowering (`TL112`–`TL114`, e.g. `RectAreaLight`):** 0.0% (0/11)
- **Scripts with Misclassified `TL103` Warnings (non-loader symbols reported as external loaders):** 0.0% (0/11)
- **Mean Camera Frustum Visibility Ratio:** 94.2%
- **Mean Compiler Execution Time:** 1317.0 ms

## Breakdown by Category

| Category | Scripts | Compile Success | Clean (No Drops) | Had Drops/Aliases | Sim Active (`three-live-cli sim`) | Visual Judge (`--judge`) | Mean Frustum Visibility |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `mechanical` | 2 | 100.0% (2/2) | 100.0% (2/2) | 0.0% (0/2) | — | 100.0% (2/2) (4.00/5) | 100.0% |
| `interior` | 2 | 100.0% (2/2) | 100.0% (2/2) | 0.0% (0/2) | — | 100.0% (2/2) (4.50/5) | 97.6% |
| `architecture` | 1 | 100.0% (1/1) | 100.0% (1/1) | 0.0% (0/1) | — | 0.0% (0/1) (3.75/5) | 40.9% |
| `industrial` | 2 | 100.0% (2/2) | 100.0% (2/2) | 0.0% (0/2) | — | 100.0% (2/2) (4.50/5) | 100.0% |
| `science` | 2 | 100.0% (2/2) | 100.0% (2/2) | 0.0% (0/2) | — | 100.0% (2/2) (4.75/5) | 100.0% |
| `electronics` | 2 | 100.0% (2/2) | 100.0% (2/2) | 0.0% (0/2) | — | 100.0% (2/2) (3.88/5) | 100.0% |

## Compiler Diagnostic Histogram (`TL100–TL402`)

| Diagnostic Code | Occurrences |
| :--- | :---: |
| `TL601` | 19 |
| `TL201` | 19 |
| `TL303` | 14 |
| `TL305` | 8 |
| `TL307` | 6 |
| `TL306` | 2 |

## Unsupported `THREE.*` Symbols (`TL110` / `TL111`)

_No unsupported `THREE.*` symbols encountered._

## Degraded `THREE.*` Aliases (`TL102`)

_No degraded alias symbols used._

## Fixture Baseline Metrics (Compile Latency, Source/Tokens, Asset Sizes)

| ID | Category | Compile (ms) | Source (B) | ~Tokens | GLB (B) | USDZ (B) | Expected Nodes | Warnings/Errors |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| `M1` | `mechanical` | 1406.6 | 4200 | 1050 | 842520 | 2042166 | 7/7 | `TL601`, `TL305`, `TL307` |
| `N1` | `interior` | 1221.7 | 3638 | 910 | 183120 | 320213 | 7/7 | `TL201`, `TL305`, `TL307` |
| `A1` | `architecture` | 1439.9 | 5184 | 1296 | 169896 | 277836 | 11/11 | `TL201`, `TL303`, `TL307`, `TL305` |
| `M2` | `mechanical` | 1122.9 | 5305 | 1327 | 103776 | 225222 | 10/10 | `TL601`, `TL305` |
| `I1` | `industrial` | 1249.5 | 5162 | 1291 | 309628 | 688104 | 9/9 | `TL601`, `TL305` |
| `I2` | `industrial` | 1215.3 | 4362 | 1091 | 145568 | 242484 | 6/6 | `TL601`, `TL305` |
| `S1` | `science` | 1327.9 | 5338 | 1335 | 210540 | 581649 | 3/3 | `TL306`, `TL307` |
| `S2` | `science` | 1580.5 | 4486 | 1122 | 554996 | 1312199 | 5/5 | `TL307` |
| `E1` | `electronics` | 1254.0 | 5745 | 1437 | 180688 | 229785 | 7/7 | `TL601`, `TL305` |
| `E2` | `electronics` | 1149.2 | 6333 | 1584 | 137744 | 673929 | 7/7 | `TL601`, `TL305` |
| `N2` | `interior` | 1519.1 | 7145 | 1787 | 622416 | 2934670 | 11/11 | `TL201`, `TL601`, `TL303` |

## Per-Script Results

| ID | Category | Valid | Meshes (Vis) | Verts | Sim (`moved / ev / obj / aud`) | Visual (`S/P/F/M -> Avg`) | Drops (`noopProxy`) | Box0.5 Fallbacks | Degraded Aliases | Diagnostics |
| :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- | :---: | :--- | :--- |
| `M1` | `mechanical` | PASS | 14 (14) | 21904 | — | PASS (5/4/3/4 -> 4.0) | — | 0 | — | `TL601`, `TL305`, `TL307` |
| `N1` | `interior` | PASS | 11 (11) | 4720 | — | PASS (5/4/5/4 -> 4.5) | — | 0 | — | `TL201`, `TL305`, `TL307` |
| `A1` | `architecture` | PASS | 22 (9) | 3892 | — | FAIL (5/4/2/4 -> 3.8) | — | 0 | — | `TL201`, `TL303`, `TL307`, `TL305` |
| `M2` | `mechanical` | PASS | 11 (11) | 2214 | — | PASS (5/4/3/4 -> 4.0) | — | 0 | — | `TL601`, `TL305` |
| `I1` | `industrial` | PASS | 11 (11) | 7846 | — | PASS (5/4/5/4 -> 4.5) | — | 0 | — | `TL601`, `TL305` |
| `I2` | `industrial` | PASS | 7 (7) | 2934 | — | PASS (5/4/5/4 -> 4.5) | — | 0 | — | `TL601`, `TL305` |
| `S1` | `science` | PASS | 4 (4) | 4917 | — | PASS (5/5/5/4 -> 4.8) | — | 0 | — | `TL306`, `TL307` |
| `S2` | `science` | PASS | 5 (5) | 12792 | — | PASS (5/5/5/4 -> 4.8) | — | 0 | — | `TL307` |
| `E1` | `electronics` | PASS | 14 (14) | 3176 | — | PASS (5/4/3/4 -> 4.0) | — | 0 | — | `TL601`, `TL305` |
| `E2` | `electronics` | PASS | 9 (9) | 3128 | — | PASS (5/3/3/4 -> 3.8) | — | 0 | — | `TL601`, `TL305` |
| `N2` | `interior` | PASS | 21 (20) | 14916 | — | PASS (5/5/4/4 -> 4.5) | — | 0 | — | `TL201`, `TL601`, `TL303` |
