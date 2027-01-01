# Munea Cloud Run Service Topology

Status: `authority`

Verified source baseline: `origin/main@8feeac4` plus this scoped Platform change

Last authority review: 2026-12-02 (`origin/main@662eaff9`). Repository facts re-checked against `prod-deploy.sh`, `promote.sh`, `release_stale_warm.py`, `admin-domain-mapping.sh` and `scripts/cloud-run-deploy-gateway-monitor.ps1`.

This file is the repository authority for Cloud Run service roles and deployment entrypoints. Runtime revision, traffic, and health remain authoritative only in Google Cloud Run and each service's `/version` response.

## Service roles

| Environment | Brain | Voice | Client role |
|---|---|---|---|
| `production` | `munea-brain` | `munea-voice` | App Store / production Web defaults |
| `staging` | `munea-brain-staging` | `munea-voice-staging` | Development profile, canary, pre-release and human verification |

Shared Call Control currently uses `munea-call-control`. It is a separate service and must not be inferred from Brain or Voice revision state.

The gateway watchdog is `munea-gateway-monitor`, deployed by `scripts/cloud-run-deploy-gateway-monitor.ps1`. Since 2026-11-17 it runs in scheduled mode by default: Cloud Scheduler calls `POST /run-once` every 2 minutes (`-TickMinutes`) instead of an always-on loop, and a voice patrol opens one real Gemini Live connection every 30 minutes. Alerts go to Slack only. Do not reintroduce a minimum-instance change without checking that a scheduler job still drives the monitor.

The call face is drawn on the phone since App 1.0.70; Voice and Call Control serve audio and call state only. The archived server-side realistic-avatar stack is kept, not deleted (`docs/擬真人臉-技術架構保留文件-2026-10-28.md`), and is not a deployment lane.

The packaged production defaults are owned by `web/src/app.js`, `web/src/store.js`, and `web/src/notify.js`. The explicit iOS development override is owned by `scripts/enable-ios-development-profile.mjs`. CI topology contracts must fail if production defaults regress to `-staging`.

## Operations console

The operations console is served by the Brain at `/admin.html`; operations use the production Brain `munea-brain`. `deploy/cloudrun/admin-domain-mapping.sh` binds `admin.munea.net` to `munea-brain` as a Cloud Run domain mapping; whether that mapping is live is authoritative only in Cloud Run (`admin-domain-mapping.sh status`). The hostname identifies the serving Brain service, not the sensitivity or freshness of the data it displays. Operational acceptance therefore requires separate evidence for:

- privileged authentication and authorization;
- actual Supabase project / data source;
- metric timestamp and freshness;
- truthful empty, unavailable and fallback states;
- serving Brain `/version` identity.

Do not treat an HTTP 200 admin shell or security headers alone as proof that the dashboard data is current or production-complete.

## Only active deployment lanes

### Staging

1. `bash deploy/cloudrun/canary-deploy.sh brain|voice`
2. Verify the printed tagged URL and complete the required human Gate.
3. Run the exact `promote.sh staging ... <tag> <version> <commit>` command printed by the deploy script.

Voice strict-locale acceptance is an explicit 0% canary mode:

```bash
MUNEA_VOICE_CALL_CONTROL_REQUIRED=1 \
MUNEA_VOICE_ALLOW_LEGACY_LOCALE_CONTEXT=0 \
bash deploy/cloudrun/canary-deploy.sh voice
```

This mode records `MUNEA_VOICE_ALLOW_LEGACY_LOCALE_CONTEXT=0` on the exact
revision, requires Call Control, and is verified from Cloud Run revision
metadata. It intentionally prints no promotion command, and `promote.sh`
rejects the strict revision before any traffic mutation. The release gate must
remain in compatibility mode until the exact-build installed-App and four-locale
real-call evidence is approved.

Shared Call Control can be packaged as a separate 0% strict canary with
`scripts/cloud-run-deploy-gateway.ps1 -StrictLocaleContext`. Combining
`-StrictLocaleContext` with `-AllowTraffic` fails closed.

### Production

1. First verify the same committed release on staging.
2. `bash deploy/cloudrun/prod-deploy.sh brain|voice` — for Voice, pass the engine as the second argument (`prod-deploy.sh voice 38`). The script default is `31`; production Voice has run the 3.8 engine since 2026-11-16, so omitting it downgrades the model. Check `MUNEA_VOICE_ENGINE` on the serving revision before deploying.
3. Verify the production tagged URL and all production / human Gates.
4. Run the exact `promote.sh production ... <tag> <version> <commit>` command printed by the deploy script.

Both deploy scripts archive committed `HEAD`, create a 0% tagged revision, inject release metadata, and call `canary-verify.sh`. Neither may switch default traffic.

`promote.sh` must:

- reverify the exact tag, version, commit, environment and service;
- resolve the tag to an exact revision;
- capture the one actual 100% serving revision for rollback;
- switch with `--to-revisions <exact-revision>=100`;
- verify the service URL `/version` after the switch;
- automatically restore the captured serving revision when identity verification fails;
- after a successful switch, run `release_stale_warm.py --apply` to remove tags from older 0%-traffic revisions that still hold `min-instances` (tags only; revisions and traffic are untouched, so rollback by revision name still works).

Floating promotion such as `--to-latest` is prohibited because another session can create a newer unverified revision after canary verification.

## Retired and historical entrypoints

The following paths stay in the repository so old links fail with a clear message. They are not deployment authority:

- `scripts/cloud-run-deploy-staging.ps1`
- `deploy/cloudrun/更新正式環境.sh`
- `deploy/cloudrun/更新測試環境.sh`
- `deploy/cloudrun/正式開門-點兩下.bat`
- `deploy/cloudrun/發鑰匙權限-點兩下.bat`
- `deploy/cloudrun/搬家配方-README.md`
- `docs/單一正式環境-部署SOP-2026-07-13.md`

Retired executable paths must fail before any `gcloud run deploy`, traffic mutation, Cloud Run IAM mutation, or Secret Manager IAM mutation. Historical documents must carry a do-not-execute successor notice.

## Release evidence and rollback

For every traffic change, retain:

- source commit and package version;
- environment, service, tag and exact target revision;
- pre-switch serving revision;
- canary verification result;
- post-switch `/version` result;
- human Gate result for App / Voice behavior;
- exact rollback command.

A merged PR is source evidence only. It does not prove deployment, traffic, database state, App Store review state, or human acceptance.

## Known remaining control gaps

- Strict LocaleContext can now be reproduced and proved on 0% Voice and Call
  Control canaries, but traffic promotion remains deliberately blocked until
  exact-build App E2E and four-locale real-call evidence exist.
- The staging human Gate is still procedural evidence. Before a 90-point release score, create a signed or repository-recorded staging attestation that binds environment, service, tag, revision, version, commit, test result and approver; `prod-deploy.sh` must consume that attestation.
- `promote.sh` rechecks tag and serving revision immediately before mutation, but Cloud Run traffic updates do not yet use a repository-level cross-session lease or compare-and-swap guard. A narrow control-plane race remains until a deployment lock is implemented.
