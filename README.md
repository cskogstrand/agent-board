# Agent Board

Et felles statusboard for alle agentene dine. Hver agent skriver hendelser til en egen fil i `~/agent-status/`. En liten lokal server følger med på mappen og sender endringene live til nettsiden, uten at du trenger å laste den inn på nytt. Det trengs ingen avhengigheter, bare Node 18 eller nyere.

## Kom i gang

```bash
cd agent-board
npm link                 # gir kommandoene agent-board og agent-status
node install.js          # legger hooks inn i ~/.claude/settings.json (tar backup først)
agent-board --open       # http://localhost:4777
```

Nye Claude Code-økter dukker opp av seg selv. Økter som allerede kjører, må startes på nytt før de begynner å rapportere.

Fjerne hooks igjen: `node install.js --remove`

## Fra mobilen som app (Tailscale + PWA)

Anbefalt oppsett er HTTPS via Tailscale. Det kreves for at appen kan installeres på Android, for at den skal virke uten nett, og for varsler.

```bash
agent-board up       # starter i bakgrunnen, deler via Tailscale og skriver ut mobil-lenken (+ QR med qrencode)
agent-board status   # kjører den? er den delt?
agent-board url      # vis lenken og QR-koden igjen
agent-board down     # stopp alt
```

`up` gjør det samme som `agent-board` + `tailscale serve --bg 4777` + å slå opp nøkkelen. Har du `qrencode` (`brew install qrencode`), får du en QR-kode i terminalen som du kan skanne med mobilen. Serveren fortsetter å kjøre etter at du lukker terminalen, men ikke etter at Macen er startet på nytt.

1. Åpne lenken fra `agent-board up` på mobilen.
2. **iPhone:** trykk Del → «Legg til på Hjem-skjerm». **Android:** trykk ⋮ → «Installer app».
3. Appen åpnes i fullskjerm med eget ikon og husker nøkkelen.

Første gang `tailscale serve` kjøres, kan den be deg slå på HTTPS-sertifikater for tailneten. `--bg` gjør at oppsettet overlever omstart. Slå det av igjen med `tailscale serve --https=443 off`.

Nøkkelen kreves også gjennom Tailscale. Har du ingen nøkkel, får du en innloggingsside der du kan lime den inn.

Uten HTTPS (`agent-board --tailscale`, som gir `http://100.x.x.x:4777`) kan du fortsatt legge appen på Hjem-skjermen på iPhone, men den virker ikke uten nett, og du får ingen varsler.

## Hva du ser

- **Trenger deg:** agenten venter på godkjenning, har stilt deg et spørsmål, eller et script har feilet. Raden viser hvor lenge den har ventet, og blir oransje etter 10 minutter.
- **Jobber:** viser hva agenten gjør nå. Har den vært stille i mer enn 5 minutter, står det «stille i …», og merket blir hult. En agent som har svart, men har subagenter som fortsatt jobber, står også her.
- **Ferdig / klar:** viser Claudes siste svar.
- **Arkiv:** skjult som standard. Her havner avsluttede økter, økter som har vært inaktive i mer enn 12 timer, og det du har arkivert selv.

Ferdige agenter kan arkiveres med arkivknappen på raden, i detaljvisningen, eller med «Arkiver alle» på Ferdig-gruppen. Agenter der noe feilet arkiveres bare fra detaljvisningen, så de ikke forsvinner ved et feiltrykk. «Hent fram» i arkivet viser en agent i lista igjen, også avsluttede økter. Arkivet lagres i `~/agent-status/.archived.json`, så det er likt på Macen og mobilen. En arkivert agent dukker opp igjen av seg selv når den får en ny hendelse.

**Undersesjoner:** økter som Claude-appen starter fra en annen økt («New session»), vises under økta som startet dem, med en strek til venstre. Tråden havner i gruppen til den mest presserende økta i den, så en undersesjon som trenger deg løfter hele tråden opp. Koblingen leses fra Claude-appens egne øktfiler (`~/Library/Application Support/Claude/claude-code-sessions`). Arkiverer du forelderen, følger ferdige undersesjoner med.

**Subagenter** som jobber står på en egen linje i raden («2 subagenter: …»). Detaljvisningen lister alle, med hva hver gjør nå.

**Prosjekt** er git-repoet økta startet i. En worktree hører til hovedrepoet, og en økt som `cd`-er videre bytter ikke gruppe.

Med tastaturet: `j`/`k` flytter mellom radene (og blar mellom agentene når detaljene er åpne), `n` hopper til neste som trenger deg, `Enter` åpner, `a` arkiverer eller henter fram, `Shift`+`R` fortsetter i Terminal, `c` kopierer kommandoen, `/` søker, `Esc` lukker og `?` åpner menyen. Hurtigtastene kan slås av i menyen.

Når en agent venter, står hele spørsmålet øverst i detaljene. Grupperer du etter prosjekt, står grupper der noen trenger deg, øverst. På brede skjermer forklarer det tomme panelet merkene og tastene.

På en bred skjerm (over 1200 px) står detaljene fast til høyre ved siden av lista, så du kan bla med `j`/`k` uten å lukke dem.

`/` (eller forstørrelsesglasset) søker i navn, prosjekt, oppgave og svar. I menyen kan du velge **Tett** visning, som gir én linje per agent på brede skjermer.

Ferdige agenter viser om noe ikke er committet eller pushet (fra git etter hver tur), og detaljene viser branch og hvor lenge oppgaven tok.

Økter uten navn vises med den første oppgaven du ga dem. Rader sorteres etter siste statusbytte, så de ikke bytter plass for hvert verktøykall. Som installert app viser ikonet hvor mange som trenger deg (der systemet støtter det).

Temaknappene øverst til høyre velger mellom system, lys og mørk. Valget huskes per enhet.

Trykker du på et kort, får du opp oppgaven, planen (todo-listen), Claudes siste svar, filene som er endret, script og CI-jobber agenten har startet, og en tidslinje som også viser script og CI-jobbene.

**Fortsett i Terminal** åpner Terminal på Macen med `claude --resume <økt-id>` i riktig mappe. Knappen virker også fra mobilen, men Terminal åpnes da på Macen. Claude-appen har ingen lenke som åpner en eksisterende samtale. Derfor åpner «Ny økt i Claude-appen her» en ny økt i samme mappe.

## Varsler

Trykk «Varsle meg når en agent trenger meg» nederst på siden. Macen sender da push-varsler (Web Push) når en agent trenger deg, blir ferdig, eller når noe feiler, også når appen på mobilen er lukket. «Send testvarsel» sjekker at det virker.

- **iPhone:** krever iOS 16.4 eller nyere, HTTPS (`agent-board up`) og at appen er lagt på Hjem-skjermen og åpnet derfra. Slå på varsler for appen i Innstillinger.
- Macen må ha internett: varslene går via Apples eller Googles push-tjeneste. Innholdet er kryptert.
- Nøkkelparet ligger i `~/agent-status/.vapid.json` og abonnementene i `~/agent-status/.push.json`. Sletter du nøkkelfila, må varsler slås på igjen på hver enhet.
- Uten HTTPS varsler siden bare mens den er åpen.

## Versjon og oppdatering

Versjonen står nederst på siden. Serveren sjekker GitHub ved oppstart og hver 6. time (eller når du trykker «Se etter oppdatering»). Finnes en nyere versjon, dukker «Oppdater til vX» opp øverst. Knappen kjører `git pull --ff-only` i agent-board-mappen, starter serveren på nytt og laster inn siden igjen, også fra mobilen.

- Krever at agent-board er klonet med git. Har du lokale endringer i mappen, nektes oppdateringen.
- Etter omstart kjører serveren i bakgrunnen og logger til `~/agent-status/.server.log`, også om du startet den i forgrunnen. Stopp den med `agent-board down`.

## Script og CI som agenten kjører

```bash
agent-status run --name tester -- npm test
agent-status run --name "CI #812" --source ci --url https://github.com/org/repo/actions/runs/812 -- gh run watch 812 --exit-status
agent-status working "Migrerer database" --name migrering
agent-status done --name migrering
```

`run` rapporterer at jobben starter og om den lykkes eller feiler, med varighet og de siste 25 linjene med utdata. Exit-koden sendes videre uendret. Jobben kobles automatisk til Claude-økten som jobber i samme mappe, så den vises inne på agentens kort. Tips: legg til en linje i `CLAUDE.md` om at tester og CI skal kjøres via `agent-status run`.

## Format (for egne integrasjoner)

Én JSON-linje per hendelse, i en fil per agent (`~/agent-status/<id>.jsonl`):

```json
{"ts":"2026-12-14T17:01:34Z","agent_id":"nightly-sync","name":"Nattlig sync","status":"working","task":"Synker kunder","step":"Side 3 av 10"}
```

`status` er én av `working`, `waiting`, `blocked`, `done`, `error`, `idle` eller `ended`. Feltene `detail`, `url`, `parent`, `project` og `todos` er valgfrie.

Sletter du en fil, forsvinner agenten fra boardet. Gamle filer kan trygt ryddes bort.

## Innstillinger

| Variabel | Standard |
|---|---|
| `AGENT_STATUS_DIR` | `~/agent-status` |
| `PORT` | `4777` |
