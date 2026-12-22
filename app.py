#!/usr/bin/env python3
"""Private Fitness Tracker PWA backend. Keep DATABASE_URL and APP_PASSWORD server-side."""

from __future__ import annotations

import hashlib
import os
import uuid
from datetime import date
from functools import wraps
from typing import Any

import psycopg
from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request, session
from psycopg.rows import dict_row

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
load_dotenv(os.path.join(BASE_DIR, ".env"))

DATABASE_URL = os.getenv("DATABASE_URL")
APP_PASSWORD = os.getenv("APP_PASSWORD")
SECRET_KEY = os.getenv("SECRET_KEY") or os.urandom(32).hex()
APP_ENV = os.getenv("APP_ENV", "development")

app = Flask(__name__, static_folder="static", template_folder="templates")
app.secret_key = SECRET_KEY
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    SESSION_COOKIE_SECURE=(APP_ENV == "production"),
    PERMANENT_SESSION_LIFETIME=60 * 60 * 24 * 14,
    MAX_CONTENT_LENGTH=1_000_000,
)


def db():
    if not DATABASE_URL:
        raise RuntimeError("DATABASE_URL is not configured in .env")
    return psycopg.connect(DATABASE_URL, row_factory=dict_row)


def require_login(fn):
    @wraps(fn)
    def wrapped(*args, **kwargs):
        if not session.get("authenticated"):
            return jsonify({"error": "Authentication required"}), 401
        return fn(*args, **kwargs)
    return wrapped


def as_int(value, field, minimum=None, maximum=None):
    if value in (None, ""):
        return None
    try:
        result = int(value)
    except (TypeError, ValueError):
        raise ValueError(f"{field} must be an integer.")
    if minimum is not None and result < minimum:
        raise ValueError(f"{field} must be at least {minimum}.")
    if maximum is not None and result > maximum:
        raise ValueError(f"{field} must be at most {maximum}.")
    return result


def as_float(value, field, minimum=None, maximum=None):
    if value in (None, ""):
        return None
    try:
        result = float(value)
    except (TypeError, ValueError):
        raise ValueError(f"{field} must be a number.")
    if minimum is not None and result < minimum:
        raise ValueError(f"{field} must be at least {minimum}.")
    if maximum is not None and result > maximum:
        raise ValueError(f"{field} must be at most {maximum}.")
    return result


@app.get("/")
def index():
    return render_template("index.html")


@app.get("/manifest.webmanifest")
def manifest():
    return app.send_static_file("manifest.webmanifest")


@app.get("/sw.js")
def service_worker():
    response = app.send_static_file("sw.js")
    response.headers["Service-Worker-Allowed"] = "/"
    response.headers["Cache-Control"] = "no-cache"
    return response


@app.post("/api/login")
def login():
    if not APP_PASSWORD:
        return jsonify({"error": "APP_PASSWORD is not configured on the server."}), 503
    data = request.get_json(silent=True) or {}
    if not isinstance(data.get("password"), str) or data["password"] != APP_PASSWORD:
        return jsonify({"error": "Неправильний пароль."}), 401
    session.clear()
    session["authenticated"] = True
    session.permanent = True
    return jsonify({"ok": True})


@app.post("/api/logout")
def logout():
    session.clear()
    return jsonify({"ok": True})


@app.get("/api/me")
def me():
    return jsonify({"authenticated": bool(session.get("authenticated"))})


@app.get("/api/templates")
@require_login
def templates_list():
    with db() as conn, conn.cursor() as cur:
        cur.execute(
            """
            SELECT wt.code, wt.name, wt.workout_type, wt.focus,
                   wt.planned_duration_min, wt.planned_duration_max, wt.sequence
            FROM workout_templates wt
            JOIN training_programs tp ON tp.id = wt.program_id
            WHERE tp.code = 'BALANCED_UL_1' AND tp.status = 'active'
            ORDER BY wt.sequence
            """
        )
        return jsonify(cur.fetchall())


@app.get("/api/templates/<template_code>")
@require_login
def template_detail(template_code):
    with db() as conn, conn.cursor() as cur:
        cur.execute(
            """
            SELECT wt.id, wt.code, wt.name, wt.workout_type, wt.focus,
                   wt.planned_duration_min, wt.planned_duration_max, wt.program_id
            FROM workout_templates wt
            JOIN training_programs tp ON tp.id = wt.program_id
            WHERE wt.code = %s AND tp.code = 'BALANCED_UL_1' AND tp.status = 'active'
            """,
            (template_code,),
        )
        template = cur.fetchone()
        if not template:
            return jsonify({"error": "Тренування не знайдено."}), 404

        cur.execute(
            """
            SELECT ep.id AS prescription_id, ep.code AS prescription_code,
                   ep.sequence, ep.exercise_phase, ep.planned_sets,
                   ep.rep_min, ep.rep_max, ep.duration_min_sec, ep.duration_max_sec,
                   ep.target_rir_min, ep.target_rir_max, ep.rest_seconds,
                   ep.superset_group, ep.notes AS prescription_notes,
                   ec.id AS exercise_id, ec.code AS exercise_code, ec.name AS exercise_name,
                   ec.category, ec.measurement_type, ec.laterality, ec.equipment,
                   ec.muscle_groups
            FROM exercise_prescriptions ep
            JOIN exercise_catalog ec ON ec.id = ep.exercise_id
            WHERE ep.template_id = %s AND ep.exercise_phase = 'main'
            ORDER BY ep.sequence
            """,
            (template["id"],),
        )
        exercises = cur.fetchall()

        for exercise in exercises:
            cur.execute(
                """
                SELECT alt.code, alt.name, alt.laterality, alt.measurement_type, alt.equipment
                FROM exercise_alternatives ea
                JOIN exercise_catalog alt ON alt.id = ea.alternative_exercise_id
                WHERE ea.original_exercise_id = %s
                ORDER BY ea.priority, alt.name
                """,
                (exercise["exercise_id"],),
            )
            exercise["alternatives"] = cur.fetchall()

        cardio = []
        if template["workout_type"] == "endurance":
            cur.execute(
                """
                SELECT rotation_week, activity_type, duration_min_seconds,
                       duration_max_seconds, distance_min_m, distance_max_m,
                       intensity_zone
                FROM cardio_prescriptions
                WHERE template_id = %s
                ORDER BY rotation_week
                """,
                (template["id"],),
            )
            cardio = cur.fetchall()

        return jsonify({
            "template": {k: v for k, v in template.items() if k != "id"},
            "exercises": exercises,
            "cardio_prescriptions": cardio,
        })


@app.get("/api/sessions")
@require_login
def sessions_history():
    """Read-only list of saved training sessions and their exercise sets."""
    with db() as conn, conn.cursor() as cur:
        cur.execute("""
            SELECT ws.id, ws.workout_date, ws.duration_minutes, ws.sleep_hours,
                   ws.energy_level, ws.body_weight_kg, ws.status, ws.general_notes,
                   wt.name AS template_name, wt.code AS template_code, wt.workout_type
            FROM workout_sessions ws
            JOIN workout_templates wt ON wt.id = ws.template_id
            WHERE ws.status IN ('completed', 'partial')
            ORDER BY ws.workout_date DESC, ws.imported_at DESC
            LIMIT 100
        """)
        sessions = cur.fetchall()
        for item in sessions:
            # Return ISO dates: Safari reliably supports them in date inputs and labels.
            item["workout_date"] = item["workout_date"].isoformat() if item.get("workout_date") else None
            cur.execute("""
                SELECT se.id AS session_exercise_id, ec.name AS exercise_name, ec.code AS exercise_code,
                       base_ec.code AS substitution_for_code,
                       se.sequence, se.is_substitution, se.substituted_for_exercise_id,
                       es.set_number, es.weight_kg, es.reps, es.duration_seconds,
                       es.rir, es.assistance_kg, es.side, es.is_bodyweight
                FROM session_exercises se
                JOIN exercise_catalog ec ON ec.id = se.exercise_id
                LEFT JOIN exercise_catalog base_ec ON base_ec.id = se.substituted_for_exercise_id
                LEFT JOIN exercise_sets es ON es.session_exercise_id = se.id
                WHERE se.session_id = %s
                ORDER BY se.sequence, es.set_number,
                         CASE es.side WHEN 'left' THEN 1 WHEN 'right' THEN 2 ELSE 0 END
            """, (item['id'],))
            rows = cur.fetchall()
            grouped = {}
            for row in rows:
                key = str(row["session_exercise_id"])
                if key not in grouped:
                    grouped[key] = {"exercise_name":row["exercise_name"],"exercise_code":row["exercise_code"],
                                    "sequence":row["sequence"],"is_substitution":row["is_substitution"],
                                    "substitution_for_code":row["substitution_for_code"],"sets":[]}
                if row["set_number"] is not None:
                    grouped[key]["sets"].append({k:row[k] for k in ("set_number","weight_kg","reps","duration_seconds","rir","assistance_kg","side","is_bodyweight")})
            item['exercises'] = list(grouped.values())
            cur.execute("""
                SELECT activity_type, duration_seconds, distance_m, avg_heart_rate,
                       max_heart_rate, perceived_effort, intensity_zone, notes
                FROM cardio_sessions WHERE session_id = %s
                ORDER BY id
            """, (item['id'],))
            item['cardio'] = cur.fetchall()
            item['id'] = str(item['id'])
        return jsonify(sessions)


def replace_session_details(cur, session_id, template_id, exercises, cardio_items):
    """Replace editable child records for an existing session."""
    cur.execute("DELETE FROM session_exercises WHERE session_id = %s", (session_id,))
    cur.execute("DELETE FROM cardio_sessions WHERE session_id = %s", (session_id,))
    for item in exercises:
        exercise_code = item.get("exercise_code")
        cur.execute("SELECT id FROM exercise_catalog WHERE code = %s", (exercise_code,))
        exercise_row = cur.fetchone()
        if not exercise_row:
            raise ValueError(f"Вправу не знайдено в каталозі: {exercise_code}")
        substitution_for_id = None
        substitution_for_code = item.get("substitution_for_code")
        if substitution_for_code:
            cur.execute("SELECT id FROM exercise_catalog WHERE code = %s", (substitution_for_code,))
            substitute_row = cur.fetchone()
            if not substitute_row:
                raise ValueError(f"Базову вправу для заміни не знайдено: {substitution_for_code}")
            substitution_for_id = substitute_row["id"]
            if substitution_for_id == exercise_row["id"]:
                raise ValueError("Вправа не може бути заміною самої себе.")
        prescription_id = None
        prescription_code = item.get("prescription_code")
        if prescription_code and not substitution_for_code:
            cur.execute("SELECT id FROM exercise_prescriptions WHERE code = %s AND template_id = %s AND exercise_id = %s",
                        (prescription_code, template_id, exercise_row["id"]))
            prescription = cur.fetchone()
            if not prescription:
                raise ValueError(f"Призначення не відповідає вправі: {prescription_code}")
            prescription_id = prescription["id"]
        cur.execute("""
            INSERT INTO session_exercises (session_id, exercise_id, prescription_id, sequence,
                is_substitution, substituted_for_exercise_id, superset_group, notes)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s) RETURNING id
        """, (session_id, exercise_row["id"], prescription_id, int(item.get("sequence",1)),
              bool(substitution_for_id), substitution_for_id, item.get("superset_group"), item.get("notes")))
        se_id = cur.fetchone()["id"]
        for st in item.get("sets") or []:
            number = as_int(st.get("number"), "Номер підходу", 1, 50)
            reps = as_int(st.get("reps"), "Повторення", 0, 1000)
            seconds = as_int(st.get("duration_seconds"), "Тривалість підходу", 0, 86400)
            weight = as_float(st.get("weight_kg"), "Робоча вага", 0, 1000)
            assistance = as_float(st.get("assistance_kg"), "Допомога", 0, 1000)
            rir = as_float(st.get("rir"), "RIR", 0, 10)
            side = st.get("side", "both")
            bodyweight = bool(st.get("is_bodyweight", False))
            if side not in ("left", "right", "both", "alternating"):
                raise ValueError("Некоректна сторона для підходу.")
            set_type = st.get("type") or ("timed" if seconds is not None else "working")
            if set_type not in ("warmup", "working", "dropset", "backoff", "amrap", "timed"):
                raise ValueError("Некоректний тип підходу.")
            if all(v is None for v in (weight, reps, seconds, assistance)):
                raise ValueError(f"Підхід {number}: додай вагу, повторення або час.")
            cur.execute("""
                INSERT INTO exercise_sets (session_exercise_id,set_number,set_type,weight_kg,reps,
                    duration_seconds,rir,assistance_kg,side,notes,is_bodyweight)
                VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            """, (se_id,number,set_type,weight,reps,seconds,rir,assistance,side,st.get("notes"),bodyweight))
    for c in cardio_items:
        activity = c.get("activity_type")
        if activity not in ("swimming", "cycling", "running"):
            raise ValueError("Некоректний тип кардіо.")
        cur.execute("""
            INSERT INTO cardio_sessions (session_id,activity_type,duration_seconds,distance_m,avg_heart_rate,
                max_heart_rate,perceived_effort,intensity_zone,notes)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)
        """, (session_id,activity,as_int(c.get("duration_seconds"),"Тривалість кардіо",0,86400),
              as_float(c.get("distance_m"),"Дистанція кардіо",0,1000000),
              as_int(c.get("avg_heart_rate"),"Середній пульс",1,250),
              as_int(c.get("max_heart_rate"),"Максимальний пульс",1,250),
              as_int(c.get("perceived_effort"),"Суб'єктивна інтенсивність",1,10),
              c.get("intensity_zone"),c.get("notes")))


@app.put("/api/sessions/<session_id>")
@require_login
def update_session(session_id):
    payload = request.get_json(silent=True) or {}
    try:
        session_uuid = uuid.UUID(session_id)
        workout_date = date.fromisoformat(payload.get("date", ""))
        duration = as_int(payload.get("duration_minutes"), "Тривалість", 0, 1440)
        sleep = as_float(payload.get("sleep_hours"), "Сон", 0, 24)
        energy = as_int(payload.get("energy_level"), "Енергія", 1, 5)
        body_weight = as_float(payload.get("body_weight_kg"), "Вага тіла", 1, 500)
        status = payload.get("status", "completed")
        if status not in ("completed", "partial"):
            raise ValueError("Некоректний статус тренування.")
        with db() as conn, conn.cursor() as cur:
            cur.execute("""SELECT ws.id, wt.id AS template_id FROM workout_sessions ws
                JOIN workout_templates wt ON wt.id=ws.template_id WHERE ws.id=%s FOR UPDATE""", (session_uuid,))
            existing = cur.fetchone()
            if not existing:
                return jsonify({"error":"Тренування не знайдено."}),404
            cur.execute("""UPDATE workout_sessions SET workout_date=%s,duration_minutes=%s,sleep_hours=%s,
                energy_level=%s,body_weight_kg=%s,status=%s,general_notes=%s WHERE id=%s""",
                (workout_date,duration,sleep,energy,body_weight,status,payload.get("general_notes"),session_uuid))
            replace_session_details(cur, session_uuid, existing["template_id"], payload.get("exercises") or [], payload.get("cardio") or [])
        return jsonify({"ok":True,"session_id":str(session_uuid)})
    except (ValueError, TypeError) as exc:
        return jsonify({"error":str(exc)}),400
    except psycopg.Error:
        app.logger.exception("Database error while updating workout")
        return jsonify({"error":"Помилка бази даних. Зміни не збережено."}),500


@app.delete("/api/sessions/<session_id>")
@require_login
def delete_session(session_id):
    try:
        session_uuid = uuid.UUID(session_id)
    except ValueError:
        return jsonify({"error":"Некоректний ID тренування."}),400
    with db() as conn, conn.cursor() as cur:
        cur.execute("DELETE FROM workout_sessions WHERE id=%s RETURNING id", (session_uuid,))
        if not cur.fetchone():
            return jsonify({"error":"Тренування не знайдено."}),404
    return jsonify({"ok":True})


@app.get("/api/history/<exercise_code>")
@require_login
def exercise_history(exercise_code):
    """Return the most recent completed session for an exercise."""
    with db() as conn, conn.cursor() as cur:
        cur.execute(
            """
            SELECT ws.workout_date, es.set_number, es.weight_kg, es.reps,
                   es.duration_seconds, es.rir, es.assistance_kg, es.side
            FROM session_exercises se
            JOIN exercise_catalog ec ON ec.id = se.exercise_id
            JOIN workout_sessions ws ON ws.id = se.session_id
            JOIN exercise_sets es ON es.session_exercise_id = se.id
            WHERE ec.code = %s AND ws.status IN ('completed', 'partial')
            ORDER BY ws.workout_date DESC, es.set_number
            LIMIT 8
            """,
            (exercise_code,),
        )
        return jsonify(cur.fetchall())


@app.post("/api/sessions")
@require_login
def create_session():
    payload = request.get_json(silent=True)
    if not isinstance(payload, dict):
        return jsonify({"error": "Некоректні дані тренування."}), 400

    try:
        client_id = str(uuid.UUID(payload.get("client_session_id", "")))
        workout_date = date.fromisoformat(payload.get("date", ""))
        template_code = payload.get("template_code")
        if not template_code:
            raise ValueError("Не вибрано тип тренування.")

        duration = as_int(payload.get("duration_minutes"), "Тривалість", 0, 1440)
        sleep = as_float(payload.get("sleep_hours"), "Сон", 0, 24)
        energy = as_int(payload.get("energy_level"), "Енергія", 1, 5)
        body_weight = as_float(payload.get("body_weight_kg"), "Вага тіла", 1, 500)
        status = payload.get("status", "completed")
        if status not in ("completed", "partial"):
            raise ValueError("Некоректний статус тренування.")

        exercises = payload.get("exercises") or []
        cardio_items = payload.get("cardio") or []
        if not isinstance(exercises, list) or not isinstance(cardio_items, list):
            raise ValueError("Некоректний список вправ або кардіо.")

        import_hash = hashlib.sha256(f"pwa:{client_id}".encode()).hexdigest()

        with db() as conn, conn.cursor() as cur:
            cur.execute("SELECT id FROM workout_sessions WHERE import_hash = %s", (import_hash,))
            existing = cur.fetchone()
            if existing:
                return jsonify({"ok": True, "duplicate": True, "session_id": str(existing["id"])})

            cur.execute(
                """
                SELECT wt.id, wt.program_id, wt.workout_type
                FROM workout_templates wt
                JOIN training_programs tp ON tp.id = wt.program_id
                WHERE wt.code = %s AND tp.code = 'BALANCED_UL_1'
                """,
                (template_code,),
            )
            template = cur.fetchone()
            if not template:
                raise ValueError("Шаблон тренування не знайдено в активній програмі.")

            cur.execute(
                """
                INSERT INTO workout_sessions (
                    program_id, template_id, workout_date, duration_minutes,
                    sleep_hours, energy_level, body_weight_kg, status,
                    general_notes, import_hash
                ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                RETURNING id
                """,
                (
                    template["program_id"], template["id"], workout_date, duration,
                    sleep, energy, body_weight, status,
                    payload.get("general_notes"), import_hash,
                ),
            )
            session_id = str(cur.fetchone()["id"])

            for item in exercises:
                exercise_code = item.get("exercise_code")
                if not exercise_code:
                    raise ValueError("У записі вправи відсутній exercise_code.")
                cur.execute("SELECT id FROM exercise_catalog WHERE code = %s", (exercise_code,))
                exercise_row = cur.fetchone()
                if not exercise_row:
                    raise ValueError(f"Вправу не знайдено в каталозі: {exercise_code}")
                exercise_id = exercise_row["id"]

                substitution_for_id = None
                substitution_for_code = item.get("substitution_for_code")
                if substitution_for_code:
                    cur.execute("SELECT id FROM exercise_catalog WHERE code = %s", (substitution_for_code,))
                    substitute_row = cur.fetchone()
                    if not substitute_row:
                        raise ValueError(f"Базову вправу для заміни не знайдено: {substitution_for_code}")
                    substitution_for_id = substitute_row["id"]
                    if substitution_for_id == exercise_id:
                        raise ValueError("Вправа не може бути заміною самої себе.")

                prescription_id = None
                prescription_code = item.get("prescription_code")
                if prescription_code and not substitution_for_code:
                    cur.execute(
                        """
                        SELECT id FROM exercise_prescriptions
                        WHERE code = %s AND template_id = %s AND exercise_id = %s
                        """,
                        (prescription_code, template["id"], exercise_id),
                    )
                    prescription = cur.fetchone()
                    if not prescription:
                        raise ValueError(f"Призначення не відповідає вправі: {prescription_code}")
                    prescription_id = prescription["id"]

                cur.execute(
                    """
                    INSERT INTO session_exercises (
                        session_id, exercise_id, prescription_id, sequence,
                        is_substitution, substituted_for_exercise_id, superset_group, notes
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
                    RETURNING id
                    """,
                    (
                        session_id, exercise_id, prescription_id, int(item.get("sequence", 1)),
                        bool(substitution_for_id), substitution_for_id,
                        item.get("superset_group"), item.get("notes"),
                    ),
                )
                session_exercise_id = cur.fetchone()["id"]

                for set_item in item.get("sets") or []:
                    number = as_int(set_item.get("number"), "Номер підходу", 1, 50)
                    reps = as_int(set_item.get("reps"), "Повторення", 0, 1000)
                    duration_seconds = as_int(set_item.get("duration_seconds"), "Тривалість підходу", 0, 86400)
                    distance_m = as_float(set_item.get("distance_m"), "Дистанція", 0, 1000000)
                    weight = as_float(set_item.get("weight_kg"), "Робоча вага", 0, 1000)
                    assistance = as_float(set_item.get("assistance_kg"), "Допомога", 0, 1000)
                    rir = as_float(set_item.get("rir"), "RIR", 0, 10)
                    side = set_item.get("side", "both")
                    is_bodyweight = bool(set_item.get("is_bodyweight", False))
                    if side not in ("left", "right", "both", "alternating"):
                        raise ValueError("Некоректна сторона для підходу.")
                    set_type = set_item.get("type") or ("timed" if duration_seconds is not None else "working")
                    if set_type not in ("warmup", "working", "dropset", "backoff", "amrap", "timed"):
                        raise ValueError("Некоректний тип підходу.")
                    if all(v is None for v in (weight, reps, duration_seconds, distance_m, assistance)):
                        raise ValueError(f"Підхід {number}: додай вагу, повторення або час.")

                    cur.execute(
                        """
                        INSERT INTO exercise_sets (
                            session_exercise_id, set_number, set_type, weight_kg,
                            reps, duration_seconds, distance_m, rir, assistance_kg, side, notes,
                            is_bodyweight
                        ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        """,
                        (
                            session_exercise_id, number, set_type, weight, reps,
                            duration_seconds, distance_m, rir, assistance, side,
                            set_item.get("notes"), is_bodyweight,
                        ),
                    )

            for cardio in cardio_items:
                activity = cardio.get("activity_type")
                if activity not in ("swimming", "cycling", "running"):
                    raise ValueError("Некоректний тип кардіо.")
                cur.execute(
                    """
                    INSERT INTO cardio_sessions (
                        session_id, activity_type, duration_seconds, distance_m,
                        avg_heart_rate, max_heart_rate, avg_pace_seconds_per_km,
                        avg_speed_kmh, elevation_gain_m, perceived_effort,
                        intensity_zone, notes
                    ) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                    """,
                    (
                        session_id, activity,
                        as_int(cardio.get("duration_seconds"), "Тривалість кардіо", 0, 86400),
                        as_float(cardio.get("distance_m"), "Дистанція кардіо", 0, 1000000),
                        as_int(cardio.get("avg_heart_rate"), "Середній пульс", 1, 250),
                        as_int(cardio.get("max_heart_rate"), "Максимальний пульс", 1, 250),
                        as_int(cardio.get("avg_pace_seconds_per_km"), "Темп", 0, 100000),
                        as_float(cardio.get("avg_speed_kmh"), "Швидкість", 0, 200),
                        as_float(cardio.get("elevation_gain_m"), "Набір висоти", 0, 100000),
                        as_int(cardio.get("perceived_effort"), "Суб'єктивна інтенсивність", 1, 10),
                        cardio.get("intensity_zone"), cardio.get("notes"),
                    ),
                )

            return jsonify({"ok": True, "duplicate": False, "session_id": session_id})

    except ValueError as exc:
        return jsonify({"error": str(exc)}), 400
    except psycopg.Error:
        app.logger.exception("Database error while saving workout")
        return jsonify({"error": "Помилка бази даних. Тренування не збережено."}), 500


@app.get("/health")
def health():
    return jsonify({"ok": True})


if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.getenv("PORT", "5000")), debug=(APP_ENV == "development"))
