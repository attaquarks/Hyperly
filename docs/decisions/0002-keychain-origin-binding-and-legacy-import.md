# 0002 — OS-keychain secrets, origin binding, fail-closed and verify-before-delete legacy import

- **Status:** Accepted (implementation hardening tracked for V01)
- **Date:** 2026-12-29
- **Scope:** `src-tauri/app-core/src/secrets.rs`, `db/providers.rs`,
  `providers/legacy.rs`, `stt/legacy.rs`, `src-tauri/src/db/commands.rs`,
  `ai_commands.rs`, `stt_commands.rs`, frontend provider cutover

## Context

The legacy app stored provider API keys in plaintext inside WebView
`localStorage` (`ai_provider_variables`, `stt_provider_variables`, generated
curl templates and BYOK records). Provider keys must not live in SQLite,
settings snapshots or browser storage, and a key entered for one endpoint must
not be reusable after the provider is repointed to a different origin. Migrating
existing users adds a second hazard: deleting the legacy storage before the
keychain import is verified loses keys or leaves them exposed.

## Decision

1. **OS credential store, fail-closed.** Provider secrets are stored through
   `hyperly_core::secrets::SecretStore`; the production implementation
   (`KeyringSecretStore`) uses the OS credential store (Windows Credential
   Manager, macOS Keychain, Linux Secret Service) with service
   `com.attaquarks.hyperly` and account `hyperly:<provider-id>`. Any credential
   store error maps to `ErrorCode::SecretUnavailable`; there is **no plaintext
   fallback**. A stored value that cannot be decoded as the expected record is
   `SecretState::Corrupt`, never returned as a usable secret.
2. **Origin binding.** Each stored record contains the secret plus a
   deterministic hash of the provider's normalized origin
   (`scheme://host[:port]`, lowercased, default ports omitted). Saving a
   provider with a new key binds it to the current template origin. Saving
   without a key when the origin hash changed (or the record is corrupt)
   deletes the secret, marks the row `needs_reentry`, and never attaches the old
   key to the new endpoint. Deleting a provider removes its keychain record,
   provider row, variable-map entry, vision overrides and selected-provider
   pointer. DTOs expose only `hasSecret`/masked `secretMask`; raw only leaves
   Rust for the explicit `provider_copy_secret` clipboard action.
3. **Verify-before-delete legacy import ordering.** Legacy provider state must
   flow through the versioned provider importers, not the generic settings
   importer:
   - AI01 (`import_legacy_ai`, marker `legacy_ai_import_version`) reads
     `curl_custom_ai_providers`, `ai_provider_variables` and
     `curl_selected_ai_provider`, moves literal secrets into the keychain bound
     to the template origin, upserts provider rows, rewrites the non-secret
     variable map and selected AI id, then records its marker.
   - STT01 (`import_legacy_stt`, marker `legacy_stt_import_version`) reads
     `curl_custom_speech_providers`, `stt_provider_variables` and
     `curl_selected_stt_provider`, moves batch/stream secrets into the keychain,
     upserts STT rows and reports unresolvable keys in `needsReentry`.
   - The generic boot importer (`state_import_legacy`, marker
     `legacy_import_version`) handles non-secret settings only. Secret-bearing
     provider variable maps and selected provider ids must stay in localStorage
     until the provider importer has successfully written and verified the
     keychain entry (AI03/STT02 boot ordering); only then may the legacy keys
     be deleted. An integration test for this ordering is required before
     enabling deletion, and secrets must be filtered out of any generic
     settings migration.

## Consequences / current status

- Provider save/delete/list/get/copy/import commands, the keychain store,
  origin-binding invalidation on save, and both provider importers exist in the
  Rust backend (`hyperly-core::providers`, `hyperly-core::stt`,
  `src-tauri/src/db/commands.rs`). STT's saved-batch secret resolution checks
  the requested profile origin against the stored binding.
- **Pending before V01 final:**
  - Read-time origin verification hardening for every AI/STT path (R1/R2):
    AI `read_stored_secret` currently accepts any bound secret without checking
    the rendered template origin, and variable-controlled URLs/streaming
    configs must be verified on read as well as on save.
  - Legacy-import scrub completeness for URL query/userinfo, arbitrary
    headers/body and STT query/header/json/stream fields plus `needs_reentry`
    correctness (R3).
  - Production boot wiring of the provider importers and deletion of legacy
    provider keys after verified success (AI03/STT02), plus filtering secrets
    out of runtime provider-variable persistence (F07 R4 fix is cleared in the
    F07 branch and must be part of the merged final state).
  - Until the frontend cutover lands, legacy TypeScript AI/STT UI flows still
    use localStorage provider maps and the plugin HTTP path; treat that as a
    known transition state, not the final secret boundary.

## Verification / open items

- Unit tests in `src-tauri/app-core/src/secrets.rs` (binding normalization,
  corrupt records, missing/deleted states), `db/providers` (origin change
  invalidation, restore, delete cleanup), `providers/legacy/tests.rs`,
  `stt/legacy.rs`, and `db/settings` legacy import tests.
- E2E `e2e/test/provider-secrets.spec.ts` (masking, origin invalidation,
  idempotent import, no raw secret in snapshot) and `f07-settings-sync.spec.ts`
  (secret filtering; on the F07 branch).
- Add the boot-ordering integration test once AI03/STT02 wire the production
  importer; do not delete provider legacy keys before that test exists.

## Addendum — 2026-12-29 (V01 residual cleanup)

This addendum records the landed state; the decision text above is unchanged.
The "Pending before V01 final" list described the state at the time of writing.

- **Landed — R1/R2 read-time origin verification** (`m/31-security-hardening`,
  merged into integration `3eaf1d4`, branch head `1cae9f5`): every AI/STT read
  path verifies the stored binding against the request origin before a key is
  used. AI resolves saved providers through `bound_secret_for`
  (`db/providers.rs`) / `resolve_saved` (`src-tauri/src/ai_commands.rs`);
  rendered template URLs may carry the `{{API_KEY}}` sentinel for validation
  without exposing the secret. STT resolves saved batch and streaming configs
  with `stored_secret_for_origin` / `resolve_saved_batch_config` /
  `resolve_saved_stream_config` (`src-tauri/src/stt_commands.rs`), and a save
  that changes the template origin deletes the stored key and marks the row
  `needs_reentry` (`decide_secret_save`).
- **Landed — R3 legacy-import scrub completeness** (same branch):
  `providers/legacy.rs` and `stt/legacy.rs` scrub URL query/userinfo, arbitrary
  header lines, body patterns and JSON templates (including `Bearer` prefixes
  and `&` query pairs); ambiguous or multi-secret imports store no template and
  report `needs_reentry`; corrupt stored records are deleted and marked
  `needs_reentry` when no replacement key is supplied.
- **Landed — AI03 slice 2 boot wiring (verify-before-delete):**
  `src/lib/rust/ai-legacy.ts` calls `provider_import_legacy` and removes the
  legacy AI localStorage keys only after a complete import with no skipped or
  needs-reentry rows. The AI runtime is cut over to the Rust gateway/keychain
  (AI03 + AI04), and the plugin-HTTP/WebView egress path is removed with the
  narrowed CSP (`m/45-sec01-boundary`, ADR-0006).
- **Still pending at this commit:** STT02 slice 2b (`m/43-stt-ui-wiring`) — the
  STT streaming UI/hooks/context cutover, saved-profile streaming runtime and
  the STT legacy-key deletion after verified import — followed by STT03. See
  `docs/rust-native-migration/PROGRESS.md` for the ledger status.

## Addendum — 2026-12-29 (V01 docs final B)

The remaining STT cutover completed: **STT02 slice 2b** (`m/43-stt-ui-wiring`,
final `e077266`, merged `6936970`) moved STT forms/context/runtime, provider
store and saved-profile streaming to Rust, and **STT03** (`m/49-stt-legacy-removal`,
final `629381c`, merged `349ee43`) removed the legacy TS STT runtime and
finalized guards/E2E, including verify-before-delete STT legacy import. No
pending STT secret-boundary item remains; see `docs/rust-native-migration/PROGRESS.md`.
