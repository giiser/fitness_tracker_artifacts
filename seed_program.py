#!/usr/bin/env python3
"""Seed the Fitness Tracker program, templates, exercise catalog and alternatives.

Usage:
    pip install -r requirements.txt
    cp .env.example .env
    # Set DATABASE_URL in .env
    python seed_program.py program_v1.json

The script is idempotent for stable codes. It does not delete existing records.
Run fitness_schema.sql in Neon before running this script.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Any

import psycopg
from dotenv import load_dotenv
from psycopg.types.json import Jsonb


def load_payload(path: Path) -> dict[str, Any]:
    with path.open("r", encoding="utf-8") as file:
        payload = json.load(file)

    if payload.get("schema_version") != "1.0":
        raise ValueError("Unsupported program seed schema_version; expected 1.0.")

    required = {"program", "templates", "exercise_catalog", "alternatives"}
    missing = required - payload.keys()
    if missing:
        raise ValueError(f"Program seed is missing sections: {', '.join(sorted(missing))}")

    return payload


def get_or_create_program(cur: psycopg.Cursor, program: dict[str, Any]) -> str:
    cur.execute(
        """
        INSERT INTO training_programs (
            code, name, version, goal, duration_min_weeks, duration_max_weeks,
            strength_days_per_week, endurance_days_per_week, status
        )
        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
        ON CONFLICT (code) DO NOTHING
        """,
        (
            program["code"], program["name"], program["version"], program.get("goal"),
            program.get("duration_min_weeks"), program.get("duration_max_weeks"),
            program.get("strength_days_per_week"), program.get("endurance_days_per_week"),
            program.get("status", "draft"),
        ),
    )
    cur.execute(
        "SELECT id, version FROM training_programs WHERE code = %s",
        (program["code"],),
    )
    row = cur.fetchone()
    if row is None:
        raise RuntimeError(f"Could not retrieve program with code {program['code']}.")

    program_id, existing_version = row
    if existing_version != program["version"]:
        raise RuntimeError(
            f"Program code {program['code']} already exists with version "
            f"{existing_version}; seed version is {program['version']}. "
            "Use a new program code for a new program version."
        )
    return str(program_id)


def seed_catalog(cur: psycopg.Cursor, exercises: list[dict[str, Any]]) -> dict[str, str]:
    ids: dict[str, str] = {}
    for item in exercises:
        cur.execute(
            """
            INSERT INTO exercise_catalog (
                code, name, category, movement_pattern, equipment,
                laterality, measurement_type, muscle_groups, description, active
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, TRUE)
            ON CONFLICT (code) DO UPDATE SET
                name = EXCLUDED.name,
                category = EXCLUDED.category,
                movement_pattern = EXCLUDED.movement_pattern,
                equipment = EXCLUDED.equipment,
                laterality = EXCLUDED.laterality,
                measurement_type = EXCLUDED.measurement_type,
                muscle_groups = EXCLUDED.muscle_groups,
                description = EXCLUDED.description,
                active = TRUE
            RETURNING id
            """,
            (
                item["code"], item["name"], item["category"],
                item.get("movement_pattern"), item.get("equipment"),
                item.get("laterality", "bilateral"), item.get("measurement_type", "reps"),
                Jsonb(item.get("muscle_groups", [])), item.get("description"),
            ),
        )
        ids[item["code"]] = str(cur.fetchone()[0])
    return ids


def seed_templates(
    cur: psycopg.Cursor,
    program_id: str,
    templates: list[dict[str, Any]],
) -> dict[str, str]:
    ids: dict[str, str] = {}
    for item in templates:
        config = {
            key: value for key, value in item.items()
            if key not in {
                "code", "name", "workout_type", "focus", "weekday", "sequence",
                "planned_duration_min", "planned_duration_max", "activity_type",
                "rotation_week", "notes", "prescriptions", "cardio_prescriptions"
            }
        }
        cur.execute(
            """
            INSERT INTO workout_templates (
                program_id, code, name, workout_type, focus, weekday, sequence,
                planned_duration_min, planned_duration_max, activity_type,
                rotation_week, notes, configuration
            )
            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
            ON CONFLICT (code) DO UPDATE SET
                program_id = EXCLUDED.program_id,
                name = EXCLUDED.name,
                workout_type = EXCLUDED.workout_type,
                focus = EXCLUDED.focus,
                weekday = EXCLUDED.weekday,
                sequence = EXCLUDED.sequence,
                planned_duration_min = EXCLUDED.planned_duration_min,
                planned_duration_max = EXCLUDED.planned_duration_max,
                activity_type = EXCLUDED.activity_type,
                rotation_week = EXCLUDED.rotation_week,
                notes = EXCLUDED.notes,
                configuration = EXCLUDED.configuration
            RETURNING id
            """,
            (
                program_id, item["code"], item["name"], item["workout_type"],
                item.get("focus"), item.get("weekday"), item["sequence"],
                item.get("planned_duration_min"), item.get("planned_duration_max"),
                item.get("activity_type"), item.get("rotation_week"), item.get("notes"),
                Jsonb(config),
            ),
        )
        ids[item["code"]] = str(cur.fetchone()[0])
    return ids


def seed_prescriptions(
    cur: psycopg.Cursor,
    templates: list[dict[str, Any]],
    template_ids: dict[str, str],
    exercise_ids: dict[str, str],
) -> int:
    count = 0
    for template in templates:
        for item in template.get("prescriptions", []):
            exercise_code = item["exercise_code"]
            if exercise_code not in exercise_ids:
                raise ValueError(
                    f"Unknown exercise_code {exercise_code} in prescription {item['code']}."
                )
            cur.execute(
                """
                INSERT INTO exercise_prescriptions (
                    template_id, exercise_id, code, sequence, exercise_phase,
                    planned_sets, rep_min, rep_max, duration_min_sec, duration_max_sec,
                    target_rir_min, target_rir_max, rest_seconds, superset_group,
                    progression_type, increment_kg, notes
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (code) DO UPDATE SET
                    template_id = EXCLUDED.template_id,
                    exercise_id = EXCLUDED.exercise_id,
                    sequence = EXCLUDED.sequence,
                    exercise_phase = EXCLUDED.exercise_phase,
                    planned_sets = EXCLUDED.planned_sets,
                    rep_min = EXCLUDED.rep_min,
                    rep_max = EXCLUDED.rep_max,
                    duration_min_sec = EXCLUDED.duration_min_sec,
                    duration_max_sec = EXCLUDED.duration_max_sec,
                    target_rir_min = EXCLUDED.target_rir_min,
                    target_rir_max = EXCLUDED.target_rir_max,
                    rest_seconds = EXCLUDED.rest_seconds,
                    superset_group = EXCLUDED.superset_group,
                    progression_type = EXCLUDED.progression_type,
                    increment_kg = EXCLUDED.increment_kg,
                    notes = EXCLUDED.notes
                """,
                (
                    template_ids[template["code"]], exercise_ids[exercise_code],
                    item["code"], item["sequence"], item.get("phase", "main"),
                    item.get("planned_sets"), item.get("rep_min"), item.get("rep_max"),
                    item.get("duration_min_sec"), item.get("duration_max_sec"),
                    item.get("target_rir_min"), item.get("target_rir_max"),
                    item.get("rest_seconds"), item.get("superset_group"),
                    item.get("progression_type"), item.get("increment_kg"), item.get("notes"),
                ),
            )
            count += 1
    return count


def seed_cardio_prescriptions(
    cur: psycopg.Cursor,
    templates: list[dict[str, Any]],
    template_ids: dict[str, str],
) -> int:
    count = 0
    for template in templates:
        for item in template.get("cardio_prescriptions", []):
            cur.execute(
                """
                INSERT INTO cardio_prescriptions (
                    template_id, rotation_week, activity_type,
                    duration_min_seconds, duration_max_seconds,
                    distance_min_m, distance_max_m, intensity_zone, notes
                )
                VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
                ON CONFLICT (template_id, rotation_week) DO UPDATE SET
                    activity_type = EXCLUDED.activity_type,
                    duration_min_seconds = EXCLUDED.duration_min_seconds,
                    duration_max_seconds = EXCLUDED.duration_max_seconds,
                    distance_min_m = EXCLUDED.distance_min_m,
                    distance_max_m = EXCLUDED.distance_max_m,
                    intensity_zone = EXCLUDED.intensity_zone,
                    notes = EXCLUDED.notes
                """,
                (
                    template_ids[template["code"]], item["rotation_week"],
                    item["activity_type"], item.get("duration_min_seconds"),
                    item.get("duration_max_seconds"), item.get("distance_min_m"),
                    item.get("distance_max_m"), item.get("intensity_zone"), item.get("notes"),
                ),
            )
            count += 1
    return count


def seed_alternatives(
    cur: psycopg.Cursor,
    alternatives: list[list[Any]],
    exercise_ids: dict[str, str],
) -> int:
    for original_code, alternative_code, *_ in alternatives:
        if original_code not in exercise_ids or alternative_code not in exercise_ids:
            raise ValueError(
                f"Alternative references unknown exercise: {original_code} -> {alternative_code}"
            )

    for original_code, alternative_code, priority, reason in alternatives:
        cur.execute(
            """
            INSERT INTO exercise_alternatives (
                original_exercise_id, alternative_exercise_id, priority, reason
            )
            VALUES (%s, %s, %s, %s)
            ON CONFLICT (original_exercise_id, alternative_exercise_id) DO UPDATE SET
                priority = EXCLUDED.priority,
                reason = EXCLUDED.reason
            """,
            (exercise_ids[original_code], exercise_ids[alternative_code], priority, reason),
        )
    return len(alternatives)


def main() -> int:
    parser = argparse.ArgumentParser(description="Seed Fitness Tracker program data into Neon PostgreSQL.")
    parser.add_argument("seed_file", nargs="?", default="program_v1.json", help="Path to program seed JSON.")
    args = parser.parse_args()

    load_dotenv()
    database_url = os.getenv("DATABASE_URL")
    if not database_url:
        print("ERROR: DATABASE_URL is not set. Copy .env.example to .env and configure it.", file=sys.stderr)
        return 2

    payload = load_payload(Path(args.seed_file))
    program = payload["program"]
    templates = payload["templates"]

    # Validate all code references before opening the database transaction.
    catalog_codes = {item["code"] for item in payload["exercise_catalog"]}
    for template in templates:
        for prescription in template.get("prescriptions", []):
            if prescription["exercise_code"] not in catalog_codes:
                raise ValueError(
                    f"Missing catalog code {prescription['exercise_code']} "
                    f"used by {prescription['code']}."
                )
    for original, alternative, *_ in payload["alternatives"]:
        if original not in catalog_codes or alternative not in catalog_codes:
            raise ValueError(f"Alternative references missing catalog item: {original} -> {alternative}")

    with psycopg.connect(database_url) as conn:
        with conn.cursor() as cur:
            program_id = get_or_create_program(cur, program)
            exercise_ids = seed_catalog(cur, payload["exercise_catalog"])
            template_ids = seed_templates(cur, program_id, templates)
            prescription_count = seed_prescriptions(cur, templates, template_ids, exercise_ids)
            cardio_count = seed_cardio_prescriptions(cur, templates, template_ids)
            alternative_count = seed_alternatives(cur, payload["alternatives"], exercise_ids)

    print("Seed completed successfully.")
    print(f"Program: {program['code']} ({program['version']})")
    print(f"Templates: {len(template_ids)}")
    print(f"Catalog exercises: {len(exercise_ids)}")
    print(f"Exercise prescriptions: {prescription_count}")
    print(f"Cardio prescriptions: {cardio_count}")
    print(f"Alternatives: {alternative_count}")
    print("All writes were committed in one transaction.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
