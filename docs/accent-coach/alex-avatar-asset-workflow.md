# Alex avatar asset workflow

## Free model source

Use the open-source [VRM Avatar Maker](https://github.com/ffunch/vrm-avatar-maker) at https://avatars.somanyrooms.com/ to create Alex's next model. Its project documents CC0 source assets, MIT-licensed maker code, browser-side creation, VRM 1.0 export, humanoid bones, blink, vowel mouth shapes, emotions, eye look-at and spring-bone hair. The existing `alex.vrm` was also made with VRM Avatar Maker, so this is a compatible path rather than introducing a paid avatar service.

## Alex design target

- Adult male, photorealistic human proportions, athletic but natural build.
- Short, tidy dark hair; natural skin texture; calm, friendly face.
- Smart-casual fitted shirt or polo, neutral dark trousers.
- Camera framing should work as a seated, chest-up speaking coach.
- Avoid exaggerated muscles, anime proportions, plastic skin and oversized eyes.

## Export and acceptance checks

1. Export as VRM 1.0 and retain the maker recipe so the model remains editable.
2. Confirm commercial use and redistribution permissions in the exported model metadata before committing.
3. Confirm the model has humanoid bones and expressions named `aa`, `ih`, `ou`, `ee`, `oh`, `blink`, plus emotional expressions.
4. Keep the asset within the web avatar's practical budget: target at most 40,000 triangles, 16 materials, 2K textures and 20 MB.
5. Preview the exact exported file in a VRM viewer and on a phone-sized viewport. Do not replace the working production asset until face, clothing, rig, blink and mouth shapes have been visually checked.
6. Once accepted, replace `apps/web/public/avatars/alex.vrm` and keep the previous asset available in version history for rollback.

## Why the current avatar is not automatically replaced here

A replacement model must be visually inspected and tested for its rig and expression names. A model that looks more realistic but lacks compatible facial expressions would regress live coaching. Keep the existing avatar until the replacement passes the acceptance checks above.
