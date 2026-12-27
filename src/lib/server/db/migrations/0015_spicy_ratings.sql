-- Spicy ratings ("spiciness" grade 0–5) (2026-12-27)
--
-- One grade per Spicy picture, given only by the person who did NOT add it: the uploader can never
-- rate their own picture. Per-person columns mirror the likes on spicy_items (0010/0014) —
-- `owner_rating` is set by the owner only when the partner added the picture, `partner_rating` is
-- set by the partner only when the owner added it. NULL = not graded yet; 0–5 = the grade.
--
-- Ratings are metadata only (who graded which opaque item id with what number) — never picture
-- content, captions or notes; the ciphertext files are untouched.
ALTER TABLE spicy_items ADD COLUMN owner_rating INTEGER CHECK (owner_rating IS NULL OR owner_rating BETWEEN 0 AND 5);
ALTER TABLE spicy_items ADD COLUMN partner_rating INTEGER CHECK (partner_rating IS NULL OR partner_rating BETWEEN 0 AND 5);
