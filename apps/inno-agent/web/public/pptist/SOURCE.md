# PPTist embedded build

PPTist is licensed under AGPL-3.0; see [LICENSE](./LICENSE).
Upstream source: https://github.com/pipipi-pikachu/PPTist/tree/f3b57809f553d80782357639e292a475fe71a9ca
Source archive: https://codeload.github.com/pipipi-pikachu/PPTist/tar.gz/f3b57809f553d80782357639e292a475fe71a9ca
Inno Agent modifications: https://github.com/hhyqhh/inno-agent/blob/refactor/scripts/patches/pptist-embed.patch
Rebuild: run scripts/prepare-pptist.sh from the Inno Agent repository.
The upstream lockfile pins dependencies; the patch adds the host bridge,
worker-based import, completion/error signals, viewport-based thumbnails,
per-slide change tracking and session-local undo history (20 revisions),
full-resolution image reuse, next-slide decoding, redundant transparent layer culling,
and prevention of duplicate transparent text boxes on repeated saves,
correlated full PPTX byte exports and embedded save shortcuts,
fixed imported text boxes, immediate model updates, host-owned file actions,
and export fidelity fixes (crop range, physical slide dimensions, text inset/line-height/weight, preset shapes).
