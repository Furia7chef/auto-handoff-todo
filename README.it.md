# auto-handoff-todo

Una mod di Claude Code per i lavori lunghi. Quando ti allontani, **tiene calda la cache dei prompt
per quasi 2 ore**: se torni entro quel tempo vai avanti nella stessa conversazione, che viene ancora
letta dalla cache. Se stai via di più, scrive un breve appunto di passaggio consegne (l'handoff) mentre
la cache è ancora calda, e tiene un indice di tutti i tuoi lavori: una sessione nuova può riprenderne
uno senza ricaricare la vecchia conversazione. (Presuppone la cache di 1 ora di Claude Code e la
sessione deve restare aperta. Tenerla calda [consuma un po' della tua quota](#consuma-la-tua-quota).)

English version: [README.md](README.md). Gli appunti vengono scritti nella lingua che usi in chat;
i messaggi della mod e il widget sono in inglese.

<img src="docs/widget-open-job.png" width="356" alt="Il widget: sopra la tua lista di cose da fare, sotto i lavori aperti con Claude, uno espanso">

*Il widget facoltativo per Windows, con dati inventati. Sopra, le tue cose da fare. Sotto, i lavori
aperti con Claude, ognuno con quello che manca. Cliccando un lavoro vedi stato completo e cartella,
copi la frase per riprenderlo, apri il suo handoff o lo togli dalla lista.*

## Perché: una memoria sola, due computer

È il modo in cui la usa l'autore. Due macchine, un PC Windows e un server Linux, lavorano sugli
stessi progetti, spesso non nello stesso momento. Una conversazione di Claude Code resta sulla
macchina dove è avvenuta, quindi l'altra non ne sa niente. Con gli appunti in un repository GitHub
**privato**, le due condividono una memoria sola:

1. Lavori sul computer A. La mod scrive l'handoff da sola e un piccolo script lo manda su GitHub.
2. Spegni, o ti allontani.
3. Più tardi, sul computer B, scrivi «continue job X» (o la tua frase). Claude scarica gli appunti,
   legge solo quel file e va avanti, senza la vecchia conversazione.

Il widget mostra la stessa lista dei lavori aperti: vedi cosa manca prima ancora di aprire Claude
Code. Serve anche con un computer solo; la sincronizzazione è facoltativa. Come si imposta:
[Sincronizzare due computer](#sincronizzare-due-computer).

## Installazione

Serve Claude Code 2.1.287 o successivo. Dentro una sessione nel terminale:

```
/plugin install auto-handoff-todo --marketplace Furia7chef/auto-handoff-todo
```

Da una shell:

```
claude plugin install auto-handoff-todo --marketplace Furia7chef/auto-handoff-todo
```

Poi aggiungi questo al tuo `~/.claude/CLAUDE.md`, così funziona «continua il lavoro X» (cambia il
percorso se cambi cartella):

```markdown
## Handoff
Quando dico «continua il lavoro X», leggi `~/claude-handoffs/INDEX.md`, scegli la riga giusta e leggi
**solo** quel file, con lo strumento Read. Poi verifica lo stato reale (file, git) prima di agire.
Se c'è l'handoff non cercare nelle vecchie conversazioni. Se vanno bene più righe, chiedimi quale.
```

## Cosa fa

| Quando | Cosa succede |
|---|---|
| 55 minuti di pausa | Una richiesta minima rilegge la cache della sessione, così non scade (in chat non compare niente) |
| Altri 55 minuti di pausa | La sessione scrive il suo handoff |
| Mentre lavori | Dopo una risposta, se sono passati 30 minuti dall'ultimo salvataggio, salva senza disturbare |
| `/auto-handoff [a cosa servirà la prossima sessione]` | Scrive subito l'handoff |
| La cache risulta corta (5 minuti) | Smette di tenerla calda e scrive subito l'handoff |

I lavoretti (meno di 5 richieste **e** meno di 15 minuti di lavoro) vengono ignorati dai timer.
I timer vanno solo a sessione aperta: se la chiudi non viene scritto altro. Il salvataggio
periodico serve a questo.

## Consuma la tua quota

Ogni controllo della cache e ogni handoff è una vera richiesta al modello. Con un contesto grande
non è gratis. L'idea è che ripartire da un appunto breve costi molto meno che ricaricare una
conversazione lunga, ma se conviene dipende da come lavori. I tempi presuppongono una cache di 1 ora.

## Privacy e permessi

Le mod girano con i permessi del tuo utente, senza isolamento. Leggi il codice prima di installare:
sono due file brevi in `hooks/`. La mod:

- **Scrive** `INDEX.md` e un file `<lavoro>.md` per ogni lavoro nella cartella degli handoff.
  `INDEX.md` è gestito dalla mod: quando lo riscrive restano solo le righe dei lavori.
- **Legge** quell'indice e le variabili d'ambiente `HOME` / `USERPROFILE`.
- **Guarda** i percorsi letti con Read e i comandi lanciati con Bash, solo per capire quale handoff
  hai ripreso. Conserva il nome del lavoro, non il percorso o il comando.
- **Non invia** niente da nessuna parte, a parte le richieste al modello della tua sessione.
- **Non lancia programmi**, a meno che tu imposti `afterSaveScript`.

Gli appunti possono contenere dettagli privati del tuo lavoro. Al modello viene chiesto di lasciare
fuori password e token, ma **niente controlla o filtra il risultato**. Controllali prima di
sincronizzare o condividere la cartella, e non metterla mai in un repository pubblico.

## Opzioni

Vengono chieste all'installazione e si cambiano poi in `/config`.

| Opzione | Valore iniziale | Significato |
|---|---|---|
| `handoffDir` | `~/claude-handoffs` | Dove vengono salvati gli appunti |
| `keepCacheWarm` | acceso | Spento: nessun controllo della cache, l'handoff viene scritto ai primi 55 minuti |
| `periodicSaveMinutes` | `30` | `0` spegne il salvataggio periodico |
| `afterSaveScript` | vuoto | Script bash lanciato dopo ogni salvataggio come `bash <script> <cartella>`, per esempio un tuo backup. Gira con i tuoi permessi |

## Widget sul desktop (Windows, facoltativo)

`widget/` è un piccolo post-it per il desktop. Elenca i lavori aperti, mostrando cosa manca (la
parte dello stato dopo il primo `;`), accanto a una tua lista di cose da fare. Funziona anche senza
la mod, se qualcos'altro scrive `INDEX.md` nel formato descritto sotto.

I lavori sono colorati per età: fino a 2 giorni, fino a una settimana, più vecchi. Il tasto `◐`
cambia tra quattro temi: Warm, Cyberpunk, RGB e Signal.

![Il widget nei quattro temi: Warm, Cyberpunk, RGB e Signal](docs/widget-themes.png)

Servono Python 3.10 o successivo, [pywebview](https://pywebview.flowrl.com/) e il runtime Microsoft
Edge WebView2. Clona questo repository (installare la mod non avvia il widget), poi:

```
pip install pywebview
pythonw widget/widget.pyw
```

Per avviarlo con Windows: premi Win+R, scrivi `shell:startup` e metti lì un collegamento a
`widget.pyw`. Non ha l'icona nella barra delle applicazioni: dopo averlo nascosto con `–`, rilancialo
per rivederlo.

- **Copy "continue job"** copia la frase da incollare in Claude Code.
- **Remove from list** nasconde un lavoro. Torna se la sua riga prende una data più nuova (la mod
  scrive la data senza ora, quindi un aggiornamento nello stesso giorno non lo fa tornare).
- Un lavoro con stato `nothing open` non viene mostrato.

Le impostazioni sono facoltative. Copia `widget/config.example.json` in `widget/config.json`:

| Chiave | Valore iniziale | Significato |
|---|---|---|
| `handoffDir` | `~/claude-handoffs` | Usa la stessa cartella della mod |
| `todoFile` | `~/claude-todo.md` | La tua lista e i lavori nascosti. Viene creato alla prima modifica |
| `syncScript` | vuoto | Vuoto = non lancia niente. Script bash (Git per Windows), lanciato come `bash <script> pull` all'avvio, ogni 10 minuti e col tasto di aggiornamento, e `bash <script> push` dopo le tue modifiche |

Il widget non modifica mai `INDEX.md` o gli handoff. **Riscrive per intero il file `todoFile`**,
quindi dagliene uno tutto suo: il resto del testo non viene conservato (di un file non creato da lui
fa prima una copia `.bak`). Le voci fatte vengono eliminate dopo 60 giorni. La pagina scarica i
caratteri dei temi da Google Fonts, quindi Google riceve il tuo indirizzo IP; per restare offline
cancella le tre righe `<link>` in `widget/page.html`: verranno usati i caratteri di sistema.

## Sincronizzare due computer

Gli appunti viaggiano con git; se non imposti questa parte, non viene sincronizzato niente. Serve
git su entrambe le macchine (su Windows, Git per Windows), con l'accesso già fatto, in modo che
possa inviare senza chiedere password.

1. Crea un repository **privato** su GitHub e clonalo in `~/claude-sync` su entrambe le macchine.
   Fai questo primo commit su una delle due, prima di clonare sull'altra:

   ```bash
   cd ~/claude-sync
   mkdir -p handoffs
   printf 'handoffs/INDEX.md merge=union\ntodo.md merge=union\n' > .gitattributes
   git add -A && git commit -m "start" && git push -u origin HEAD
   ```

   `merge=union` tiene le righe di entrambe le macchine quando tutte e due hanno cambiato la lista.
   Ogni tanto lascia una riga doppia, o fa tornare una cosa già fatta. Il widget mostra ogni lavoro
   una volta sola, e la mod toglie le righe in più di un lavoro quando lo salva di nuovo.

2. Salva questo come `~/claude-sync.sh` su entrambe le macchine:

   ```bash
   #!/usr/bin/env bash
   # "pull" only brings the notes in. Anything else (the mod passes the folder) also pushes.
   cd "$HOME/claude-sync" || exit 1
   git add -A
   git diff --cached --quiet || git commit -qm "handoff update" || exit 1
   git pull -q --rebase || { git rebase --abort 2>/dev/null; exit 1; }
   [ "$1" = pull ] || git push -q
   ```

3. Opzioni della mod: `handoffDir` = `~/claude-sync/handoffs`, `afterSaveScript` = `~/claude-sync.sh`.

4. Widget, se lo usi, in `config.json`:

   ```json
   {
     "handoffDir": "~/claude-sync/handoffs",
     "todoFile": "~/claude-sync/todo.md",
     "syncScript": "~/claude-sync.sh"
   }
   ```

5. La mod invia solo dopo un salvataggio, quindi prima di riprendere bisogna scaricare. In
   `~/.claude/CLAUDE.md` di entrambe le macchine, usa questo al posto del blocco in
   [Installazione](#installazione):

   ```markdown
   ## Handoff
   Quando dico «continua il lavoro X», prima esegui `bash ~/claude-sync.sh pull`. Poi leggi
   `~/claude-sync/handoffs/INDEX.md`, scegli la riga giusta e leggi **solo** quel file, con lo
   strumento Read. Poi verifica lo stato reale (file, git) prima di agire. Se vanno bene più righe,
   chiedimi quale.
   ```

Se lo script fallisce, non avvisa. Se l'altra macchina non vede un lavoro, lancia a mano
`bash ~/claude-sync.sh` e leggi l'errore. Se tutte e due hanno cambiato lo stesso appunto prima di
sincronizzare, lo script conserva il tuo testo locale e ogni sincronizzazione fallisce finché non li
unisci a mano (`git pull --rebase` in `~/claude-sync`). Gli appunti portano la conoscenza di un
lavoro, non i suoi file: il codice viaggia come prima, e i percorsi delle cartelle possono essere
diversi sulle due macchine.

## Formato dell'indice

Altri strumenti possono leggere `INDEX.md`. Una riga per lavoro, il più recente in alto:

```
- [Titolo](nome-lavoro.md) — 2026-11-10 · ~/code/my-app — cosa è fatto; cosa resta
```

La parte dopo data e cartella è lo stato. Un lavoro finito dice `nothing open`, in inglese. Le righe
le scrive il modello, quindi chi le legge deve tollerare una riga che non rispetta il formato.

## Sviluppo

```
claude plugin validate .
claude plugin test .
python -m unittest discover widget
```

L'interfaccia delle mod è giovane e può cambiare tra una versione di Claude Code e l'altra.

## Licenza

MIT
