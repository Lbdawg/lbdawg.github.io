#!/usr/bin/env python3
"""Build a prepared catalog from explicitly reviewed research records.

This does NOT turn arbitrary search results into approved recommendations.
A record must be explicitly approved after source review; unknown series data stays unknown.
"""
import argparse
import hashlib
import json
import re
import sqlite3
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REQUIRED = ('title', 'author', 'original_year', 'category', 'summary', 'hook', 'source_urls')
BLOCKED_FLAGS = {
    'child_centered', 'teen_centered', 'parenting_centered', 'family_conflict',
    'child_danger', 'kidnapping', 'family_separation', 'bleak_war', 'murder',
    'thriller', 'graphic_violence', 'toxic_relationship', 'abuse', 'manipulation',
    'domestic_violence', 'lgbtq_centered', 'fantasy_creatures', 'invented_world',
    'children_book', 'textbook', 'self_help', 'business', 'finance', 'cookbook',
    'dieting', 'travel_guide', 'how_to', 'politics_centered', 'religion_centered',
    'spirituality_centered',
}


def slug(text):
    return re.sub(r'[^a-z0-9]+', '-', text.casefold()).strip('-')


def identifier(record):
    return hashlib.sha256((record['title'].strip().casefold()+'|'+record['author'].strip().casefold()).encode()).hexdigest()[:20]


def validate(record):
    errors = []
    if not isinstance(record, dict):
        return ['record must be an object']
    for field in REQUIRED:
        if not record.get(field):
            errors.append(f'missing {field}')
    if record.get('category') not in ('fiction', 'nonfiction'):
        errors.append('invalid category')
    year = record.get('original_year')
    if isinstance(year, bool) or not isinstance(year, int) or not 1 <= year <= datetime.now().year:
        errors.append('unverified/invalid original publication year')
    if record.get('format', 'unknown') not in ('standalone', 'series', 'unknown'):
        errors.append('invalid format')
    if record.get('format') in ('standalone', 'series') and not record.get('format_evidence'):
        errors.append('format asserted without evidence')
    if record.get('format') == 'series':
        if not record.get('series_name') or not isinstance(record.get('volume'), (int, float)) or record['volume'] <= 0:
            errors.append('series name/position not verified')
    sources = record.get('source_urls', [])
    if not isinstance(sources, list) or not sources:
        errors.append('no source evidence')
    else:
        for source in sources:
            if not isinstance(source, dict) or not str(source.get('url', '')).startswith('https://'):
                errors.append('source must have an HTTPS URL')
            elif source.get('type') not in ('publisher', 'library', 'review', 'author', 'bibliographic'):
                errors.append('source type missing or unsupported')
    assessment = record.get('format_assessment')
    if assessment is not None and (not isinstance(assessment, dict) or assessment.get('status') != 'self_contained' or assessment.get('evidence_level') != 'editorial_assessment' or len(str(assessment.get('reason', ''))) < 60 or not assessment.get('source_urls')):
        errors.append('self-contained assessment lacks substantive cited evidence')
    if not isinstance(record.get('content_flags', []), list):
        errors.append('content flags must be explicit')
    flags = set(record.get('content_flags', [])) if isinstance(record.get('content_flags', []), list) else set()
    if flags & BLOCKED_FLAGS:
        errors.append('excluded content flags: '+', '.join(sorted(flags & BLOCKED_FLAGS)))
    if record.get('confidence') != 'supported':
        errors.append('research is on hold or unsupported')
    if not isinstance(record.get('summary'), str) or len(record.get('summary', '').strip()) < 60:
        errors.append('no substantive synopsis')
    if not isinstance(record.get('hook'), str) or len(record.get('hook', '').strip()) < 30:
        errors.append('no concrete discovery hook')
    return errors


def records_from(path):
    data = json.loads(Path(path).read_text())
    if isinstance(data, list):
        return data
    if isinstance(data, dict):
        for key in ('records', 'books', 'candidates'):
            if isinstance(data.get(key), list):
                return data[key]
    raise ValueError(f'No record array in {path}')


def compile_catalog(inputs, approvals, out):
    approved = set(json.loads(Path(approvals).read_text()).get('approved_ids', []))
    rows, holds, seen = [], [], set()
    for source in inputs:
        for record in records_from(source):
            if not isinstance(record, dict):
                holds.append({'record': str(record)[:100], 'issues': ['not an object']})
                continue
            key = identifier(record) if record.get('title') and record.get('author') else ''
            issues = validate(record)
            if key not in approved:
                issues.append('not explicitly approved after editorial/source review')
            if key in seen:
                issues.append('duplicate title/author')
            if issues:
                holds.append({'id': key, 'title': record.get('title'), 'issues': issues})
                continue
            seen.add(key)
            public_fields = ('title', 'author', 'original_year', 'category', 'format', 'series_name', 'volume', 'summary', 'hook', 'topics', 'content_flags', 'confidence', 'format_evidence', 'format_assessment', 'source_urls', 'aliases')
            public_record = {name: record[name] for name in public_fields if name in record}
            public_record['format_label'] = ('Series: book '+str(record.get('volume')) if record.get('format') == 'series' else 'Standalone (explicit source evidence)' if record.get('format') == 'standalone' else 'Self-contained (editorial assessment)' if record.get('format_assessment', {}).get('status') == 'self_contained' else 'Format unconfirmed')
            public_record.update(id=key, verification='Evidence-screened from cited sources; not full-book content verification.')
            rows.append(public_record)
    # Fixed editorial order, interleaving types where available; no learned scores.
    fiction = [r for r in rows if r['category'] == 'fiction']
    nonfiction = [r for r in rows if r['category'] == 'nonfiction']
    ordered = []
    while fiction or nonfiction:
        if fiction:
            ordered.append(fiction.pop(0))
        if nonfiction:
            ordered.append(nonfiction.pop(0))
    out = Path(out); out.mkdir(parents=True, exist_ok=True)
    version = hashlib.sha256(json.dumps(ordered, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]
    payload = {'version': version, 'built_at': datetime.now(timezone.utc).isoformat(), 'books': ordered}
    (out/'catalog.json').write_text(json.dumps(payload, ensure_ascii=False, separators=(',', ':')))
    (out/'audit-holds.json').write_text(json.dumps(holds, ensure_ascii=False, indent=2))
    db_path = out/'catalog.sqlite'
    if db_path.exists():
        db_path.unlink()
    with sqlite3.connect(db_path) as db:
        db.execute('CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
        db.executemany('INSERT INTO metadata VALUES (?, ?)', [('version', version), ('built_at', payload['built_at'])])
        db.execute('''CREATE TABLE books (
            id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, title TEXT NOT NULL,
            author TEXT NOT NULL, original_year INTEGER NOT NULL,
            category TEXT NOT NULL CHECK(category IN ('fiction','nonfiction')),
            format TEXT NOT NULL CHECK(format IN ('standalone','series','unknown')),
            series_position REAL, assessed_self_contained INTEGER NOT NULL DEFAULT 0, record_json TEXT NOT NULL)''')
        for index, row in enumerate(ordered):
            db.execute('INSERT INTO books VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', (
                row['id'], index, row['title'], row['author'], row['original_year'], row['category'],
                row.get('format', 'unknown'), row.get('volume') if row.get('format') == 'series' else None,
                1 if row.get('format_assessment', {}).get('status') == 'self_contained' else 0,
                json.dumps(row, ensure_ascii=False)))
        db.execute('CREATE INDEX by_filters ON books(category, format, original_year, ordinal)')
    return {'ready_count': len(ordered), 'held_count': len(holds), 'version': version, 'database': str(db_path)}


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('inputs', nargs='+')
    parser.add_argument('--approvals', required=True)
    parser.add_argument('--out', default=str(ROOT/'data'))
    args = parser.parse_args()
    print(json.dumps(compile_catalog(args.inputs, args.approvals, args.out)))
