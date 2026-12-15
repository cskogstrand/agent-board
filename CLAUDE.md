# agent-board

Statusboard for Claude Code-agenter, script og CI. Node 18+, ingen avhengigheter. Brukergrensesnittet er på norsk.

## Struktur
- `server.js`: HTTP/SSE-server, arkiv, push-utløser, oppdatering og omstart.
- `public/index.html`: hele nettsiden (CSS + JS i én fil). `public/sw.js`: service worker (PWA, push).
- `lib/push.js`: Web Push (VAPID + aes128gcm) med Nodes crypto. `lib/update.js`: versjon og `git pull`.
- `hooks/agent-board-hook.js`: Claude Code-hook som skriver hendelser. Samtalenavnet (`title`) leses fra `custom-title` i transkriptet (`readTranscript` i `lib/common.js`). Undersesjoner: `appParent` finner forelderen via `spawnedFrom` i Claude-appens øktfiler. Subagenter: hendelser med `sub: {id, type}` (fra hookens `agent_id`) samles i forelderens `subagents`. Prosjekt = repoet fra første hendelse (`projectName` løser worktrees til hovedrepoet). `bin/agent-status.js`: CLI for script/CI.

## Regler
- Bump `version` i `package.json` (semver) i samme commit som en endring brukerne merker. Appen sammenligner den med `origin/main` og tilbyr oppdatering; uten bump ser ingen endringen.
- Tag utgivelser `vX.Y.Z` og push taggen.
- Endrer du filer som service workeren cacher (`SHELL` i `public/sw.js`), bump `CACHE`.
- Kjør `npm test` før commit. Sjekk UI i nettleseren på 375 px og desktop, lys og mørk.
- Ingen nye avhengigheter uten å spørre.
- Animasjoner: Animate.css-utdrag i `index.html`. Lista tegnes på nytt hvert 20. sekund, så sett `animate__`-klasser bare i første tegning etter en endring (`S.fresh`, `S.changed`). Rader som bytter plass glir dit med FLIP (WAAPI) i `render()`.
