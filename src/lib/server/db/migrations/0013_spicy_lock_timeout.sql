-- Spicy auto-lock grace period (per user, minutes): after leaving the Spicy section or switching
-- away from the app, the unlocked content key stays in memory for this many minutes before it is
-- dropped and the 6-digit code is required again. 0 = lock immediately; closing the app / reloading
-- / tapping Lock always locks right away regardless of this value. Default: 3 minutes.
ALTER TABLE users ADD COLUMN spicy_lock_minutes INTEGER NOT NULL DEFAULT 3 CHECK (spicy_lock_minutes BETWEEN 0 AND 60);
