#!/usr/bin/env python3
"""Validate and import one workout JSON document into Fitness Tracker."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sys
from datetime import date
from pathlib import Path
from typing import Any

import psycopg
from dotenv import load_dotenv
from jsonschema import Draft202012Validator, FormatChecker
from psycopg.types.json import Jsonb

BASE_DIR = Path(__file__).resolve().parent
SCHEMA_PATH = BASE_DIR / "workout_import.schema.json"


def load_json(path: Path) -> dict[str, Any]:
    try:
        with path.open("r", encoding="utf-8") as file:
            data = json.load(file)
    except json.JSONDecodeError as exc:
        raise ValueError(f"Invalid JSON at line {exc.lineno}, column {exc.colno}: {exc.msg}") from exc
    if not isinstance(data, dict):
        raise ValueError("The import document must be a JSON object.")
    return data


def validate_payload(payload: dict[str, Any], schema: dict[str, Any]) -> None:
    validator = Draft202012Validator(schema, format_checker=FormatChecker())
    errors = sorted(validator.iter_errors(payload), key=lambda error: list(map(str, error.absolute_path)))
    if errors:
        lines = ["JSON validation failed:"]
        for error in errors:
            location = ".".join(str(part) for part in error.absolute_path) or "root"
            lines.append(f"  - {location}: {error.message}")
        raise ValueError("\n".join(lines))


def get_id(cur: psycopg.Cursor, query: str, params: tuple[Any, ...], description: str) -> str | None:
    cur.execute(query, params)
    row = cur.fetchone()
    if row is None:
        raise ValueError(f"Unknown {description}: {params[0]}")
    return str(row[0]) if row[0] is not None else None


def import_workout(conn: psycopg.Connection, payload: dict[str, Any], dry_run: bool = False) -> tuple[str, bool]:
    canonical = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    import_hash = hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    workout = payload["workout"]

    with conn.transaction():
        with conn.cursor() as cur:
            cur.execute("SELECT id FROM workout_sessions WHERE import_hash = %s", (import_hash,))
            existing = cur.fetchone()
            if existing:
                return str(existing[0]), False

            program_id = None
            program_code = workout.get("program_code", "BALANCED_UL_1")
            if program_code:
                program_id = get_id(
                    cur,
                    "SELECT id FROM training_programs WHERE code = %s",
                    (program_code,),
                    "program code",
                )

            template_id = None
            template_code = workout.get("template_code")
            if template_code:
                cur.execute(
                    "SELECT id, program_id FROM workout_templates WHERE code = %s",
                    (template_code,),
                )
                template_row = cur.fetchone()
                if template_row is None:
                    raise ValueError(f"Unknown template code: {template_code}")
                template_id = str(template_row[0])
                template_program_id = str(template_row[1])
                if program_id and program_id != template_program_id:
                    raise ValueError(
                        f"Template {template_code} does not belong to program {program_code}."
                    )
                if not program_id:
                    program_id = template_program_id

            cur.execute(
                """INSERT INTO workout_sessions (
                    program_id, template_id, workout_date, started_at, duration_minutes,
                    sleep_hours, energy_level, body_weight_kg, status, training_phase,
                    planned_volume_modifier, general_notes, source_log, import_hash
                ) VALUES (
                    %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s
                ) RETURNING id""",
                (
                    program_id,
                    template_id,
                    workout["date"],
                    workout.get("started_at"),
                    workout.get("duration_minutes"),
                    workout.get("sleep_hours"),
                    workout.get("energy_level"),
                    workout.get("body_weight_kg"),
                    workout["status"],
                    workout.get("training_phase", "normal"),
                    workout.get("planned_volume_modifier"),
                    workout.get("general_notes"),
                    workout.get("source_log"),
                    import_hash,
                ),
            )
            session_id = str(cur.fetchone()[0])

            for exercise in payload["exercises"]:
                exercise_id = get_id(
                    cur,
                    "SELECT id FROM exercise_catalog WHERE code = %s",
                    (exercise["exercise_code"],),
                    "exercise code",
                )
                substituted_for_id = None
                substitution_code = exercise.get("substitution_for_code")
                if substitution_code:
                    substituted_for_id = get_id(
                        cur,
                        "SELECT id FROM exercise_catalog WHERE code = %s",
                        (substitution_code,),
                        "substitution exercise code",
                    )
                    if substituted_for_id == exercise_id:
                        raise ValueError("An exercise cannot be marked as a substitution for itself.")

                prescription_id = None
                prescription_code = exercise.get("prescription_code")
                if prescription_code:
                    prescription_id = get_id(
                        cur,
                        """SELECT id FROM exercise_prescriptions
                           WHERE code = %s AND template_id = %s AND exercise_id = %s""",
                        (prescription_code, template_id, exercise_id),
                        "matching prescription code",
                    )

                if template_id and not prescription_code:
                    cur.execute(
                        """SELECT id FROM exercise_prescriptions
                           WHERE template_id = %s AND exercise_id = %s
                           ORDER BY sequence LIMIT 1""",
                        (template_id, exercise_id),
                    )
                    row = cur.fetchone()
                    prescription_id = str(row[0]) if row else None

                cur.execute(
                    """INSERT INTO session_exercises (
                        session_id, exercise_id, prescription_id, sequence,
                        is_substitution, substituted_for_exercise_id, superset_group, notes
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                    RETURNING id""",
                    (
                        session_id,
                        exercise_id,
                        prescription_id,
                        exercise["sequence"],
                        substituted_for_id is not None,
                        substituted_for_id,
                        exercise.get("superset_group"),
                        exercise.get("notes"),
                    ),
                )
                session_exercise_id = str(cur.fetchone()[0])

                for set_data in exercise["sets"]:
                    cur.execute(
                        """INSERT INTO exercise_sets (
                            session_exercise_id, set_number, set_type, weight_kg, reps,
                            duration_seconds, distance_m, rir, assistance_kg, side, notes
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                        (
                            session_exercise_id,
                            set_data["number"],
                            set_data["type"],
                            set_data.get("weight_kg"),
                            set_data.get("reps"),
                            set_data.get("duration_seconds"),
                            set_data.get("distance_m"),
                            set_data.get("rir"),
                            set_data.get("assistance_kg"),
                            set_data["side"],
                            set_data.get("notes"),
                        ),
                    )

            for cardio in payload.get("cardio") or []:
                cur.execute(
                    """INSERT INTO cardio_sessions (
                        session_id, activity_type, duration_seconds, distance_m,
                        avg_heart_rate, max_heart_rate, avg_pace_seconds_per_km,
                        avg_speed_kmh, elevation_gain_m, perceived_effort,
                        intensity_zone, notes
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                    (
                        session_id,
                        cardio["activity_type"],
                        cardio.get("duration_seconds"),
                        cardio.get("distance_m"),
                        cardio.get("avg_heart_rate"),
                        cardio.get("max_heart_rate"),
                        cardio.get("avg_pace_seconds_per_km"),
                        cardio.get("avg_speed_kmh"),
                        cardio.get("elevation_gain_m"),
                        cardio.get("perceived_effort"),
                        cardio.get("intensity_zone"),
                        cardio.get("notes"),
                    ),
                )

            metrics = payload.get("body_metrics")
            if metrics and any(metrics.get(key) is not None for key in ("weight_kg", "waist_cm", "body_fat_pct")):
                measured_at = metrics.get("measured_at") or f"{workout['date']}T12:00:00+00:00"
                cur.execute(
                    """INSERT INTO body_metrics (
                        measured_at, weight_kg, waist_cm, body_fat_pct, notes
                    ) VALUES (%s, %s, %s, %s, %s)""",
                    (
                        measured_at,
                        metrics.get("weight_kg"),
                        metrics.get("waist_cm"),
                        metrics.get("body_fat_pct"),
                        metrics.get("notes"),
                    ),
                )

            analysis = payload.get("analysis")
            if analysis:
                cur.execute(
                    """INSERT INTO workout_analyses (
                        session_id, prompt_version, summary, performance_score,
                        improvements, regressions, recommendations, next_targets, raw_response
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)""",
                    (
                        session_id,
                        analysis.get("prompt_version"),
                        analysis.get("summary"),
                        analysis.get("performance_score"),
                        Jsonb(analysis.get("improvements", [])),
                        Jsonb(analysis.get("regressions", [])),
                        Jsonb(analysis.get("recommendations", [])),
                        Jsonb(analysis.get("next_targets", [])),
                        Jsonb(analysis),
                    ),
                )

            for note in payload.get("training_notes", []):
                cur.execute(
                    """INSERT INTO training_notes (session_id, category, severity, description)
                       VALUES (%s, %s, %s, %s)""",
                    (session_id, note["category"], note.get("severity"), note["description"]),
                )

            if dry_run:
                raise DryRunRollback(session_id)

            return session_id, True


class DryRunRollback(Exception):
    def __init__(self, session_id: str):
        self.session_id = session_id


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate and import a workout JSON file.")
    parser.add_argument("json_file", type=Path, help="Path to one workout JSON file")
    parser.add_argument("--dry-run", action="store_true", help="Validate and execute, then roll back all writes")
    args = parser.parse_args()

    load_dotenv(BASE_DIR / ".env")
    database_url = os.getenv("DATABASE_URL")
    if not database_url:
        print("ERROR: DATABASE_URL is missing. Set it in the .env file.", file=sys.stderr)
        return 2

    try:
        payload = load_json(args.json_file)
        schema = load_json(SCHEMA_PATH)
        validate_payload(payload, schema)

        try:
            with psycopg.connect(database_url) as conn:
                session_id, inserted = import_workout(conn, payload, dry_run=args.dry_run)
        except DryRunRollback as rollback:
            print("DRY RUN successful. All database writes were rolled back.")
            print(f"Validated session UUID: {rollback.session_id}")
            return 0

        if inserted:
            print("Workout imported successfully.")
            print(f"Session UUID: {session_id}")
        else:
            print("This exact workout JSON was already imported. No duplicate was created.")
            print(f"Session UUID: {session_id}")
        return 0

    except (ValueError, psycopg.Error) as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    except OSError as exc:
        print(f"ERROR: Could not read file: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
