CREATE TABLE IF NOT EXISTS pt_prepared_metadata_v1 (key TEXT PRIMARY KEY,value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS pt_prepared_books_v1 (
 id TEXT PRIMARY KEY,ordinal INTEGER NOT NULL,title TEXT NOT NULL,author TEXT NOT NULL,
 original_year INTEGER NOT NULL,category TEXT NOT NULL CHECK(category IN ('fiction','nonfiction')),
 format TEXT NOT NULL CHECK(format IN ('standalone','series','unknown')),series_position REAL,
 assessed_self_contained INTEGER NOT NULL DEFAULT 0,is_ready INTEGER NOT NULL DEFAULT 0 CHECK(is_ready IN (0,1)),record_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS pt_prepared_filters_v1 ON pt_prepared_books_v1(is_ready,category,format,original_year,ordinal);
