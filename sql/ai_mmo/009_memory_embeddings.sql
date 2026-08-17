-- App-level vector embeddings: store 1536-dim float arrays as JSON, compute
-- cosine similarity in the sidecar at retrieval time. This Docker MySQL
-- (8.4.9) doesn't expose the VECTOR column type, but JSON arrays are fast
-- enough to brute-force-rank ~100 memories per pair (<10ms in TS).

USE ai_mmo;

ALTER TABLE memory  ADD COLUMN embedding JSON NULL;
ALTER TABLE insight ADD COLUMN embedding JSON NULL;
