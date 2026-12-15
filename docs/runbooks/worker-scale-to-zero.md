# Worker scale-to-zero (drain on request)

The CAD worker (`overdrafter-cad-worker`, project `overdrafter-worker-9133`,
region `us-west1`) used to run `min-instances=1` with CPU always allocated so its
poll loop could claim tasks every 5 seconds. That costs about $3.50 a day while the
queue is almost always empty.

## How it works

- `WORKER_DRAIN_ON_REQUEST=on` stops the continuous poll loop. The worker claims
  tasks only while a `POST /drain` request is in flight. The request stays open
  until a claim finds the queue empty (or readiness fails), then returns
  `{ mode, outcome, processed }`. Overlapping drain requests join the running drain.
- Because work only happens inside a request, Cloud Run can use request-based
  CPU (`--cpu-throttling`) and `min-instances=0`. Idle time is not billed.
- Cloud Scheduler job `overdrafter-worker-wake` (us-west1) sends `POST /drain`
  with an OIDC token for `overdrafter-worker-waker@overdrafter-worker-9133.iam.gserviceaccount.com`,
  which holds `roles/run.invoker` on the service only. No service-account keys.
  The service stays `--no-allow-unauthenticated`, so Cloud Run IAM is the caller check.
- Responses: 200 drained (or `mode: "loop"` when drain mode is off), 503 worker
  not ready, 500 drain error. Scheduler retries failed attempts.
- With drain mode off, `POST /drain` returns 200 immediately and the poll loop
  keeps working as before, so the scheduler is safe against either build.

Task latency is at most one scheduler interval plus a cold start. Cloud Run's
request timeout (3600 s) bounds one drain; anything left is picked up next run.

## Rollout

1. Merge and deploy this worker build. `worker/scripts/deploy-cloud-run.sh`
   defaults to `WORKER_DRAIN_ON_REQUEST=on` and `min-instances=0`, and then uses
   `--cpu-throttling` and `--concurrency 4`.
2. Point the scheduler at the drain route, every minute:

   ```sh
   gcloud scheduler jobs update http overdrafter-worker-wake \
     --project overdrafter-worker-9133 --location us-west1 \
     --uri https://overdrafter-cad-worker-bd5sgisc5q-uw.a.run.app/drain \
     --http-method POST --schedule "* * * * *"
   ```

3. Verify: enqueue one extraction, confirm `worker.task.start`/`complete` within
   about a minute and a 200 `POST /drain` in the request log, then confirm the
   instance count returns to zero.

Do not use `/healthz` for the wake URL: Cloud Run's front end reserves it and
returns 404 without reaching the container. Use `/health` or `/drain`.

## Rollback

Deploy with `WORKER_DRAIN_ON_REQUEST=off`. Drain mode and `min-instances=0` are
the deploy script defaults, so rollback must set the flag explicitly. The poll
loop returns with background CPU, but with the default `min-instances=0` it
polls only while something keeps an instance up. So pair `off` with either
`CLOUD_RUN_MIN_INSTANCES=1` (always warm, billed around the clock) or a
scheduler that sends `GET /health` every 30 minutes.
