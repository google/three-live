# Three-Live Host-Side Ecosystem Adapters

> **Architectural Boundary:** Everything in `adapters/` runs strictly on the
> **host / CLI side** (Node.js build step, server, or desktop tool). Never
> bundle these adapters or upstream format parsers into `three-live` core,
> domain kits, or the sandbox worker.
>
> All adapters emit standard glTF 2.0 `.glb` files (with `node.extras` /
> `KHR_interactivity`) or `THREE.Science` scene scripts consumed via the
> Phase N8 `AssetResolver` (`resolveAssetsInGlb` / CLI `--asset-dir`).

## Adapters

### 1. URDF -> `.glb` (`adapters/urdf-to-glb.mjs`)
Converts ROS/robotics URDF XML into a glTF 2.0 `.glb` (converting Z-up
kinematics to Y-up), tagging every joint pivot with `node.extras.urdfJoint`
(`name`, `type`, `axis`, `lower`, `upper`, `effort`, `velocity`, `parentLink`,
`childLink`) and optional `node.extras.interactivity` (`toggleTransform`
clamped to URDF limits).

```bash
node adapters/urdf-to-glb.mjs evals/assets/sample_arm.urdf -o evals/assets/urdf-6dof-arm.glb
```

### 2. tscircuit / Circuit JSON -> `.glb` (`adapters/tscircuit-to-glb.mjs`)
Converts tscircuit Circuit JSON (`pcb_board`, `pcb_component`, `pcb_smtpad`,
`pcb_plated_hole`, `pcb_trace`, `pcb_copper_pour`, `pcb_silkscreen_text`) into
a multi-layer `.glb` (or enriches an externally exported `tsci export --format glb`
via `--base-glb`) with copper layers (`F.Cu`, `B.Cu`, `F.SilkS`), designators,
pins, and net lists in `node.extras` + `asset.extras.pcb`.

```bash
node adapters/tscircuit-to-glb.mjs evals/assets/sample_mcu.circuit.json -o evals/assets/tscircuit-mcu-board.glb
```

### 3. PDB / mmCIF / XYZ -> `THREE.Science` (`adapters/pdb-to-scene.mjs`)
Zero-dependency host-side parser extracting polymer `ATOM` chains, explicit
`HELIX`/`SHEET` secondary structure spans, and confirmed `HETATM` ligands
(plus `CONECT` bonds) into a `THREE.Science.RibbonGeometry` + instanced
`THREE.Science.createMoleculeGroup` scene script (or JSON spec via `--json`).

```bash
node adapters/pdb-to-scene.mjs evals/assets/sample_hetatm.pdb -o /tmp/protein_ligand.js
```
