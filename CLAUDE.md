# agent-board

Statusboard for Claude Code-agenter, script og CI. Node 18+, ingen avhengigheter. Brukergrensesnittet er på norsk.

## Struktur
- `server.js`: HTTP/SSE-server, arkiv, push-utløser, oppdatering og omstart.
- `public/index.html`: hele nettsiden (CSS + JS i én fil). `public/sw.js`: service worker (PWA, push).
- `lib/push.js`: Web Push (VAPID + aes128gcm) med Nodes crypto. `lib/update.js`: versjon og `git pull`.
- `hooks/agent-board-hook.js`: Claude Code-hook som skriver hendelser. Samtalenavnet (`title`) leses fra `custom-title` i transkriptet (`readTranscript` i `lib/common.js`). Undersesjoner: `appParent` finner forelderen via `spawnedFrom` i Claude-appens øktfiler. Appen skriver dem litt etter oppstart, så hooken slår også opp ved verktøykall de første 5 minuttene og ved Stop. Subagenter: hendelser med `sub: {id, type}` (fra hookens `agent_id`) samles i forelderens `subagents`. Prosjekt = repoet fra første hendelse (`projectName` løser worktrees til hovedrepoet). `bin/agent-status.js`: CLI for script/CI.

- `lib/plan.js`: fremdrift. Oversetter `update_plan`, `wrap_up` og `TodoWrite` til `todos` (hele lista) eller `plan` (en endring som serveren bruker på lista). `kind: 'plan'` går ikke i aktivitetsloggen og endrer ikke `step`.
- `lib/count.js`: antall tråder som trenger deg, sendt som `badge` i push. Speiler `view`/`isHidden`/`nested` i `index.html`; `test/count.test.js` kjører begge på de samme tilfellene.
- `lib/notify.js`: innstillinger (`.settings.json`, `POST /api/settings`) og når et varsel sendes, venter eller droppes (type, stilletimer, om du er ved Macen via `ioreg`). `notify` i `server.js` lager varselet; `deliver` sender push og SSE-meldingen `notify`, som siden viser når den ikke har push. Ny innstilling: `DEFAULTS` (og `VALID` hvis den ikke er av/på) og `renderSettings` i `index.html`.
- `lib/ingest.js`: validering for `POST /api/events`. Nytt felt i hooken eller `agent-status` må også inn i `FIELDS` der, ellers forsvinner det på en server. Skriver via `append`, så resten av serveren er lik lokalt og eksternt.
- `lib/launchd.js`: autostart på Mac. `agent-board up` skriver plisten og laster den, `down` fjerner den. Kjører serveren under launchd (`managed`), avslutter `restart()` bare, og `KeepAlive` starter ny kode. Andre systemer bruker fortsatt pid-fila.
- Egen Tailscale-node (`agent-board up --own-name`, bare Mac): `upOwn` i `lib/ctl.js` starter en ekstra `tailscaled` med launchd (`no.agent-board.tailscale`) med tilstand og sokkel i `DIR/.tailscale` (0700, nodens private nøkkel; `ready` = ferdig satt opp). Alle kall dit har `--socket`. Når noden er satt opp, skal ingen kommando bruke eller endre Macens egen node. `tailscaled` i userspace-modus sender porter Serve ikke tar, til 127.0.0.1: behold sandkassen (bare TCP til boardets port og UDP 41641 til Mac-appens node), `--http`-ruta på boardets port og `--shields-up` til rutene står. `test/ownnode.test.js` sender kall til den ekte Mac-appen til en falsk; kjør aldri `up`/`down` i en test uten den vakten.
- `send` i `lib/common.js`: poster til `AGENT_BOARD_URL` når den er satt, ellers (eller ved feil) lokal fil. Alt som leses fra disk, må leses i hooken; serveren kan stå på en annen maskin.
- `Dockerfile`, `docker-compose.yml`: servermodus (`AGENT_BOARD_MODE=server`, `SERVER` i `server.js`). Funksjoner som virker på vertsmaskinen, skal være av der. Nye filer serveren trenger, må med i `COPY`.

## Regler
- Bump `version` i `package.json` (semver) i samme commit som en endring brukerne merker. Appen sammenligner den med `origin/main` og tilbyr oppdatering; uten bump ser ingen endringen.
- Tag utgivelser `vX.Y.Z` og push taggen.
- Endrer du filer som service workeren cacher (`SHELL` i `public/sw.js`), bump `CACHE`.
- Kjør `npm test` før commit. Den kjører `node --test test/*.test.js` (Node 22 tar ikke en mappe), så nye tester må hete `*.test.js` og ligge rett i `test/`. Sjekk UI i nettleseren på 375 px og desktop, lys og mørk.
- Ingen nye avhengigheter uten å spørre.
- Animasjoner: Animate.css-utdrag i `index.html` (headShake, bounceIn). Lista tegnes på nytt hvert 20. sekund, så sett `animate__`-klasser bare i første tegning etter en endring (`S.changed`). I `render()` glir nye rader inn og rader som bytter plass glir dit (FLIP, WAAPI); ingenting animeres ved første tegning. Respekter `still()` (redusert bevegelse: bare opasitet).
- Detaljarket tegnes bare på nytt når signaturen (`sheet.dataset.sig`) endrer seg, og beholder åpne `details[data-k]`, rulling og fokus. Over 1200 px står det fast ved siden av lista (`body.docked`).
- `agent.git` = `{branch, upstream, ahead, behind, dirty}` skrives av hooken ved Stop/SessionEnd, oppdateres av `refreshGit` i `server.js` mens noen ser på (ikke i servermodus eller med `AGENT_BOARD_INGEST_TOKEN`: mappene kan være på en annen maskin; `dirty` kan bare synke der, siden flere økter deler mappa), og vises av `gitBits()` i `index.html`. Feltnavnene er en kontrakt mellom hook og side.
- Lista viser hva agenten gjør nå (`step`) eller siste svar (`lastMessage`), ikke brukerens prompt. Systemmeldinger som kommer inn som prompt, filtreres med `systemPrompt` i `lib/common.js`.
