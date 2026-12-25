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
agent-board down     # stopp alt, også autostarten
```

`up` gjør det samme som `agent-board` + `tailscale serve --bg 4777` + å slå opp nøkkelen. Har du `qrencode` (`brew install qrencode`), får du en QR-kode i terminalen som du kan skanne med mobilen. Serveren fortsetter å kjøre etter at du lukker terminalen.

På Mac legger `up` serveren inn i launchd (`~/Library/LaunchAgents/no.agent-board.plist`). Da starter den når du logger inn, og på nytt hvis den krasjer. Kjør `up` én gang, så er det gjort. `down` stopper den og fjerner autostarten. `PATH`, `PORT`, `AGENT_STATUS_DIR` og `AGENT_BOARD_INGEST_TOKEN` lagres slik de var da du kjørte `up`: endrer du dem, eller flytter mappen, kjør `down` og `up` igjen. På Linux må du starte den selv etter omstart.

1. Åpne lenken fra `agent-board up` på mobilen.
2. **iPhone:** trykk Del → «Legg til på Hjem-skjerm». **Android:** trykk ⋮ → «Installer app».
3. Appen åpnes i fullskjerm med eget ikon og husker nøkkelen.

Første gang `tailscale serve` kjøres, kan den be deg slå på HTTPS-sertifikater for tailneten. `--bg` gjør at oppsettet overlever omstart. Slå det av igjen med `tailscale serve --https=443 off`.

### Eget navn i tailneten (Mac)

Vanligvis bruker boardet port 443 på Macens eget Tailscale-navn. Trenger du 443 til noe annet, kan boardet få sin egen node og adressen `https://agent-board.<tailnet>.ts.net`:

```bash
brew install tailscale       # ikke kjør «brew services start tailscale»
agent-board up --own-name    # åpne innloggingslenken den viser
```

Det kjøres én gang. Etterpå bruker `up`, `down`, `status` og `url` den nye noden. Svarer den ikke, sier de fra og bruker ikke Macens navn i stedet. Tailscale-appen på Macen røres ikke.

- Noden er en ekstra `tailscaled` uten root, startet av launchd (`~/Library/LaunchAgents/no.agent-board.tailscale.plist`). `down` stopper den, `up` starter den igjen.
- Den kjører i en sandkasse (`sandbox-exec`) som på Macen bare slipper den til boardets port og til Tailscale-appen (UDP 41641). Uten den ville tailneten nådd alt som lytter på `localhost`.
- Er navnet opptatt, legger Tailscale til `-1`, og kommandoen sier fra.
- Den gamle ruta på Macens navn blir stående. Når den nye adressen svarer, viser kommandoen hvordan du fjerner den gamle.
- Nøkkelen til noden utløper som for andre maskiner (180 dager er vanlig). Kjør `agent-board up --own-name` igjen, eller slå av utløp for noden i Tailscales adminside.
- Nodens private nøkkel ligger i `~/agent-status/.tailscale/`. Ikke del mappen.
- Etter `brew upgrade tailscale` kjører den gamle versjonen til du tar `down` og `up`.
- Angre: `agent-board down`, slett `~/agent-status/.tailscale/`, fjern maskinen i adminsiden og kjør `agent-board up`.

**Mobilen må settes opp på nytt når adressen endres:** åpne lenken fra `agent-board url`, legg appen på Hjem-skjermen, slå på varsler der, og slett den gamle appen. Ellers får du doble varsler.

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

Har agenten en oppgaveliste, viser raden en linje med ett felt per steg og «2 av 5». Det er antall gjorte steg, ikke et anslag på tid, og tallet kan gå ned hvis agenten legger til steg. Lista kommer fra Claude-appen (`update_plan`) eller `TodoWrite`. Korte oppgaver uten liste får ingen linje.

Ferdige agenter viser om noe ikke er committet eller pushet (fra git etter hver tur, og på nytt hvert 20. sekund mens boardet er åpent), og detaljene viser branch og hvor lenge oppgaven tok.

Økter uten navn vises med den første oppgaven du ga dem. Rader sorteres etter siste statusbytte, så de ikke bytter plass for hvert verktøykall. Som installert app viser ikonet hvor mange som trenger deg (der systemet støtter det).

Temaknappene øverst til høyre velger mellom system, lys og mørk. Valget huskes per enhet.

Trykker du på et kort, får du opp oppgaven, planen (todo-listen), Claudes siste svar, filene som er endret, script og CI-jobber agenten har startet, og en tidslinje som også viser script og CI-jobbene.

**Fortsett i Terminal** åpner Terminal på Macen med `claude --resume <økt-id>` i riktig mappe. Knappen virker også fra mobilen, men Terminal åpnes da på Macen. Claude-appen har ingen lenke som åpner en eksisterende samtale. Derfor åpner «Ny økt i Claude-appen her» en ny økt i samme mappe.

## Varsler

Åpne menyen og velg «Innstillinger for varsler». Slå på «Vis varsler her» på hver enhet som skal varsles. Macen sender da push-varsler (Web Push), også når appen på mobilen er lukket. «Send testvarsel» sjekker at det virker, og går utenom reglene under.

Resten av innstillingene gjelder alle enhetene dine og lagres i `~/agent-status/.settings.json`:

- **Varsle meg når:** en agent trenger deg, noe feiler, en agent er ferdig (eventuelt bare etter oppgaver på minst 1, 5 eller 15 minutter), eller noe nytt starter (av fra start). Du kan slå av ferdig og startet for undersesjoner.
- **Vent mens jeg er ved Macen** (på fra start): er tastatur eller mus brukt de siste to minuttene og skjermen ikke er låst, venter varslet. Når du har gått, varsles det som fortsatt trenger deg eller har feilet. Ferdig og startet varsles bare hvis du ikke har brukt Macen etterpå. Finnes ikke når boardet kjører på en server eller på noe annet enn macOS.
- **Stilletimer** (av fra start): ingen varsler i tidsrommet. Det som fortsatt gjelder etterpå, kommer i ett samlet varsel. Klokka følger tidssonen til enheten som sist endret innstillingene.

Varsler som venter, ligger bare i minnet. Starter serveren på nytt, sendes de ikke.

Tallet på app-ikonet viser hvor mange tråder som trenger deg, samme tall som i overskriften. Det følger med når appen er åpen og oppdateres av hvert varsel når den er lukket. Svarer du fra Macen, går tallet på mobilen ned ved neste varsel eller når du åpner appen: iOS tillater ikke push uten et synlig varsel.

- **iPhone:** krever iOS 16.4 eller nyere, HTTPS (`agent-board up`) og at appen er lagt på Hjem-skjermen og åpnet derfra. Slå på varsler for appen i Innstillinger.
- Macen må ha internett: varslene går via Apples eller Googles push-tjeneste. Innholdet er kryptert.
- Nøkkelparet ligger i `~/agent-status/.vapid.json` og abonnementene i `~/agent-status/.push.json`. Sletter du nøkkelfila, må varsler slås på igjen på hver enhet.
- Uten HTTPS varsler siden bare mens den er åpen.

## Versjon og oppdatering

Versjonen står nederst på siden. Serveren sjekker GitHub ved oppstart og hver 6. time (eller når du trykker «Se etter oppdatering»). Finnes en nyere versjon, dukker «Oppdater til vX» opp øverst. Knappen kjører `git pull --ff-only` i agent-board-mappen, starter serveren på nytt og laster inn siden igjen, også fra mobilen.

- Krever at agent-board er klonet med git. Har du lokale endringer i mappen, nektes oppdateringen.
- Etter omstart kjører serveren i bakgrunnen og logger til `~/agent-status/.server.log`, også om du startet den i forgrunnen. Stopp den med `agent-board down`.

## Kjøre på en server (Docker)

Boardet kan kjøre på en server i stedet for på Macen. Claude Code kjører fortsatt på utviklermaskinene. Hooken der sender hendelsene til serveren over HTTP.

### Serveren

```bash
git clone <repo-adressen> agent-board && cd agent-board
cp .env.example .env
openssl rand -hex 32                              # lim inn som AGENT_BOARD_INGEST_TOKEN i .env
docker compose up -d --build
docker compose exec agent-board cat /data/.token   # nøkkelen til nettsiden
```

Hendelser, arkiv, nøkler og push-abonnementer ligger i volumet `data` (`/data`) og overlever omstart og ny bygging. `docker compose down -v` sletter dem. Bruker du en egen mappe i stedet for volumet, må den eies av uid 1000.

Compose åpner porten bare på `127.0.0.1`. Sett en omvendt proxy med HTTPS foran. Uten HTTPS virker verken varsler eller installasjon som app, og nøklene sendes i klartekst. Med Caddy holder dette:

```
board.example.com {
	reverse_proxy 127.0.0.1:4777
}
```

Med nginx må du selv sende videre `Host` og `X-Forwarded-Proto`, og sette `proxy_read_timeout` til mer enn 20 sekunder (siden holder en åpen forbindelse).

### Nøkler

Det er to nøkler, og den ene gjelder ikke for den andre:

- **Nettsiden:** åpne `https://board.example.com/?token=<nøkkelen fra .token>` én gang per enhet. Siden lagrer den i en cookie i ett år. Alle med nøkkelen ser alt og kan arkivere. Det finnes ingen brukere eller roller. Nøkkelen står i adressen den første gangen, så den kan havne i loggen til proxyen. Bytt den ved å slette `/data/.token` og starte på nytt.
- **Hendelser:** `AGENT_BOARD_INGEST_TOKEN` ligger på utviklermaskinene og gir bare lov til å sende hendelser, ikke til å lese boardet.

Hendelsene inneholder oppgaver, Claudes svar, kommandoer og filstier. Er det følsomt, bør serveren stå bak VPN eller Tailscale.

### Utviklermaskinene

Klon agent-board og kjør `node install.js` som vanlig. Legg så adressen og nøkkelen i `~/.claude/settings.json`, så gjelder de også i Claude-appen (den leser ikke `~/.zshrc`):

```json
{
  "env": {
    "AGENT_BOARD_URL": "https://board.example.com",
    "AGENT_BOARD_INGEST_TOKEN": "<samme nøkkel som på serveren>"
  }
}
```

Start øktene på nytt etterpå. Bruker du `agent-status` utenfor Claude Code, må de samme variablene settes i skallet.

Med `AGENT_BOARD_URL` satt går hendelsene bare til serveren. Svarer den ikke innen 1,5 sekund, eller avviser den hendelsen, skrives hendelsen til `~/agent-status/` i stedet, og Claude Code går videre. Årsaken står i `~/agent-status/.remote-error`, som forsvinner når det virker igjen. Etter en feil hopper verktøysteg over serveren i 30 sekunder. Hendelser som ble skrevet lokalt, sendes ikke på nytt, så boardet kan vise gammel status til økta gjør noe igjen.

### Sende hendelser selv

```bash
curl https://board.example.com/api/events -H "Authorization: Bearer $AGENT_BOARD_INGEST_TOKEN" \
  -d '{"agent_id":"nightly-sync","name":"Nattlig sync","status":"working","step":"Side 3 av 10"}'
```

Send én hendelse eller en liste (maks 100 hendelser og 256 kB) i formatet under. Er én hendelse ugyldig, lagres ingen. Ukjente felter hoppes over og listes i `ignored` i svaret.

### Dette virker ikke på en server

- **Fortsett i Terminal:** knappen er skjult. Kopier kommandoen og kjør den på maskinen økta hører til.
- **Oppdatering fra siden:** kjør `git pull && docker compose up -d --build` på serveren.
- **`agent-board up`, `down`, `status` og `url`:** bruk `docker compose`.
- **Beskrivelse av subagenter fra gamle hendelser:** leses fra Claude Codes filer, som serveren ikke har. Nye hendelser har den med.
- **Historikk:** hendelser fra før du byttet, ligger igjen på maskinen.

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
| `AGENT_BOARD_MODE` | tom. `server` slår av alt som virker på maskinen boardet kjører på, lytter på alle adresser og krever alltid nøkkel (satt i Docker) |
| `AGENT_BOARD_INGEST_TOKEN` | tom. På serveren: nøkkelen som kreves for `POST /api/events` (av når den er tom). På utviklermaskinen: nøkkelen hooken sender |
| `AGENT_BOARD_URL` | tom. På utviklermaskinen: adressen hooken og `agent-status` sender til |
