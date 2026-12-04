---
trigger: always_on
description: Always fix image recognition root causes in the detector/importer before patching Supabase data.
---

# Image Recognition Fixes — Detector-First Rule

When fixing wrong or missing lineup data extracted from images (pets, heroes, investments, collections, stat nodes, SP, damage, kill time, or notes):

1. **NEVER just hand-patch Supabase rows** with manually read values from the image.
2. **ALWAYS investigate the root cause** in the recognition pipeline (`tools/image-recognition/detect-and-match-lineup.py`, `match-lineup-identities.py`, templates, or `tools/recognize-lineup.py`) to understand why the importer missed or misread the value.
3. **Fix the recognition pipeline / templates first**, then **re-run the detector on the exact source image(s)** and verify that the automated output now matches the expected ground truth.
4. **Only after verifying the automated detector output**, backfill/update Supabase from the detector's output (and refresh `recommendation_pool`).
5. The only exception is when the source image itself has genuinely unparseable or joke/meme content (e.g. a meme photo pasted in place of a pet icon) or an author-acknowledged typo in comments — explicitly note that when it happens.
