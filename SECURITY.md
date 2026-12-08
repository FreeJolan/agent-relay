# Security

Agent Relay lets a phone tell coding agents on a Mac what to do. Those agents often run with broad permissions, so the phone's access is effectively access to the Mac. Please treat security reports seriously and report them privately.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting ("Report a vulnerability" on the repository's Security tab). Please don't open a public issue. Include what you found, how to reproduce it, and its impact. You'll get an answer within a week.

## Threat model

**Trusted:** the Mac and its user account; the paired phones (their keys live in the iOS Keychain / Android Keystore).

**Not trusted:** the network, the relay, and the Redis database. They see device IDs, connection timing and message sizes, but not contents.

What protects the session:

- **Pairing** is a one-time QR code (10 minutes, one phone) shown on the Mac. The phone proves it saw the code's secret with an HMAC bound to its own public key; the Mac pins that key.
- **Encryption:** every frame after pairing is sealed with XChaCha20-Poly1305 under keys derived from X25519 between the two pinned keys. Stale frames (clock skew over 10 minutes) and frames from unpaired devices are refused.
- **Revocation:** `agent-relay revoke <deviceId>` deletes the phone's relay record and its pinned key. The app wipes its keys and cached data when the Mac refuses it.
- **Least access on the Mac:** the daemon only serves diffs of files that `git status` lists in the session's own workspace and artifacts from a conversation's own folder; session IDs from the phone are validated before they reach any command.
- **Audit:** every remote action is appended to `~/.agent-relay/audit.log`.

Known limits:

- Anyone holding an unlocked, paired phone can drive the agents. Revoke a lost phone from the Mac.
- The relay operator can deny service and observe metadata (who talks when, how much).
- App updates are only as trustworthy as the place the app is installed from; build from source if you don't trust the published builds.
