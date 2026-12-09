-- Kept meeting audio (D-004, issue #943). A row exists while keeping is on for the meeting, which
-- is never confidential; `file` (a name in the data folder's `audio/`) is set once the mixed track,
-- asides cut, is encoded. `cuts`: JSON `[[t0, t1], …]`, the spans of the recording (seconds, the
-- sentences' clock) removed from the file. `error`: why it could not be kept.
CREATE TABLE IF NOT EXISTS meeting_audio (
    meeting_id TEXT PRIMARY KEY REFERENCES meetings(id) ON DELETE CASCADE,
    file TEXT,
    mime TEXT,
    bytes INTEGER NOT NULL DEFAULT 0,
    duration_s REAL NOT NULL DEFAULT 0,
    cuts TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    updated_at TEXT NOT NULL
);
