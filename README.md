# Fitness Tracker — data model artifacts

Files:
- `fitness_schema.sql` — PostgreSQL DDL for Neon.
- `workout_import.schema.json` — JSON Schema for one workout import from ChatGPT.
- `program_v1.json` — seed data for the baseline 4-day Upper/Lower + Endurance program.

## Suggested first-run order
1. Create a Neon PostgreSQL database.
2. Run `fitness_schema.sql` in the Neon SQL Editor.
3. Import `program_v1.json` with a seed script that inserts the program, templates, exercise catalog, prescriptions and alternatives in one transaction.
4. Validate future workout JSON files against `workout_import.schema.json` before inserting them.

## Important implementation notes
- Use the stable `code` fields to map JSON to database UUIDs. Do not map by display name.
- `cardio_prescriptions` stores the four-week endurance rotation separately from actual `cardio_sessions`.
- `workout_templates.configuration` is reserved for template-level settings that do not justify separate relational columns.
- `exercise_sets.weight_kg` means the exact load convention used for that exercise. Keep the convention consistent. For dumbbell presses, record load per dumbbell; for barbell lifts, record total barbell load unless explicitly documented otherwise.
- For assisted pull-ups, store machine assistance in `assistance_kg`, not `weight_kg`.
- For unilateral exercises, store one set row per side (`left` and `right`) when side-specific performance is tracked. Do not double the recorded reps in calculations.
- Exclude `set_type='warmup'` from working-set volume and progression calculations.
- The program seed contains exercise alternatives and the mobility warm-up. It does not invent a generic warm-up for lower-body days because the source program did not specify one.
- The four-week endurance rotation is represented by `cardio_prescriptions` and should be inserted by the seed importer.
- `program_v1.json` includes all named alternatives from the supplied program. The three exercise names absent from the source catalog were added as explicit catalog records where needed for the alternatives.
- Review equipment-specific load conventions before using historical strength comparisons, especially Smith Machine exercises.


## Seed the baseline program

1. In Neon, create a project/database and open SQL Editor.
2. Run the full contents of `fitness_schema.sql` once.
3. In this folder, create a local `.env` by copying `.env.example`.
4. Put the Neon connection string in `.env`; do not commit or share it.
5. Install dependencies: `python -m pip install -r requirements.txt`
6. Run: `python seed_program.py program_v1.json`

The seed script uses stable codes and is safe to rerun. It does not delete records.
It creates/updates catalog, templates, prescriptions, cardio rotation and alternatives
inside one database transaction. The program version itself is immutable by code:
use a new program code for a genuinely new program version.


## Import a workout

1. Create a JSON file using `workout_import.schema.json` as the contract. `example_workout.json` shows the structure; replace its sample data before importing.
2. Install updated dependencies: `python -m pip install -r requirements.txt`.
3. Test the import without saving data: `python import_workout.py example_workout.json --dry-run`.
4. Import for real: `python import_workout.py example_workout.json`.

The importer validates JSON, resolves stable exercise/template/program codes, and inserts the session and related rows in one transaction. It calculates a SHA-256 hash of the normalized JSON to prevent importing the exact same document twice. A changed document is treated as a new import; do not edit an already-imported workout file and rerun it as a correction.

If a body-metrics object has no `measured_at`, the importer stores its measurement timestamp at 12:00 UTC on the workout date. Supply `measured_at` when the actual measurement time is known.


---

# iPhone PWA — тренувальний журнал

У цьому пакеті є перша робоча версія мобільного PWA:
- `app.py` — Flask API та серверний доступ до Neon.
- `templates/index.html` — екран застосунку.
- `static/app.js` — введення підходів, чернетки та офлайн-черга.
- `static/styles.css` — мобільний інтерфейс.
- `static/manifest.webmanifest` і `static/sw.js` — встановлення як PWA та кешування оболонки.

## Безпека

`DATABASE_URL`, `APP_PASSWORD` і `SECRET_KEY` зберігаються лише на сервері в `.env`.
Не додавай `.env` до Git і не надсилай його в чат.
Для доступу з iPhone через інтернет потрібен HTTPS.
Не публікуй застосунок без `APP_PASSWORD` і `SECRET_KEY`.

## Локальний запуск на Mac

1. У корені `fitness_tracker_artifacts` активуй середовище:
   `source .venv/bin/activate`
2. Встанови залежності:
   `python -m pip install -r requirements.txt`
3. Створи `.env` із `.env.example`, якщо ще не створив:
   `cp .env.example .env`
4. Заповни `DATABASE_URL`, `APP_PASSWORD` і `SECRET_KEY` у `.env`.
5. Запусти сервер:
   `python app.py`
6. Відкрий `http://127.0.0.1:5000`.

## Поточні можливості MVP

- Вхід за приватним паролем.
- Завантаження тренувань із активної програми `BALANCED_UL_1`.
- Запис ваги, повторень, RIR та часу для timed-вправ.
- Вибір альтернативної вправи з каталогу.
- Поля для сну, енергії, ваги тіла та тривалості.
- Запис кардіо: тип, час, дистанція, пульс та суб'єктивна інтенсивність.
- Автоматичне збереження чернетки в localStorage.
- Офлайн-черга з подальшою синхронізацією.
- Захист від повторного збереження одного client_session_id.

## Важливі обмеження першої версії

- Це MVP для перевірки введення даних, а не фінальний продукт.
- Чернетки зберігаються локально в браузері цього iPhone. Не очищай дані Safari, поки є незавершені тренування.
- Офлайн-режим дозволяє заповнити й поставити завершене тренування в чергу. Для першого відкриття та входу потрібне з'єднання.
- Для встановлення PWA на iPhone потрібен HTTPS-домен. Локальний `127.0.0.1` працює лише на Mac.
- Після першого тесту перевіримо збереження в Neon, перш ніж налаштовувати постійний доступ з iPhone.
- Деякі вправи на одну руку наразі зберігаються як один запис із повтореннями на обидві сторони. Окремий облік лівої та правої сторони додамо після тестування базового потоку.

## Update v2 — bodyweight, unilateral sets, history

Before deploying this version, run `migration_v2.sql` once in the Neon SQL Editor.
It adds `exercise_sets.is_bodyweight` and preserves all existing workout data.

This update adds:
- A per-exercise bodyweight checkbox. Optional external load can still be entered for weighted pull-ups/dips.
- Separate left/right weight, reps and RIR inputs for unilateral exercises. Each side is stored as its own set row.
- Automatic local draft saving on both input and change events, including bodyweight toggles.
- A read-only training history view for the latest 100 completed/partial sessions.

The history is view-only. Existing saved sessions are not editable or deleted.

## UI update (v3)
- Alternative exercise selection now switches set entry layout between unilateral (left/right) and bilateral (both) based on the selected exercise metadata.
- Saved sessions can be edited and deleted from Training History.
- Authenticated navigation is available in a fixed bottom bar: Templates, History, Settings. Logout is in Settings.
- No database migration is required for this update; it uses the existing session and exercise-set schema.
