# Daisy test caller

A simulated lead on its own Twilio number, used only to test Daisy's calls. Separate from Daisy's live service.

- Daisy calls the test number → `POST /twilio/answer` → the next persona answers.
- `POST /admin/call-daisy {persona}` → the persona dials Daisy's inbound line.
- `POST /admin/next {persona}` → choose who answers Daisy's next call.
- `GET /admin/calls` → transcripts, durations, who ended each call.
- Every call ends at `CALL_LIMIT_SECONDS` (default 90).

Env: `PUBLIC_URL`, `ADMIN_TOKEN`, `OPENAI_API_KEY`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`,
`TEST_CALLER_NUMBER` (+13213211569), `DAISY_INBOUND_NUMBER` (+18333028953), optional `TEST_CALLER_MODEL`, `TEST_CALLER_VOICE`.
