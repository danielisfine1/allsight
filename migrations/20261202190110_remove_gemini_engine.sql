-- Gemini is no longer offered as an answer engine (product owner, 2026-12-02).
-- It was only ever listed as unavailable (Google's terms don't allow storing or
-- analysing answers grounded in Google Search) and nothing ran on it, so its
-- row goes; server/src/reference.ts no longer lists it. Gemini stays a source
-- of AI-referred visits and crawlers: that is the "google" platform, untouched.
delete from ref.engines where engine_id = 'google.gemini.search';
