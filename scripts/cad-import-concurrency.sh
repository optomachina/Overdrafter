#!/usr/bin/env bash
# Multi-session concurrency checks for the CAD package import functions
# (OVD-1205, supabase/migrations/20261203062130_cad_package_imports.sql).
#
# Runs pairs of psql sessions against a DISPOSABLE database that has every
# migration applied (it commits its own fixture rows and never cleans them up):
#   1. identity race: a part-number import and a file-name-only import of the
#      same file resolve at the same time -> one item, not two;
#   2. lock order vs a version insert that holds the pdm-item-version lock
#      (the pdm_assign_version_number trigger path) -> no deadlock;
#   3. lock order vs pdm_record_upload on the same item, both ways -> no deadlock;
#   4. two concurrent retries of a failed import -> one new attempt, one queued task.
#
# usage: CAD_IMPORT_CONCURRENCY_DISPOSABLE=1 scripts/cad-import-concurrency.sh -h HOST -p PORT -U USER -d DB
# The connection arguments are passed to psql unchanged; the user must be a superuser
# (it writes fixtures directly and switches to service_role).
set -euo pipefail
if [[ "${CAD_IMPORT_CONCURRENCY_DISPOSABLE:-}" != "1" ]]; then
  echo "refusing to run: set CAD_IMPORT_CONCURRENCY_DISPOSABLE=1 and point it at a throwaway database" >&2
  exit 2
fi
PSQL=(psql -X -q -t -A -v ON_ERROR_STOP=1 "$@")
OUT=$(mktemp -d)
trap 'rm -rf "$OUT"' EXIT
uuid() { cat /proc/sys/kernel/random/uuid; }
fail() { echo "FAIL: $*" >&2; for f in "$OUT"/*.log; do [[ -s "$f" ]] && { echo "--- $f" >&2; cat "$f" >&2; }; done; exit 1; }

ORG=$(uuid); USR=$(uuid); PROJECT=$(uuid); JOB=$(uuid)
ZIP1=$(uuid); ZIP2=$(uuid); ZIP3=$(uuid)
F1=$(uuid); F2=$(uuid); F3=$(uuid); F4=$(uuid); F5=$(uuid); F6=$(uuid)
SUFFIX=${ORG:0:8}
SERVICE="set local role service_role; select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', true);"

{
"${PSQL[@]}" <<SQL
insert into auth.users (id, aud, role, email) values ('$USR', 'authenticated', 'authenticated', 'conc-$SUFFIX@example.test');
insert into public.organizations (id, name, slug) values ('$ORG', 'Concurrency $SUFFIX', 'conc-$SUFFIX');
insert into public.projects (id, organization_id, owner_user_id, name) values ('$PROJECT', '$ORG', '$USR', 'Concurrency');
insert into public.jobs (id, organization_id, created_by, title, project_id) values ('$JOB', '$ORG', '$USR', 'Concurrency', '$PROJECT');
insert into public.project_jobs (project_id, job_id, created_by) values ('$PROJECT', '$JOB', '$USR');
insert into public.job_files (id, job_id, organization_id, uploaded_by, storage_path, original_name, normalized_name, file_kind)
select id::uuid, '$JOB', '$ORG', '$USR', 'conc/' || id, name, lower(name), 'cad'
from (values ('$ZIP1', 'one.zip'), ('$ZIP2', 'two.zip'), ('$ZIP3', 'three.zip'),
  ('$F1', 'race.SLDPRT'), ('$F2', 'race.SLDPRT'), ('$F3', 'race.SLDPRT'), ('$F4', 'race.SLDPRT'),
  ('$F5', 'race.SLDPRT'), ('$F6', 'race.SLDPRT')) file(id, name);
begin;
$SERVICE
select public.cad_import_request('$ZIP1', 'packgo_zip');
select public.cad_import_request('$ZIP2', 'packgo_zip');
select public.cad_import_request('$ZIP3', 'packgo_zip');
commit;
begin;
$SERVICE
select public.cad_import_progress((select id from public.cad_imports where source_job_file_id = '$ZIP1'), 1, 10, 0);
select public.cad_import_progress((select id from public.cad_imports where source_job_file_id = '$ZIP2'), 1, 10, 0);
commit;
SQL
} > /dev/null
IMP1=$("${PSQL[@]}" -c "select id from public.cad_imports where source_job_file_id = '$ZIP1'")
IMP2=$("${PSQL[@]}" -c "select id from public.cad_imports where source_job_file_id = '$ZIP2'")
IMP3=$("${PSQL[@]}" -c "select id from public.cad_imports where source_job_file_id = '$ZIP3'")
resolve() { # import part_number_sql file_id sha_char
  echo "select outcome from public.cad_import_resolve_item('$1', 1, 'part', $2, 'race.SLDPRT', 'Race', '$3', repeat('$4', 64), false, null, null, null, null);"
}

# 1. Identity race ----------------------------------------------------------------
{ echo "begin; $SERVICE"; resolve "$IMP1" "'RACE-1'" "$F1" a; echo "select pg_sleep(2); commit;"; } | "${PSQL[@]}" > "$OUT/1a.log" 2>&1 &
A=$!
sleep 0.5
{ echo "begin; $SERVICE"; resolve "$IMP2" "null" "$F2" a; echo "commit;"; } | "${PSQL[@]}" > "$OUT/1b.log" 2>&1 &
B=$!
wait $A || fail "identity race: session A"
wait $B || fail "identity race: session B"
ITEMS=$("${PSQL[@]}" -c "select count(*) from public.items where organization_id = '$ORG'")
[[ "$ITEMS" == "1" ]] || fail "identity race: expected 1 item, found $ITEMS"
grep -qx reused "$OUT/1b.log" || fail "identity race: the file-name import did not reuse the part-number item"
echo "ok 1 - a part-number and a file-name import of one file make one item"
ITEM=$("${PSQL[@]}" -c "select id from public.items where organization_id = '$ORG'")

# 2. Lock order vs the version trigger path -----------------------------------------
{ echo "begin; select pg_advisory_xact_lock(hashtextextended('pdm-item-version:$ITEM', 0)); select pg_sleep(1.5);
  insert into public.item_versions (item_id, organization_id, job_file_id, content_sha256) values ('$ITEM', '$ORG', '$F3', repeat('c', 64));
  commit;"; } | "${PSQL[@]}" > "$OUT/2a.log" 2>&1 &
A=$!
sleep 0.5
{ echo "begin; $SERVICE"; resolve "$IMP1" "'RACE-1'" "$F4" d; echo "commit;"; } | "${PSQL[@]}" > "$OUT/2b.log" 2>&1 &
B=$!
wait $A || fail "trigger lock order: version insert"
wait $B || fail "trigger lock order: import"
grep -qi deadlock "$OUT"/2*.log && fail "trigger lock order: deadlock"
grep -qx new_version "$OUT/2b.log" || fail "trigger lock order: the import did not add a version after the insert"
echo "ok 2 - an import waiting behind a version insert on the same item does not deadlock"

# 3. Lock order vs pdm_record_upload, both ways ----------------------------------------
upload="select public.pdm_record_upload('$ORG', '$PROJECT', null, 'part', 'RACE-1', 'race.SLDPRT', 'Race', '$F5', 'upload', null);"
{ echo "begin; $upload select pg_sleep(1.5); commit;"; } | "${PSQL[@]}" > "$OUT/3a.log" 2>&1 &
A=$!
sleep 0.5
{ echo "begin; $SERVICE"; resolve "$IMP1" "'RACE-1'" "$F6" e; echo "commit;"; } | "${PSQL[@]}" > "$OUT/3b.log" 2>&1 &
B=$!
wait $A || fail "upload lock order: upload first"
wait $B || fail "upload lock order: import second"
{ echo "begin; $SERVICE"; resolve "$IMP2" "'RACE-1'" "$F2" f; echo "select pg_sleep(1.5); commit;"; } | "${PSQL[@]}" > "$OUT/3c.log" 2>&1 &
A=$!
sleep 0.5
{ echo "begin; ${upload/$F5/$F1}"; echo "commit;"; } | "${PSQL[@]}" > "$OUT/3d.log" 2>&1 &
B=$!
wait $A || fail "upload lock order: import first"
wait $B || fail "upload lock order: upload second"
grep -qi deadlock "$OUT"/3*.log && fail "upload lock order: deadlock"
ITEMS=$("${PSQL[@]}" -c "select count(*) from public.items where organization_id = '$ORG'")
[[ "$ITEMS" == "1" ]] || fail "upload lock order: expected 1 item, found $ITEMS"
echo "ok 3 - imports and pdm_record_upload on the same item do not deadlock in either order"

# 4. Concurrent retries --------------------------------------------------------------
"${PSQL[@]}" -c "begin; $SERVICE select public.cad_import_finish('$IMP3', 1, 'failed', null, null, null, 'crash'); commit;" > /dev/null
{ echo "begin; $SERVICE select public.cad_import_request('$ZIP3', 'packgo_zip'); select pg_sleep(1); commit;"; } | "${PSQL[@]}" > "$OUT/4a.log" 2>&1 &
A=$!
sleep 0.3
{ echo "begin; $SERVICE select public.cad_import_request('$ZIP3', 'packgo_zip'); commit;"; } | "${PSQL[@]}" > "$OUT/4b.log" 2>&1 &
B=$!
wait $A || fail "retry: session A"
wait $B || fail "retry: session B"
STATE=$("${PSQL[@]}" -c "select status || ':' || attempt from public.cad_imports where id = '$IMP3'")
[[ "$STATE" == "queued:2" ]] || fail "retry: expected queued:2, found $STATE"
QUEUED=$("${PSQL[@]}" -c "select count(*) from public.work_queue where task_type::text = 'cad_package_import' and payload ->> 'cad_import_id' = '$IMP3' and status::text = 'queued'")
[[ "$QUEUED" == "1" ]] || fail "retry: expected 1 queued task, found $QUEUED"
STALE=$("${PSQL[@]}" -c "select (payload ->> 'attempt') from public.work_queue where task_type::text = 'cad_package_import' and payload ->> 'cad_import_id' = '$IMP3' and status::text = 'cancelled'")
[[ "$STALE" == "1" ]] || fail "retry: the first attempt's task was not cancelled ($STALE)"
echo "ok 4 - two concurrent retries make one new attempt with one queued task"
echo "all concurrency checks passed"
