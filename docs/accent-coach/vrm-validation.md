# Alex VRM validation

Run the standard-library validator before proposing a new Alex avatar:

```bash
python scripts/validate_vrm.py apps/web/public/avatars/alex.vrm
```

For a candidate file, pass its path instead. The validator checks:

- GLB container integrity and VRM 1.0 (`VRMC_vrm`) metadata.
- Core humanoid bones needed by the speaking-coach rig.
- The `aa`, `ih`, `ou`, `ee` and `blink` preset expressions used by Alex.
- A 20 MiB file-size ceiling and a warning when material count exceeds 16.

It intentionally does not auto-promote a candidate. Structural checks cannot establish that a face looks photorealistic, that the body has the intended athletic proportions, or that the model renders correctly on a phone. Open the exact exported file in a VRM viewer and in the TiazenTalk Accent Coach before replacing the current avatar. Keep the current `alex.vrm` as the rollback version until visual and live-session checks pass.

The script uses only Python's standard library and does not download dependencies or alter the model.
